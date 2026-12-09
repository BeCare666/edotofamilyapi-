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
import { HealthLogController, HealthLogService } from './team/health-log';

const request = ((supertest as any).default ?? supertest) as (app: any) => supertest.SuperTest<supertest.Test>;
jest.setTimeout(60000);

// Journal santé (09/12/2026) : lu par le super admin seulement, même un membre santé n'y a pas accès
const roles: Record<number, string> = { 1: 'super_admin', 2: 'team_member', 10: 'customer', 20: 'doctor' };
let access: Record<string, string> = {};
const ROW = {
  id: 4, actor_user_id: 2, actor_role: 'team_member', patient_user_id: 10, resource: 'contraception_request', resource_id: 8,
  ip: '1.2.3.4', created_at: '2026-12-09T10:00:00.000Z', actor_name: 'Awa', actor_email: 'a@t.io', patient_name: 'Koffi',
};
const query = jest.fn(async (sql: string, p: any[] = []): Promise<any> => {
  if (sql.includes('FROM team_access')) return [p.slice(1).filter((d) => access[d]).map((d) => ({ domain: d, level: access[d] })), []];
  if (sql.includes('token_version FROM users')) return [[{ id: p[0], role: roles[p[0]], is_active: 1, token_version: 0 }], []];
  if (sql.includes('GROUP BY h.actor_user_id')) return [[{ id: 2, role: 'team_member', name: 'Awa', n: 1 }], []];
  if (sql.includes('GROUP BY h.resource')) return [[{ resource: 'contraception_request', n: 1 }], []];
  if (sql.includes('COUNT(*) AS n FROM health_access_log')) return [[{ n: 1 }], []];
  if (sql.includes('FROM health_access_log h')) return [[ROW], []];
  return [[], []];
});
const db = { query, getPool: () => ({ query }) };

describe('Journal santé', () => {
  let app: INestApplication;
  const get = (path: string, id: number) =>
    (request(app.getHttpServer()) as any).get(path).set('Authorization', `Bearer ${jwt.sign({ id, permissions: [roles[id]], tv: 0 }, 'test-secret')}`);
  const listSql = () => (query.mock.calls.find(([s]) => String(s).includes('LIMIT ? OFFSET ?')) as any);

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [HealthLogController],
      providers: [
        JwtStrategy,
        HealthLogService,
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

  it('réservé au super admin : ni membre (même santé), ni médecin, ni client', async () => {
    access = Object.fromEntries(ACCESS_DOMAINS.map((d) => [d, 'manage']));
    for (const path of ['/admin/health-log', '/admin/health-log/facets']) {
      for (const id of [2, 10, 20]) await get(path, id).expect(403);
      await get(path, 1).expect(200);
    }
  });

  it('ligne lisible : lecteur, dossier, jeune, quand ; jamais de contenu médical', async () => {
    const res = await get('/admin/health-log', 1).expect(200);
    expect(res.body.data[0]).toEqual({
      id: 4, at: '2026-12-09T10:00:00.000Z', actor: { id: 2, name: 'Awa', email: 'a@t.io', role: 'team_member' },
      patient: { id: 10, name: 'Koffi' }, resource: 'contraception_request', resource_label: 'Demande de contraception', resource_id: 8, ip: '1.2.3.4',
    });
    expect(listSql()[0]).not.toMatch(/notes|reason|content|report/);
  });

  it('filtres par lecteur, type de dossier et période ; valeurs inconnues ignorées', async () => {
    await get('/admin/health-log?actor=2&resource=tc_referral&date_from=2026-12-09&date_to=2026-12-09', 1).expect(200);
    expect(listSql()[1].slice(0, 4)).toEqual([2, 'tc_referral', '2026-12-08 23:00:00', '2026-12-09 23:00:00']);
    query.mockClear();
    await get('/admin/health-log?actor=-1&resource=toString&date_to=demain', 1).expect(200);
    expect(listSql()[0]).not.toContain('WHERE');
  });

  it('compteurs : lecteurs présents et les trois types de dossier', async () => {
    const res = await get('/admin/health-log/facets', 1).expect(200);
    expect(res.body.actors).toEqual([{ value: '2', label: 'Awa', role: 'team_member', count: 1 }]);
    expect(res.body.resources.map((r: any) => [r.value, r.count])).toEqual([['tc_appointment', 0], ['tc_referral', 0], ['contraception_request', 1]]);
  });
});
