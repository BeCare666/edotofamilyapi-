import { Controller, Get, Injectable, Query, UseGuards } from '@nestjs/common';
import { ACCESS_DOMAINS, AccessDomain } from '../auth/access';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles, SUPER_ADMIN } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { DatabaseService } from '../database/database.services';
import { DOMAIN_LABEL } from './team-rules';

/**
 * Journal, étape 7 (09/12/2026, rapports/PROPOSITION_ROLES_ADMIN.md) : qui a fait quoi et quand, filtrable par
 * membre et par domaine. Lecture de admin_audit_log (migrations 020 et 035). Lire les journaux reste au super admin.
 */

const ACTION: Record<string, string> = { POST: 'Création ou action', PUT: 'Modification', PATCH: 'Modification', DELETE: 'Suppression', GET: 'Export' };
export const day = (s: any) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
// Jour au Bénin (UTC+1) vers sa première seconde en UTC
export const beninDayUtc = (s: string, add = 0) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + add) - 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
};
export const iso = (d: any) => (d ? new Date(d).toISOString() : null);

export type AuditQuery = { actor?: string; domain?: string; date_from?: string; date_to?: string; page?: string; limit?: string };

@Injectable()
export class AuditLogService {
  constructor(private readonly db: DatabaseService) {}

  /** Filtres reconnus seulement ; une valeur inconnue est ignorée */
  where(q: AuditQuery, skip?: 'actor' | 'domain') {
    const where: string[] = [];
    const params: any[] = [];
    const actor = Number(q.actor);
    if (skip !== 'actor' && Number.isInteger(actor) && actor > 0) { where.push('l.actor_user_id = ?'); params.push(actor); }
    if (skip !== 'domain') {
      if (q.domain === 'none') where.push('l.domain IS NULL');
      else if (ACCESS_DOMAINS.includes(q.domain as AccessDomain)) { where.push('l.domain = ?'); params.push(q.domain); }
    }
    if (day(q.date_from)) { where.push('l.created_at >= ?'); params.push(beninDayUtc(q.date_from!)); }
    if (day(q.date_to)) { where.push('l.created_at < ?'); params.push(beninDayUtc(q.date_to!, 1)); }
    return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
  }

  async list(q: AuditQuery) {
    const pool = this.db.getPool();
    const page = Math.max(1, Number(q.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(q.limit) || 50));
    const w = this.where(q);
    const [[rows], [count]]: any = await Promise.all([
      pool.query(
        `SELECT l.id, l.actor_user_id, l.actor_role, l.method, l.route, l.resource, l.resource_id, l.status, l.ip, l.domain, l.created_at,
                u.name AS actor_name, u.email AS actor_email
         FROM admin_audit_log l LEFT JOIN users u ON u.id = l.actor_user_id
         ${w.sql} ORDER BY l.created_at DESC, l.id DESC LIMIT ? OFFSET ?`,
        [...w.params, limit, (page - 1) * limit],
      ),
      pool.query(`SELECT COUNT(*) AS n FROM admin_audit_log l ${w.sql}`, w.params),
    ]);
    const total = Number(count?.[0]?.n ?? 0);
    return {
      data: (rows ?? []).map((r: any) => ({
        id: Number(r.id),
        at: iso(r.created_at),
        actor: { id: Number(r.actor_user_id), name: r.actor_name ?? 'Compte supprimé', email: r.actor_email ?? null, role: r.actor_role },
        action: ACTION[r.method] ?? r.method,
        method: r.method,
        route: r.route,
        resource: r.resource,
        resource_id: r.resource_id,
        domain: r.domain,
        domain_label: r.domain ? DOMAIN_LABEL[r.domain as AccessDomain] ?? r.domain : null,
        status: Number(r.status),
        ok: Number(r.status) < 400,
        ip: r.ip,
      })),
      page,
      limit,
      total,
      last_page: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /** Comptes et domaines présents, avec leur nombre de lignes selon les autres filtres */
  async facets(q: AuditQuery) {
    const pool = this.db.getPool();
    const a = this.where(q, 'actor');
    const d = this.where(q, 'domain');
    const [[actors], [domains]]: any = await Promise.all([
      pool.query(
        `SELECT l.actor_user_id AS id, l.actor_role AS role, u.name, COUNT(*) AS n
         FROM admin_audit_log l LEFT JOIN users u ON u.id = l.actor_user_id
         ${a.sql} GROUP BY l.actor_user_id, l.actor_role, u.name ORDER BY n DESC LIMIT 200`,
        a.params,
      ),
      pool.query(`SELECT l.domain, COUNT(*) AS n FROM admin_audit_log l ${d.sql} GROUP BY l.domain`, d.params),
    ]);
    return {
      actors: (actors ?? []).map((r: any) => ({ value: String(r.id), label: r.name ?? 'Compte supprimé', role: r.role, count: Number(r.n) })),
      domains: [
        ...ACCESS_DOMAINS.map((k) => ({ value: k, label: DOMAIN_LABEL[k], count: Number((domains ?? []).find((r: any) => r.domain === k)?.n ?? 0) })),
        { value: 'none', label: 'Sans domaine (super admin)', count: Number((domains ?? []).find((r: any) => r.domain == null)?.n ?? 0) },
      ],
    };
  }
}

@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(SUPER_ADMIN)
@Controller('admin/audit-log')
export class AuditLogController {
  constructor(private readonly service: AuditLogService) {}

  // ?actor=<id>&domain=<domaine|none>&date_from=AAAA-MM-JJ&date_to=AAAA-MM-JJ&page&limit
  @Get()
  list(@Query() q: AuditQuery) {
    return this.service.list(q);
  }

  @Get('facets')
  facets(@Query() q: AuditQuery) {
    return this.service.facets(q);
  }
}
