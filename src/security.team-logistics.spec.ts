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
import { CampaignRequestsService } from './campaigns/campaign-requests.service';
import { CampaignsAdminController } from './campaigns/campaigns-admin.controller';
import { CampaignsAdminService } from './campaigns/campaigns-admin.service';
import { MASKED_OTP } from './common/sanitize';
import { DatabaseService } from './database/database.services';
import { DeliveryAdminController } from './delivery/delivery.controller';
import { DeliveryService } from './delivery/delivery.service';
import { OrdersController } from './orders/orders.controller';
import { OrdersService } from './orders/orders.service';
import { PickupAdminController } from './pickup/pickup-admin.controller';
import { PickupAdminService } from './pickup/pickup-admin.service';
import { UsersController } from './users/users.controller';
import { UsersService } from './users/users.service';

const request = ((supertest as any).default ?? supertest) as (app: any) => supertest.SuperTest<supertest.Test>;
jest.setTimeout(60000);

// Étape 4 (08/12/2026, rapports/PROPOSITION_ROLES_ADMIN.md) : commandes et livraisons, demandes de kit, points de retrait
const OPEN: Record<string, [string, 'view' | 'manage']> = {
  'GET orders': ['orders', 'view'],
  'GET orders/facets': ['orders', 'view'],
  'GET orders/:id': ['orders', 'view'],
  'GET orders/:id/invoice': ['orders', 'view'],
  'PATCH orders/:id/process': ['orders', 'manage'],
  'PATCH orders/:id/unprocess': ['orders', 'manage'],
  'GET admin/delivery/orders': ['orders', 'view'],
  'POST admin/delivery/orders/:orderId/assign': ['orders', 'manage'],
  'POST admin/delivery/orders/:orderId/deactivate': ['orders', 'manage'],
  'POST admin/delivery/orders/:orderId/unblock': ['orders', 'manage'],
  'GET admin/campaign-requests': ['kit_requests', 'view'],
  'GET admin/campaign-requests/facets': ['kit_requests', 'view'],
  'PATCH admin/campaign-requests/:id/process': ['kit_requests', 'manage'],
  'PATCH admin/campaign-requests/:id/unprocess': ['kit_requests', 'manage'],
  'GET admin/pickup-points': ['pickup_points', 'view'],
  'GET admin/pickup-points/facets': ['pickup_points', 'view'],
  'POST admin/pickup-points/:id/resend-verification': ['pickup_points', 'manage'],
  'PATCH admin/pickup-points/:id/approve': ['pickup_points', 'manage'],
  'PATCH admin/pickup-points/:id/block': ['pickup_points', 'manage'],
  'PATCH admin/pickup-points/:id/unblock': ['pickup_points', 'manage'],
};

// Routes réelles d'un contrôleur, lues dans ses métadonnées : une route ajoutée plus tard est contrôlée d'office
const routesOf = (c: any): string[] =>
  Object.getOwnPropertyNames(c.prototype)
    .map((m) => c.prototype[m])
    .filter((h) => typeof h === 'function' && Reflect.hasMetadata(METHOD_METADATA, h))
    .map((h) => `${RequestMethod[Reflect.getMetadata(METHOD_METADATA, h)]} ${[Reflect.getMetadata(PATH_METADATA, c), Reflect.getMetadata(PATH_METADATA, h)].filter((p) => p && p !== '/').join('/')}`);

const roles: Record<number, string> = { 1: 'super_admin', 2: 'team_member', 10: 'customer' };
const order = { id: 5, customer_id: 10, pickup_point_id: 20, otp_code: '123456', order_status: 'order-processing', payment_status: 'payment-success', tracking_number: 'T5' };
let access: Record<string, string> = {};
const query = jest.fn(async (sql: string, p: any[] = []): Promise<any> => {
  if (sql.includes('FROM team_access')) return [p.slice(1).filter((d) => access[d]).map((d) => ({ domain: d, level: access[d] })), []];
  if (sql.includes('token_version FROM users')) return [[{ id: p[0], role: roles[p[0]], is_active: 1, token_version: 0 }], []];
  if (sql.includes('COUNT(*) as total FROM orders')) return [[{ total: 1 }], []];
  if (sql.includes('FROM orders')) return [[{ ...order }], []];
  return [[], []];
});
const db = { query, getPool: () => ({ query }) };
// Service factice : toute méthode répond ok (seuls les droits sont jugés ici)
const stub = () => new Proxy({}, { get: (_t, k) => (k === 'then' || typeof k === 'symbol' || String(k).startsWith('on') ? undefined : async () => ({ ok: true })) });

describe('Équipe, lot logistique', () => {
  let app: INestApplication;
  const call = (route: string, id: number, qs = '') => {
    const [method, path] = route.split(' ');
    return (request(app.getHttpServer()) as any)[method.toLowerCase()](`/${path.replace(/:\w+/g, '5')}${qs}`)
      .set('Authorization', `Bearer ${jwt.sign({ id, permissions: [roles[id]], tv: 0 }, 'test-secret')}`);
  };
  const status = async (route: string, id = 2) => (await call(route, id)).status;

  beforeAll(async () => {
    const orders: any = new (OrdersService as any)(null, db);
    orders.setProcessed = async () => ({ ok: true });
    orders.getClientInvoice = async () => ({ ok: true });
    orders.getOrderFacets = async () => ({ ok: true });
    orders.getOrderByIdOrTrackingNumber = async () => ({ ...order });
    const ref = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [OrdersController, DeliveryAdminController, CampaignsAdminController, PickupAdminController, UsersController],
      providers: [
        JwtStrategy,
        { provide: DatabaseService, useValue: db },
        { provide: OrdersService, useValue: orders },
        { provide: DeliveryService, useFactory: stub },
        { provide: CampaignsAdminService, useFactory: stub },
        { provide: CampaignRequestsService, useFactory: stub },
        { provide: PickupAdminService, useFactory: stub },
        { provide: UsersService, useFactory: stub },
        { provide: APP_GUARD, useClass: GlobalJwtAuthGuard },
        { provide: APP_GUARD, useClass: AccessGuard },
      ],
    }).compile();
    app = ref.createNestApplication();
    await app.init();
  });
  beforeEach(() => { access = {}; query.mockClear(); });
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
    // Campagnes et sponsors : ouverts à l'étape 5, contrôlés dans security.team-content.spec.ts
    const later = (r: string) => /^(GET|POST|PUT) admin\/(sponsors|campaigns)(\/facets|\/:id)?$/.test(r);
    const closed = [DeliveryAdminController, CampaignsAdminController, PickupAdminController].flatMap(routesOf).filter((r) => !OPEN[r] && !later(r));
    expect(closed).toEqual(expect.arrayContaining(['PUT admin/delivery/settings', 'DELETE admin/campaigns/:id', 'GET admin/campaigns/export']));
    closed.push('PUT orders/:id', 'DELETE orders/:id', 'PATCH orders/:id/archive', 'PATCH orders/:id/unarchive', 'GET orders/new', 'POST users/block-user', 'POST users/unblock-user');
    for (const r of closed) expect([r, await status(r)]).toEqual([r, 403]);
  });

  it('code de retrait : masqué en « Voir », lisible en « Gérer », dans la liste et le détail', async () => {
    access = { orders: 'view' };
    expect((await call('GET orders', 2)).body.data[0].otp_code).toBe(MASKED_OTP);
    expect((await call('GET orders/:id', 2)).body.otp_code).toBe(MASKED_OTP);
    access = { orders: 'manage' };
    expect((await call('GET orders', 2)).body.data[0].otp_code).toBe('123456');
    expect((await call('GET orders/:id', 2)).body.otp_code).toBe('123456');
  });

  it('recherche : le code ne se devine pas en « Voir » ; autant de paramètres que de « ? »', async () => {
    for (const [level, searchable] of [['view', false], ['manage', true]] as const) {
      access = { orders: level };
      query.mockClear();
      await call('GET orders', 2, '?search=1234').expect(200);
      const [sql, params]: any = query.mock.calls.find(([s]) => s.includes('SELECT * FROM orders'));
      expect(sql.includes('otp_code')).toBe(searchable);
      expect(sql.split('?').length - 1).toBe(params.length);
    }
  });

  it('client : rien ne change, ses commandes seulement', async () => {
    await call('GET orders', 10).expect(200);
    const [sql, params]: any = query.mock.calls.find(([s]) => s.includes('SELECT * FROM orders'));
    expect(sql).toContain('customer_id = ?');
    expect(params[0]).toBe(10);
    expect(query.mock.calls.some(([s]) => s.includes('team_access'))).toBe(false);
  });
});

describe('Bloquer un point de retrait', () => {
  const run = (row: any) => {
    const q = jest.fn(async (sql: string): Promise<any> => (sql.startsWith('SELECT') ? [row ? [row] : [], []] : [{ affectedRows: 1 }, []]));
    return { q, service: new PickupAdminService({ getPool: () => ({ query: q }) } as any) };
  };

  it('un autre type de compte est introuvable : rien n’est écrit', async () => {
    const { q, service } = run(null);
    await expect(service.setBlocked(1, true)).rejects.toThrow('introuvable');
    expect((q.mock.calls[0] as any)[0]).toContain("role = 'super_pickuppoint'");
    expect(q).toHaveBeenCalledTimes(1);
  });

  it('point en attente : refusé ; point validé : bloqué et sessions fermées', async () => {
    await expect(run({ id: 20, name: 'P', pickup_approved: 0 }).service.setBlocked(20, true)).rejects.toThrow('pas encore validé');
    const { q, service } = run({ id: 20, name: 'P', pickup_approved: 1 });
    expect((await service.setBlocked(20, true)).message).toBe('P est bloqué.');
    expect((q.mock.calls[1] as any)[1]).toEqual([0, 20]);
    expect((q.mock.calls[2] as any)[0]).toContain('token_version = token_version + 1');
  });
});
