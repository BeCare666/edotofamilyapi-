import { applyDecorators, CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UseGuards } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DatabaseService } from '../database/database.services';
import { JwtAuthGuard } from './jwt-auth.guard';
import { RolesGuard } from './roles.guard';
import { hasRole, Roles, SUPER_ADMIN, TEAM_MEMBER } from './roles.decorator';

/**
 * Accès de l'équipe par domaine (07/12/2026, rapports/PROPOSITION_ROLES_ADMIN.md, étape 2), migration 035.
 * - Un membre (users.role = 'team_member') n'a que les accès inscrits dans team_access : « view » (Voir) ou
 *   « manage » (Gérer, qui comprend Voir). Pas de ligne = aucun accès.
 * - Une route d'admin sans @Access reste réservée au super admin.
 * - Les accès sont lus en base à chaque requête, jamais gardés dans le jeton : un retrait s'applique aussitôt.
 */
export const ACCESS_DOMAINS = [
  'campaigns', // Campagnes
  'kit_requests', // Demandes de kit
  'sponsors', // Sponsors
  'teleconsultation', // Téléconsultation (santé)
  'contraception', // Contraception (santé)
  'shop', // Boutique et produits
  'orders', // Commandes et livraisons
  'pickup_points', // Points de retrait
  'finances', // Finances
  'customers', // Clients
  'reviews', // Avis et questions
  'appearance', // Apparence du site
] as const;
export type AccessDomain = (typeof ACCESS_DOMAINS)[number];
export type AccessLevel = 'view' | 'manage';

// Décision du 07/12/2026 : finances en « Voir » seulement, le super admin paie et rembourse
const VIEW_ONLY_DOMAINS: readonly AccessDomain[] = ['finances'];

/**
 * Domaines dont les routes sont ouvertes à l'équipe, complétés à chaque lot (étapes 4 à 6, tous ouverts). Un accès accordé sur un
 * domaine pas encore ouvert est gardé, mais n'apparaît ni dans le menu ni dans les notifications du membre.
 */
export const OPEN_DOMAINS: readonly AccessDomain[] = [
  'orders', 'kit_requests', 'pickup_points', // étape 4 (08/12/2026)
  'campaigns', 'sponsors', 'reviews', 'appearance', 'shop', // étape 5 (09/12/2026)
  'finances', 'customers', 'teleconsultation', 'contraception', // étape 6 (09/12/2026)
];

export const maxLevel = (domain: AccessDomain): AccessLevel => (VIEW_ONLY_DOMAINS.includes(domain) ? 'view' : 'manage');

/** Le niveau accordé suffit-il ? Valeur inconnue ou absente : non */
export function accessAllows(domain: AccessDomain, granted: unknown, needed: AccessLevel): boolean {
  if (needed === 'manage') return granted === 'manage' && !VIEW_ONLY_DOMAINS.includes(domain);
  return granted === 'view' || granted === 'manage';
}

export const ACCESS_KEY = 'team-access';
/**
 * Plusieurs domaines : l'un d'eux suffit (lecture minimale d'un écran qui en appelle plusieurs, étape 5).
 * Le premier domaine accordé, dans l'ordre donné, est celui retenu pour la requête (teamLevel, journal).
 */
export type AccessRule = { domain: AccessDomain | readonly AccessDomain[]; level: AccessLevel };
export const ruleDomains = (rule: AccessRule): readonly AccessDomain[] => (Array.isArray(rule.domain) ? rule.domain : [rule.domain as AccessDomain]);

/**
 * Ouvre une route au super admin et aux membres qui ont l'accès. Posé sur la méthode, il remplace le @Roles de la classe.
 * otherRoles : rôles déjà admis sur la route (boutique, point de retrait…), dont les règles ne changent pas.
 */
export const Access = (domain: AccessDomain | readonly AccessDomain[], level: AccessLevel, ...otherRoles: string[]) =>
  applyDecorators(
    UseGuards(JwtAuthGuard, RolesGuard),
    Roles(SUPER_ADMIN, TEAM_MEMBER, ...otherRoles),
    SetMetadata(ACCESS_KEY, { domain, level } as AccessRule),
  );

/**
 * Route partagée avec d'autres comptes (client, boutique, point de retrait), dont les règles ne changent pas :
 * seul un membre de l'équipe doit avoir l'accès. Le service lit son niveau avec teamLevel(withTeamAccess(req), domaine).
 */
export const MemberAccess = (domain: AccessDomain | readonly AccessDomain[], level: AccessLevel) => SetMetadata(ACCESS_KEY, { domain, level } as AccessRule);

/** Compte connecté, avec l'accès vérifié par AccessGuard pour cette requête (JwtAuthGuard réécrit req.user ensuite) */
export const withTeamAccess = (req: any) => (req.teamAccess ? { ...req.user, teamAccess: req.teamAccess } : req.user);

/** Niveau du membre sur ce domaine, vérifié pour cette requête ; null pour tout autre compte ou autre route */
export function teamLevel(user: any, domain: AccessDomain): AccessLevel | null {
  return hasRole(user, TEAM_MEMBER) && user.teamAccess?.domain === domain ? user.teamAccess.level : null;
}

/**
 * Route ouverte à tout membre de l'équipe, sans domaine : le service ne renvoie que ce qui relève de ses accès
 * (ses propres accès, ses notifications). Chaque usage est listé dans security.team-access.spec.ts.
 */
export const AnyMember = () => applyDecorators(UseGuards(JwtAuthGuard, RolesGuard), Roles(SUPER_ADMIN, TEAM_MEMBER));

/** Accès utilisables d'un membre : accordés, connus, ouverts, et ramenés au niveau permis */
export async function usableAccess(
  db: { query: (sql: string, params?: any[]) => Promise<any> },
  userId: number,
  open: readonly AccessDomain[] = OPEN_DOMAINS,
): Promise<Partial<Record<AccessDomain, AccessLevel>>> {
  const [rows]: any = await db.query('SELECT domain, level FROM team_access WHERE user_id = ?', [userId]);
  const out: Partial<Record<AccessDomain, AccessLevel>> = {};
  for (const d of open) {
    const level = rows.find((r: any) => r.domain === d)?.level;
    if (accessAllows(d, level, 'manage')) out[d] = 'manage';
    else if (accessAllows(d, level, 'view')) out[d] = 'view';
  }
  return out;
}

/** Guard global, après la session (app.module.ts). Il ne juge que les membres ; RolesGuard juge les autres rôles. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly db: DatabaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.get<AccessRule>(ACCESS_KEY, context.getHandler());
    if (!rule) return true;
    const req = context.switchToHttp().getRequest();
    const { user } = req;
    if (!hasRole(user, TEAM_MEMBER)) return true;
    const domains = ruleDomains(rule);
    const [rows]: any = await this.db.query(
      `SELECT a.domain, a.level FROM team_access a JOIN users u ON u.id = a.user_id
       WHERE a.user_id = ? AND a.domain IN (${domains.map(() => '?').join(', ')}) AND u.role = 'team_member' AND COALESCE(u.is_active, 1) = 1`,
      [Number(user.id), ...domains],
    );
    for (const domain of domains) {
      const granted = (rows ?? []).find((r: any) => r.domain === domain)?.level;
      if (!accessAllows(domain, granted, rule.level)) continue;
      req.teamAccess = { domain, level: accessAllows(domain, granted, 'manage') ? 'manage' : 'view' };
      return true;
    }
    throw new ForbiddenException("Vous n'avez pas accès à cette action. Demandez-la au super admin.");
  }
}
