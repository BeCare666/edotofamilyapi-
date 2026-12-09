import { Controller, Get, Injectable, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles, SUPER_ADMIN } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { DatabaseService } from '../database/database.services';
import { beninDayUtc, day, iso } from './audit-log';

/**
 * Journal santé (09/12/2026, demandé après l'étape 7) : qui a ouvert quel dossier de santé, quand, depuis quelle IP.
 * Lecture de health_access_log (migration 018, audit sécurité 2.5). Seulement des noms et des dates, jamais le
 * contenu médical. Lire les journaux reste au super admin.
 */

export const HEALTH_RESOURCES: Record<string, string> = {
  tc_appointment: 'Rendez-vous de téléconsultation',
  tc_referral: 'Orientation vers un centre',
  contraception_request: 'Demande de contraception',
};

export type HealthLogQuery = { actor?: string; resource?: string; date_from?: string; date_to?: string; page?: string; limit?: string };

@Injectable()
export class HealthLogService {
  constructor(private readonly db: DatabaseService) {}

  /** Filtres reconnus seulement ; une valeur inconnue est ignorée */
  where(q: HealthLogQuery, skip?: 'actor' | 'resource') {
    const where: string[] = [];
    const params: any[] = [];
    const actor = Number(q.actor);
    if (skip !== 'actor' && Number.isInteger(actor) && actor > 0) { where.push('h.actor_user_id = ?'); params.push(actor); }
    if (skip !== 'resource' && q.resource && Object.prototype.hasOwnProperty.call(HEALTH_RESOURCES, q.resource)) { where.push('h.resource = ?'); params.push(q.resource); }
    if (day(q.date_from)) { where.push('h.created_at >= ?'); params.push(beninDayUtc(q.date_from!)); }
    if (day(q.date_to)) { where.push('h.created_at < ?'); params.push(beninDayUtc(q.date_to!, 1)); }
    return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
  }

  async list(q: HealthLogQuery) {
    const pool = this.db.getPool();
    const page = Math.max(1, Number(q.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(q.limit) || 50));
    const w = this.where(q);
    const [[rows], [count]]: any = await Promise.all([
      pool.query(
        `SELECT h.id, h.actor_user_id, h.actor_role, h.patient_user_id, h.resource, h.resource_id, h.ip, h.created_at,
                a.name AS actor_name, a.email AS actor_email, p.name AS patient_name
         FROM health_access_log h
         LEFT JOIN users a ON a.id = h.actor_user_id
         LEFT JOIN users p ON p.id = h.patient_user_id
         ${w.sql} ORDER BY h.created_at DESC, h.id DESC LIMIT ? OFFSET ?`,
        [...w.params, limit, (page - 1) * limit],
      ),
      pool.query(`SELECT COUNT(*) AS n FROM health_access_log h ${w.sql}`, w.params),
    ]);
    const total = Number(count?.[0]?.n ?? 0);
    return {
      data: (rows ?? []).map((r: any) => ({
        id: Number(r.id),
        at: iso(r.created_at),
        actor: { id: Number(r.actor_user_id), name: r.actor_name ?? 'Compte supprimé', email: r.actor_email ?? null, role: r.actor_role },
        patient: r.patient_user_id != null ? { id: Number(r.patient_user_id), name: r.patient_name ?? 'Compte supprimé' } : null,
        resource: r.resource,
        resource_label: HEALTH_RESOURCES[r.resource] ?? r.resource,
        resource_id: Number(r.resource_id),
        ip: r.ip,
      })),
      page,
      limit,
      total,
      last_page: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /** Lecteurs et types de dossier présents, avec leur nombre de lignes selon les autres filtres */
  async facets(q: HealthLogQuery) {
    const pool = this.db.getPool();
    const a = this.where(q, 'actor');
    const r = this.where(q, 'resource');
    const [[actors], [resources]]: any = await Promise.all([
      pool.query(
        `SELECT h.actor_user_id AS id, h.actor_role AS role, u.name, COUNT(*) AS n
         FROM health_access_log h LEFT JOIN users u ON u.id = h.actor_user_id
         ${a.sql} GROUP BY h.actor_user_id, h.actor_role, u.name ORDER BY n DESC LIMIT 200`,
        a.params,
      ),
      pool.query(`SELECT h.resource, COUNT(*) AS n FROM health_access_log h ${r.sql} GROUP BY h.resource`, r.params),
    ]);
    return {
      actors: (actors ?? []).map((x: any) => ({ value: String(x.id), label: x.name ?? 'Compte supprimé', role: x.role, count: Number(x.n) })),
      resources: Object.entries(HEALTH_RESOURCES).map(([value, label]) => ({
        value, label, count: Number((resources ?? []).find((x: any) => x.resource === value)?.n ?? 0),
      })),
    };
  }
}

@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(SUPER_ADMIN)
@Controller('admin/health-log')
export class HealthLogController {
  constructor(private readonly service: HealthLogService) {}

  // ?actor=<id>&resource=tc_appointment|tc_referral|contraception_request&date_from=AAAA-MM-JJ&date_to=AAAA-MM-JJ&page&limit
  @Get()
  list(@Query() q: HealthLogQuery) {
    return this.service.list(q);
  }

  @Get('facets')
  facets(@Query() q: HealthLogQuery) {
    return this.service.facets(q);
  }
}
