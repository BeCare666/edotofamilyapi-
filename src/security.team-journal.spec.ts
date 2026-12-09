process.env.JWT_SECRET_KEY = 'test-secret';

import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import * as jwt from 'jsonwebtoken';
import * as supertest from 'supertest';
import { ACCESS_DOMAINS, AccessGuard } from './auth/access';
import { GlobalJwtAuthGuard } from './auth/global-jwt-auth.guard';
import { JwtStrategy } from './auth/jwt.strategy';
import { DatabaseService } from './database/database.services';
import { AuditLogController, AuditLogService } from './team/audit-log';

const request = ((supertest as any).default ?? supertest) as (app: any) => supertest.SuperTest<supertest.Test>;
jest.setTimeout(60000);

// Étape 7 (09/12/2026, rapports/PROPOSITION_ROLES_ADMIN.md) : journal, lu par le super admin seulement
const roles: Record<number, string> = { 1: 'super_admin', 2: 'team_member', 10: 'customer' };
let access: Record<string, string> = {};
const ROW = {
  id: 7, actor_user_id: 2, actor_role: 'team_member', method: 'PATCH', route: '/api/admin/customers/5/block', resource: 'customers',
  resource_id: '5', status: 200, ip: '1.2.3.4', domain: 'customers', created_at: '2026-12-09T10:00:00.000Z', actor_name: 'Awa', actor_email: 'a@t.io',
};
const query = jest.fn(async (sql: string, p: any[] = []): Promise<any> => {
  if (sql.includes('FROM team_access')) return [p.slice(1).filter((d) => access[d]).map((d) => ({ domain: d, level: access[d] })), []];
  if (sql.includes('token_version FROM users')) return [[{ id: p[0], role: roles[p[0]], is_active: 1, token_version: 0 }], []];
  if (sql.includes('GROUP BY l.actor_user_id')) return [[{ id: 2, role: 'team_member', name: 'Awa', n: 1 }], []];
  if (sql.includes('GROUP BY l.domain')) return [[{ domain: 'customers', n: 1 }, { domain: null, n: 3 }], []];
  if (sql.includes('COUNT(*) AS n FROM admin_audit_log l')) return [[{ n: 1 }], []];
  if (sql.includes('FROM admin_audit_log l LEFT JOIN users')) return [[ROW], []];
  return [[], []];
});
const db = { query, getPool: () => ({ query }) };

describe('Journal de l’admin', () => {
  let app: INestApplication;
  const get = (path: string, id: number) =>
    (request(app.getHttpServer()) as any).get(path).set('Authorization', `Bearer ${jwt.sign({ id, permissions: [roles[id]], tv: 0 }, 'test-secret')}`);

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [AuditLogController],
      providers: [
        JwtStrategy,
        AuditLogService,
        { provide: DatabaseService, useValue: db },
        { provide: APP_GUARD, useClass: GlobalJwtAuthGuard },
        { provide: APP_GUARD, useClass: AccessGuard },
      ],
    }).compile();
    app = ref.createNestApplication();
    await app.init();
  });
  beforeEach(() => { access = {}; query.mockClear(); });
  afterAll(() => app?.close());

  it('réservé au super admin, même pour un membre qui a tous les accès', async () => {
    access = Object.fromEntries(ACCESS_DOMAINS.map((d) => [d, 'manage']));
    for (const path of ['/admin/audit-log', '/admin/audit-log/facets']) {
      await get(path, 2).expect(403);
      await get(path, 10).expect(403);
      await get(path, 1).expect(200);
    }
  });

  it('ligne lisible : qui, quoi, domaine, résultat, quand', async () => {
    const res = await get('/admin/audit-log', 1).expect(200);
    expect(res.body.total).toBe(1);
    expect(res.body.data[0]).toMatchObject({
      actor: { id: 2, name: 'Awa', role: 'team_member' }, action: 'Modification', domain: 'customers', domain_label: 'Clients', ok: true, at: '2026-12-09T10:00:00.000Z',
    });
  });

  it('filtres par membre, domaine et période ; valeurs inconnues ignorées', async () => {
    await get('/admin/audit-log?actor=2&domain=customers&date_from=2026-12-09&date_to=2026-12-09', 1).expect(200);
    const [sql, params] = query.mock.calls.find(([s]) => String(s).includes('LEFT JOIN users')) as any;
    expect(sql).toContain('l.actor_user_id = ?');
    expect(sql).toContain('l.domain = ?');
    // Jour du Bénin (UTC+1) : du 08/12 23:00 UTC au 09/12 23:00 UTC
    expect(params.slice(0, 4)).toEqual([2, 'customers', '2026-12-08 23:00:00', '2026-12-09 23:00:00']);
    query.mockClear();
    await get('/admin/audit-log?actor=x&domain=inconnu%27--&date_from=hier', 1).expect(200);
    const [sql2] = query.mock.calls.find(([s]) => String(s).includes('LEFT JOIN users')) as any;
    expect(sql2).not.toContain('WHERE');
    query.mockClear();
    await get('/admin/audit-log?domain=none', 1).expect(200);
    expect((query.mock.calls.find(([s]) => String(s).includes('LEFT JOIN users')) as any)[0]).toContain('l.domain IS NULL');
  });

  it('compteurs : comptes présents et tous les domaines, plus « sans domaine »', async () => {
    const res = await get('/admin/audit-log/facets', 1).expect(200);
    expect(res.body.actors).toEqual([{ value: '2', label: 'Awa', role: 'team_member', count: 1 }]);
    expect(res.body.domains).toHaveLength(ACCESS_DOMAINS.length + 1);
    expect(res.body.domains.find((d: any) => d.value === 'customers').count).toBe(1);
    expect(res.body.domains.find((d: any) => d.value === 'none').count).toBe(3);
  });
});
