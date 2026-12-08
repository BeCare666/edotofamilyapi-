import { BadRequestException, ConflictException, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { usableAccess } from '../auth/access';
import { sendVerificationEmail } from '../auth/mailer';
import { bumpTokenVersion, isBlocked } from '../auth/session';
import { checkPassword, cleanEmail, cleanName } from '../common/field-rules';
import { safeError } from '../common/request-log';
import { DatabaseService } from '../database/database.services';
import { escapeHtml, newInvitationToken, sha256 } from '../sponsors/sponsor-rules';
import { UsersService } from '../users/users.service';
import { AccessMap, catalog, parseAccess, parseProfile } from './team-rules';

/**
 * Équipe E.doto family (08/12/2026, étape 3) : membres et super admins, accès, invitations, suspension.
 * Le super admin ne connaît jamais le mot de passe : la personne le choisit avec le lien reçu par e-mail.
 */
export const TEAM_INVITATION_DAYS = 7;
const INVALID_LINK = "Lien d'invitation invalide ou expiré. Demandez une nouvelle invitation au super admin.";

function invitationEmail(name: string, link: string) {
  return `
  <div style="font-family: Poppins, Arial, sans-serif; max-width: 620px; margin: auto; background: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #f1ece4;">
    <div style="background: #1f1b16; padding: 28px; text-align: center;">
      <p style="color: #ffffff; font-size: 22px; margin: 0;">E.doto family</p>
      <p style="color: #b8ac9e; font-size: 12px; letter-spacing: 3px; margin: 6px 0 0;">ADMINISTRATION</p>
    </div>
    <div style="padding: 32px 28px; text-align: center; color: #1f1b16; font-size: 15px; line-height: 1.6;">
      <p>Bonjour <strong>${escapeHtml(name)}</strong>,</p>
      <p>Vous êtes invité(e) à rejoindre l'équipe E.doto family. Choisissez votre mot de passe, puis connectez-vous :
        une application d'authentification (Google Authenticator, Microsoft Authenticator…) vous sera demandée.</p>
      <a href="${link}" style="display: inline-block; margin: 24px 0; padding: 14px 28px; background: #c2185b; color: #ffffff; border-radius: 12px; text-decoration: none; font-weight: 600;">Activer mon accès</a>
      <p style="font-size: 13px; color: #9a8e80;">Ce lien est personnel et valable ${TEAM_INVITATION_DAYS} jours.</p>
    </div>
  </div>`;
}

@Injectable()
export class TeamService {
  constructor(private readonly db: DatabaseService, private readonly users: UsersService) {}

  private get pool(): any {
    return this.db.getPool();
  }

  async list() {
    const [[rows], [access]]: any = await Promise.all([
      this.pool.query(
        `SELECT u.id, u.name, u.email, u.role, u.is_active, u.last_activity_at, u.totp_enabled_at,
                m.profile, m.activated_at, m.user_id AS member_id,
                (SELECT COUNT(*) FROM team_invitations i WHERE i.user_id = u.id AND i.expires_at > UTC_TIMESTAMP()) AS link_valid
         FROM users u LEFT JOIN team_members m ON m.user_id = u.id
         WHERE u.role IN ('super_admin', 'team_member') ORDER BY u.role, u.name`,
      ),
      this.pool.query('SELECT user_id, domain, level FROM team_access'),
    ]);
    return {
      ...catalog(),
      members: rows.map((r: any) => {
        // Super admins créés avant l'écran Équipe : pas de fiche, donc déjà actifs
        const pending = !!r.member_id && !r.activated_at;
        return {
          id: Number(r.id),
          name: r.name,
          email: r.email,
          role: r.role,
          profile: r.profile ?? null,
          status: isBlocked(r.is_active) ? 'suspended' : pending ? 'invited' : 'active',
          activated: !pending,
          invitation_expired: pending && !Number(r.link_valid),
          last_activity_at: r.last_activity_at ?? null,
          two_factor: !!r.totp_enabled_at,
          access: Object.fromEntries(access.filter((a: any) => Number(a.user_id) === Number(r.id)).map((a: any) => [a.domain, a.level])),
        };
      }),
    };
  }

  async myAccess(userId: number) {
    return { access: await usableAccess(this.pool, userId) };
  }

  async create(body: any, adminId: number) {
    const name = cleanName(body?.name, 'Le nom');
    const email = cleanEmail(body?.email);
    const role = body?.role === 'super_admin' ? 'super_admin' : 'team_member';
    const profile = role === 'team_member' ? parseProfile(body?.profile) : null;
    const access = role === 'team_member' ? parseAccess(body?.access ?? {}) : {};

    const userId = await this.transaction(async (conn) => {
      // On ne change jamais le rôle d'un compte existant
      const [[existing]]: any = await conn.query('SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
      if (existing) throw new ConflictException('Cette adresse e-mail est déjà utilisée par un compte E.doto family. Utilisez une autre adresse.');
      // Mot de passe inutilisable et e-mail non confirmé : aucune connexion avant l'activation
      const [res]: any = await conn.query(
        `INSERT INTO users (name, email, password, is_verified, role, is_active, created_at, updated_at) VALUES (?, ?, ?, 0, ?, 1, NOW(), NOW())`,
        [name, email, `!invitation-${randomBytes(24).toString('hex')}`, role],
      );
      const id = Number(res.insertId);
      await conn.query('INSERT INTO team_members (user_id, profile, invited_by) VALUES (?, ?, ?)', [id, profile, adminId]);
      if (role === 'team_member') await this.writeAccess(conn, id, access, adminId);
      return id;
    });
    return this.sendInvitation({ id: userId, name, email });
  }

  async updateAccess(id: number, body: any, adminId: number) {
    const profile = parseProfile(body?.profile);
    const access = parseAccess(body?.access);
    const m = await this.findMember(id);
    if (m.role !== 'team_member') throw new BadRequestException('Un super admin a tous les accès.');
    await this.transaction(async (conn) => {
      await this.writeAccess(conn, id, access, adminId);
      await conn.query('UPDATE team_members SET profile = ? WHERE user_id = ?', [profile, id]);
    });
    return { success: true, message: `Accès de ${m.name} enregistrés : ils s'appliquent tout de suite.` };
  }

  async resend(id: number) {
    const m = await this.findMember(id);
    if (isBlocked(m.is_active)) throw new BadRequestException("Ce compte est suspendu : réactivez-le avant de renvoyer l'invitation.");
    if (!m.member_id || m.activated_at) throw new BadRequestException('Ce compte est déjà activé.');
    return this.sendInvitation(m);
  }

  // Blocage partagé avec la liste des comptes : sessions fermées, dernier super admin protégé (users.service.ts)
  async suspend(id: number, adminId: number) {
    if (id === adminId) throw new BadRequestException('Vous ne pouvez pas suspendre votre propre compte.');
    const m = await this.findMember(id);
    await this.users.banUser(id);
    await this.pool.query('DELETE FROM team_invitations WHERE user_id = ?', [id]);
    return { success: true, message: `Le compte de ${m.name} est suspendu.` };
  }

  async reactivate(id: number) {
    const m = await this.findMember(id);
    await this.users.activeUser(id);
    return { success: true, message: `Le compte de ${m.name} est réactivé.` };
  }

  // ---------------- Lien d'invitation (public)
  async invitationInfo(token: unknown) {
    const row = await this.findInvitation(token);
    if (!row) throw new NotFoundException(INVALID_LINK);
    return { name: row.name, email: row.email };
  }

  async accept(body: any) {
    const password = checkPassword(body?.password);
    const row = await this.findInvitation(body?.token);
    if (!row) throw new NotFoundException(INVALID_LINK);
    const hash = await bcrypt.hash(password, 10);
    await this.transaction(async (conn) => {
      // Le lien ne sert qu'une fois, même si deux demandes arrivent ensemble
      const [used]: any = await conn.query('DELETE FROM team_invitations WHERE user_id = ? AND token_hash = ?', [
        row.user_id,
        sha256(String(body.token)),
      ]);
      if (!used?.affectedRows) throw new NotFoundException(INVALID_LINK);
      await conn.query(
        `UPDATE users SET password = ?, is_verified = 1, email_verified = 1, email_verified_at = COALESCE(email_verified_at, NOW()), updated_at = NOW() WHERE id = ?`,
        [hash, row.user_id],
      );
      await conn.query('UPDATE team_members SET activated_at = UTC_TIMESTAMP() WHERE user_id = ?', [row.user_id]);
    });
    await bumpTokenVersion(this.pool, 'id = ?', [row.user_id]);
    return { success: true, email: row.email, message: 'Votre accès est activé. Vous pouvez vous connecter.' };
  }

  // ---------------- Outils
  private async findMember(id: number) {
    const [[m]]: any = await this.pool.query(
      `SELECT u.id, u.name, u.email, u.role, u.is_active, m.user_id AS member_id, m.activated_at
       FROM users u LEFT JOIN team_members m ON m.user_id = u.id
       WHERE u.id = ? AND u.role IN ('super_admin', 'team_member') LIMIT 1`,
      [id],
    );
    if (!m) throw new NotFoundException('Membre introuvable.');
    return m;
  }

  private async findInvitation(token: unknown) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
    const [[row]]: any = await this.pool.query(
      `SELECT i.user_id, u.name, u.email FROM team_invitations i JOIN users u ON u.id = i.user_id
       WHERE i.token_hash = ? AND i.expires_at > UTC_TIMESTAMP() AND u.role IN ('super_admin', 'team_member')
         AND COALESCE(u.is_active, 1) = 1 LIMIT 1`,
      [sha256(token)],
    );
    return row ?? null;
  }

  private async writeAccess(conn: any, userId: number, access: AccessMap, adminId: number) {
    // Décision du 07/12/2026 : une seule personne nommée lit les demandes de contraception
    if (access.contraception) {
      const [[other]]: any = await conn.query(
        `SELECT u.name FROM team_access a JOIN users u ON u.id = a.user_id
         WHERE a.domain = 'contraception' AND a.user_id <> ? LIMIT 1 FOR UPDATE`,
        [userId],
      );
      if (other) {
        throw new ConflictException(`Contraception : l'accès est réservé à une seule personne, et ${other.name} l'a déjà. Retirez-le d'abord.`);
      }
    }
    const [before]: any = await conn.query('SELECT domain, level FROM team_access WHERE user_id = ?', [userId]);
    await conn.query('DELETE FROM team_access WHERE user_id = ?', [userId]);
    const entries = Object.entries(access);
    if (entries.length) {
      await conn.query(
        `INSERT INTO team_access (user_id, domain, level, updated_by) VALUES ${entries.map(() => '(?, ?, ?, ?)').join(', ')}`,
        entries.flatMap(([domain, level]) => [userId, domain, level, adminId]),
      );
    }
    await conn.query('INSERT INTO team_access_changes (user_id, changed_by, before_access, after_access) VALUES (?, ?, ?, ?)', [
      userId,
      adminId,
      JSON.stringify(Object.fromEntries(before.map((b: any) => [b.domain, b.level]))),
      JSON.stringify(access),
    ]);
  }

  private async sendInvitation(m: { id: number; name: string; email: string }) {
    const { token, tokenHash } = newInvitationToken();
    await this.pool.query(
      `INSERT INTO team_invitations (user_id, token_hash, expires_at)
       VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ${TEAM_INVITATION_DAYS} DAY))
       ON DUPLICATE KEY UPDATE token_hash = VALUES(token_hash), expires_at = VALUES(expires_at)`,
      [m.id, tokenHash],
    );
    await this.pool.query('UPDATE team_members SET invited_at = UTC_TIMESTAMP() WHERE user_id = ?', [m.id]);
    const base = (process.env.FRONTEND_ADMIN_CALLBACK_URL || '').replace(/\/+$/, '');
    try {
      await sendVerificationEmail({
        email: m.email,
        subject: "Votre invitation dans l'équipe E.doto family",
        message: invitationEmail(m.name, `${base}/team-activation?token=${token}`),
      });
    } catch (e) {
      console.error('Erreur e-mail invitation équipe :', safeError(e));
      throw new InternalServerErrorException(
        "Le compte est enregistré, mais l'e-mail d'invitation n'est pas parti. Utilisez « Renvoyer l'invitation ».",
      );
    }
    return { success: true, message: `Invitation envoyée à ${m.email} (lien valable ${TEAM_INVITATION_DAYS} jours).` };
  }

  private async transaction<T>(work: (conn: any) => Promise<T>): Promise<T> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const out = await work(conn);
      await conn.commit();
      return out;
    } catch (e: any) {
      await conn.rollback();
      if (e?.code === 'ER_DUP_ENTRY') throw new ConflictException('Cette adresse e-mail est déjà utilisée.');
      throw e;
    } finally {
      conn.release();
    }
  }
}
