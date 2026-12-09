process.env.JWT_SECRET_KEY = 'test-secret';

import { INestApplication, RequestMethod } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import * as jwt from 'jsonwebtoken';
import * as supertest from 'supertest';
import { ACCESS_DOMAINS, AccessGuard } from './auth/access';
import { GlobalJwtAuthGuard } from './auth/global-jwt-auth.guard';
import { JwtStrategy } from './auth/jwt.strategy';
import { CommissionsController } from './commissions/commissions.controller';
import { CommissionsService } from './commissions/commissions.service';
import { AdminWithdrawalsController, WithdrawalsService } from './commissions/withdrawals';
import { ContraceptionAdminController } from './contraception/contraception.controller';
import { ContraceptionService } from './contraception/contraception.service';
import { DatabaseService } from './database/database.services';
import { TcAdminService } from './teleconsultation/tc-admin.service';
import { TcAdminController } from './teleconsultation/teleconsultation.controller';
import { TeleconsultationService } from './teleconsultation/teleconsultation.service';
import { TransactionsController, TransactionsService } from './transactions/transactions';
import { CustomersAdminController, CustomersAdminService } from './users/customers-admin.controller';
import { UsersService } from './users/users.service';

const request = ((supertest as any).default ?? supertest) as (app: any) => supertest.SuperTest<supertest.Test>;
jest.setTimeout(60000);

// Étape 6 (09/12/2026, rapports/PROPOSITION_ROLES_ADMIN.md) : finances (Voir seulement), clients, téléconsultation, contraception
const T = 'teleconsultation';
const C = 'contraception';
const OPEN: Record<string, [string, 'view' | 'manage']> = {
  'GET admin/transactions': ['finances', 'view'],
  'GET admin/commissions': ['finances', 'view'],
  'GET admin/commissions/payouts/:pointId': ['finances', 'view'],
  'GET admin/withdrawals': ['finances', 'view'],
  'GET admin/customers': ['customers', 'view'],
  'GET admin/customers/facets': ['customers', 'view'],
  'PATCH admin/customers/:id/block': ['customers', 'manage'],
  'PATCH admin/customers/:id/unblock': ['customers', 'manage'],
  'GET admin/teleconsultation/summary': [T, 'view'],
  'GET admin/teleconsultation/doctors': [T, 'view'],
  'POST admin/teleconsultation/doctors': [T, 'manage'],
  'PUT admin/teleconsultation/doctors/:id': [T, 'manage'],
  'PATCH admin/teleconsultation/doctors/:id/active': [T, 'manage'],
  'POST admin/teleconsultation/doctors/:id/invite': [T, 'manage'],
  'GET admin/teleconsultation/doctors/:id/schedule': [T, 'view'],
  'PUT admin/teleconsultation/doctors/:id/schedule': [T, 'manage'],
  'GET admin/teleconsultation/centers': [T, 'view'],
  'POST admin/teleconsultation/centers': [T, 'manage'],
  'PUT admin/teleconsultation/centers/:id': [T, 'manage'],
  'PATCH admin/teleconsultation/centers/:id/active': [T, 'manage'],
  'POST admin/teleconsultation/centers/:id/invite': [T, 'manage'],
  'GET admin/teleconsultation/appointments': [T, 'view'],
  'GET admin/teleconsultation/appointments/facets': [T, 'view'],
  'POST admin/teleconsultation/appointments/:id/cancel': [T, 'manage'],
  'GET admin/teleconsultation/referrals': [T, 'view'],
  'GET admin/teleconsultation/referrals/facets': [T, 'view'],
  'GET admin/contraception/summary': [C, 'view'],
  'GET admin/contraception/methods': [C, 'view'],
  'POST admin/contraception/methods': [C, 'manage'],
  'PUT admin/contraception/methods/:id': [C, 'manage'],
  'PATCH admin/contraception/methods/:id/active': [C, 'manage'],
  'GET admin/contraception/requests': [C, 'view'],
  'GET admin/contraception/requests/:id': [C, 'view'],
  'POST admin/contraception/requests/:id/accept': [C, 'manage'],
  'POST admin/contraception/requests/:id/refuse': [C, 'manage'],
  'POST admin/contraception/requests/:id/followups': [C, 'manage'],
};

const routesOf = (c: any): string[] =>
  Object.getOwnPropertyNames(c.prototype)
    .map((m) => c.prototype[m])
    .filter((h) => typeof h === 'function' && Reflect.hasMetadata(METHOD_METADATA, h))
    .map((h) => `${RequestMethod[Reflect.getMetadata(METHOD_METADATA, h)]} ${[Reflect.getMetadata(PATH_METADATA, c), Reflect.getMetadata(PATH_METADATA, h)].filter((p) => p && p !== '/').join('/')}`);

const roles: Record<number, string> = { 1: 'super_admin', 2: 'team_member', 10: 'customer' };
let access: Record<string, string> = {};
// Comptes visés par un blocage : 5 = client, 1 = super admin
const targets: Record<number, string> = { 5: 'customer', 1: 'super_admin' };
const query = jest.fn(async (sql: string, p: any[] = []): Promise<any> => {
  if (sql.includes('FROM team_access')) return [p.slice(1).filter((d) => access[d]).map((d) => ({ domain: d, level: access[d] })), []];
  if (sql.includes('token_version FROM users')) return [[{ id: p[0], role: roles[p[0]], is_active: 1, token_version: 0 }], []];
  if (sql.includes("FROM users WHERE id = ? AND role = 'customer'")) return [targets[p[0]] === 'customer' ? [{ id: p[0], name: 'Awa' }] : [], []];
  return [{ affectedRows: 1 }, []];
});
const db = { query, getPool: () => ({ query }) };
const stub = () => new Proxy({}, { get: (_t, k) => (k === 'then' || typeof k === 'symbol' || /^on[A-Z]/.test(String(k)) ? undefined : async () => ({ ok: true })) });
const users = {
  getUsers: jest.fn(async (_q: any) => ({
    data: [{ id: 5, name: 'Awa', email: 'a@t.io', role: 'customer', is_active: 1, password: 'hash', totp_secret: 'secret', token_version: 3, orders_count: 2 }],
    total: 1,
  })),
  getUserFacets: jest.fn(async (_r?: string) => ({ total: 1 })),
};
const contraception = { adminRequest: jest.fn(async () => ({ ok: true })) };

describe('Équipe, lot finances, clients, téléconsultation et contraception', () => {
  let app: INestApplication;
  const call = (route: string, id: number) => {
    const [method, path] = route.split(' ');
    return (request(app.getHttpServer()) as any)[method.toLowerCase()](`/${path.replace(/:\w+/g, '5')}`)
      .set('Authorization', `Bearer ${jwt.sign({ id, permissions: [roles[id]], tv: 0 }, 'test-secret')}`);
  };
  const status = async (route: string, id = 2) => (await call(route, id)).status;

  beforeAll(async () => {
    const tc: any = stub();
    const contra: any = stub();
    const ref = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [TransactionsController, CommissionsController, AdminWithdrawalsController, CustomersAdminController, TcAdminController, ContraceptionAdminController],
      providers: [
        JwtStrategy,
        { provide: DatabaseService, useValue: db },
        { provide: TransactionsService, useFactory: stub },
        { provide: CommissionsService, useFactory: stub },
        { provide: WithdrawalsService, useFactory: stub },
        { provide: UsersService, useValue: users },
        CustomersAdminService,
        { provide: TcAdminService, useFactory: stub },
        { provide: TeleconsultationService, useValue: new Proxy(tc, { get: (t, k) => t[k] }) },
        { provide: ContraceptionService, useValue: new Proxy(contra, { get: (t, k) => (k === 'adminRequest' ? contraception.adminRequest : t[k]) }) },
        { provide: APP_GUARD, useClass: GlobalJwtAuthGuard },
        { provide: APP_GUARD, useClass: AccessGuard },
      ],
    }).compile();
    app = ref.createNestApplication();
    await app.init();
  });
  beforeEach(() => { access = {}; query.mockClear(); users.getUsers.mockClear(); users.getUserFacets.mockClear(); contraception.adminRequest.mockClear(); });
  afterAll(() => app?.close());

  it.each(Object.entries(OPEN))('%s : fermé sans accès, ouvert au bon niveau', async (route, [domain, level]) => {
    expect(await status(route)).toBe(403);
    access = Object.fromEntries(ACCESS_DOMAINS.filter((d) => d !== domain).map((d) => [d, 'manage']));
    expect(await status(route)).toBe(403);
    access = { [domain]: 'view' };
    expect(await status(route)).toBe(level === 'view' ? 200 : 403);
    access = { [domain]: 'manage' };
    expect(await status(route)).toBeLessThan(300);
    expect(await status(route, 1)).toBeLessThan(300);
  });

  it('toute autre route de ces écrans reste au super admin, même avec tous les accès', async () => {
    access = Object.fromEntries(ACCESS_DOMAINS.map((d) => [d, 'manage']));
    const others = [TransactionsController, CommissionsController, AdminWithdrawalsController, CustomersAdminController, TcAdminController, ContraceptionAdminController]
      .flatMap(routesOf)
      .filter((r) => !OPEN[r]);
    // Finances en « Voir » seulement (décision du 07/12/2026) : versements, taux, paiement et refus d'un retrait
    expect(others.sort()).toEqual([
      'POST admin/commissions/payouts',
      'POST admin/withdrawals/:id/pay',
      'POST admin/withdrawals/:id/reject',
      'PUT admin/commissions/:type',
    ]);
    for (const r of others) expect([r, await status(r)]).toEqual([r, 403]);
  });

  it('clients : la liste est limitée aux clients, sans mot de passe ni double authentification', async () => {
    access = { customers: 'view' };
    const res = await call('GET admin/customers', 2).query({ role: 'super_admin' }).expect(200);
    expect(users.getUsers).toHaveBeenLastCalledWith(expect.objectContaining({ role: 'customer' }));
    expect(res.body.data).toEqual([{ id: 5, name: 'Awa', email: 'a@t.io', role: 'customer', is_active: 1, orders_count: 2 }]);
    await call('GET admin/customers/facets', 2).expect(200);
    expect(users.getUserFacets).toHaveBeenLastCalledWith('customer');
  });

  it('clients : un membre ne bloque qu’un compte client', async () => {
    access = { customers: 'manage' };
    await call('PATCH admin/customers/:id/block', 2).expect(200);
    expect(query).toHaveBeenCalledWith("UPDATE users SET is_active = ? WHERE id = ? AND role = 'customer'", [0, 5]);
    query.mockClear();
    await (request(app.getHttpServer()) as any).patch('/admin/customers/1/block')
      .set('Authorization', `Bearer ${jwt.sign({ id: 2, permissions: ['team_member'], tv: 0 }, 'test-secret')}`)
      .expect(404);
    expect(query.mock.calls.some(([sql]) => String(sql).startsWith('UPDATE users'))).toBe(false);
  });

  it('contraception : le journal santé inscrit le vrai rôle du lecteur', async () => {
    access = { contraception: 'view' };
    await call('GET admin/contraception/requests/:id', 2).expect(200);
    const last = () => { const calls: any[] = contraception.adminRequest.mock.calls; const c = calls[calls.length - 1]; return [c[0], c[1], c[3]]; };
    expect(last()).toEqual([5, 2, 'team_member']);
    await call('GET admin/contraception/requests/:id', 1).expect(200);
    expect(last()).toEqual([5, 1, 'super_admin']);
  });
});
