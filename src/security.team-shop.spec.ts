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
import { CategoriesController } from './categories/categories.controller';
import { CategoriesService } from './categories/categories.service';
import { DatabaseService } from './database/database.services';
import { ProductsController } from './products/products.controller';
import { ProductsService } from './products/products.service';
import {
  ApproveShopController, DisapproveShop, DisapproveShopController, ShopsController, StaffsController,
} from './shops/shops.controller';
import { ShopsService } from './shops/shops.service';
import { TagsController } from './tags/tags.controller';
import { TagsService } from './tags/tags.service';
import { TypesController } from './types/types.controller';
import { TypesService } from './types/types.service';
import { UploadsController } from './uploads/uploads.controller';

const request = ((supertest as any).default ?? supertest) as (app: any) => supertest.SuperTest<supertest.Test>;
jest.setTimeout(60000);

// Étape 5, Boutique et produits (09/12/2026, rapports/PROPOSITION_ROLES_ADMIN.md, décision 6) :
// produits, stock et étiquettes ; les boutiques restent au super admin, les suppressions aussi.
const OPEN: Record<string, 'view' | 'manage'> = {
  'GET products/admin-facets': 'view',
  'POST products': 'manage',
  'PUT products/:id': 'manage',
  'POST tags': 'manage',
  'PUT tags/:id': 'manage',
  'POST attachments': 'manage',
};

const routesOf = (c: any): string[] =>
  Object.getOwnPropertyNames(c.prototype)
    .map((m) => c.prototype[m])
    .filter((h) => typeof h === 'function' && Reflect.hasMetadata(METHOD_METADATA, h))
    .map((h) => `${RequestMethod[Reflect.getMetadata(METHOD_METADATA, h)]} ${[Reflect.getMetadata(PATH_METADATA, c), Reflect.getMetadata(PATH_METADATA, h)].filter((p) => p && p !== '/').join('/')}`);

// 30 : propriétaire de la boutique 7 ; le produit 5 est dans la boutique 8
const roles: Record<number, string> = { 1: 'super_admin', 2: 'team_member', 10: 'customer', 30: 'store_owner' };
let access: Record<string, string> = {};
const query = jest.fn(async (sql: string, p: any[] = []): Promise<any> => {
  if (sql.includes('FROM team_access')) return [p.slice(1).filter((d) => access[d]).map((d) => ({ domain: d, level: access[d] })), []];
  if (sql.includes('token_version FROM users')) return [[{ id: p[0], role: roles[p[0]], is_active: 1, token_version: 0 }], []];
  if (sql.includes('SELECT owner_id FROM shops')) return [[{ owner_id: 30 }], []];
  if (sql.includes('SELECT shop_id FROM products')) return [[{ shop_id: 8 }], []];
  if (sql.includes('FROM shops WHERE id = ? AND owner_id = ?')) return [p[0] === 7 && p[1] === 30 ? [{ id: 7 }] : [], []];
  return [[], []];
});
const db = { query, getPool: () => ({ query }) };
const stub = () => new Proxy({}, { get: (_t, k) => (k === 'then' || typeof k === 'symbol' || /^on[A-Z]/.test(String(k)) ? undefined : async () => ({ ok: true })) });
const products: any = { create: jest.fn(async () => ({ ok: true })), update: jest.fn(async () => ({ ok: true })), getAdminProductFacets: jest.fn(async () => ({ ok: true })) };

describe('Équipe, lot Boutique et produits', () => {
  let app: INestApplication;
  const call = (route: string, id: number) => {
    const [method, path] = route.split(' ');
    return (request(app.getHttpServer()) as any)[method.toLowerCase()](`/${path.replace(/:\w+/g, '5')}`)
      .set('Authorization', `Bearer ${jwt.sign({ id, permissions: [roles[id]], tv: 0 }, 'test-secret')}`);
  };
  // Le corps porte la boutique 8 (création) ; l'envoi de fichiers sans fichier répond 400, après les contrôles d'accès
  const status = async (route: string, id = 2) => (await call(route, id).send(route === 'POST products' ? { shop_id: 8 } : {})).status;
  const passes = (s: number) => s !== 401 && s !== 403;

  beforeAll(async () => {
    const controllers = [
      ProductsController, TagsController, UploadsController, ShopsController, DisapproveShop, DisapproveShopController,
      ApproveShopController, StaffsController, CategoriesController, TypesController,
    ];
    const ref = await Test.createTestingModule({
      imports: [PassportModule],
      controllers,
      providers: [
        JwtStrategy,
        { provide: DatabaseService, useValue: db },
        { provide: ProductsService, useValue: new Proxy(products, { get: (t, k) => t[k] ?? (stub() as any)[k] }) },
        { provide: TagsService, useFactory: stub },
        { provide: ShopsService, useFactory: stub },
        { provide: CategoriesService, useFactory: stub },
        { provide: TypesService, useFactory: stub },
        { provide: APP_GUARD, useClass: GlobalJwtAuthGuard },
        { provide: APP_GUARD, useClass: AccessGuard },
      ],
    }).compile();
    app = ref.createNestApplication();
    await app.init();
  });
  beforeEach(() => { access = {}; query.mockClear(); products.create.mockClear(); products.update.mockClear(); });
  afterAll(() => app?.close());

  it.each(Object.entries(OPEN))('%s : fermé sans accès, ouvert au bon niveau', async (route, level) => {
    expect(await status(route)).toBe(403);
    access = Object.fromEntries(ACCESS_DOMAINS.filter((d) => d !== 'shop').map((d) => [d, 'manage']));
    expect(await status(route)).toBe(403);
    access = { shop: 'view' };
    expect(passes(await status(route))).toBe(level === 'view');
    access = { shop: 'manage' };
    expect(passes(await status(route))).toBe(true);
    expect(passes(await status(route, 1))).toBe(true);
  });

  it('boutiques, suppressions, catégories et types restent au super admin, même avec tous les accès', async () => {
    access = Object.fromEntries(ACCESS_DOMAINS.map((d) => [d, 'manage']));
    const writes = [ProductsController, TagsController, UploadsController, ShopsController, DisapproveShop, DisapproveShopController, ApproveShopController, StaffsController, CategoriesController, TypesController]
      .flatMap(routesOf)
      .filter((r) => !r.startsWith('GET ') && !OPEN[r]);
    expect(writes).toEqual(expect.arrayContaining([
      'DELETE products/:id', 'DELETE tags/:id', 'POST shops', 'PUT shops/:id', 'DELETE shops/:id', 'POST shops/approve',
      'POST approve-shop', 'POST disapprove-shop', 'POST staffs', 'POST categories', 'POST types',
    ]));
    for (const r of writes) expect([r, await status(r)]).toEqual([r, 403]);
  });

  it('le membre « Gérer » agit sur toute boutique ; le propriétaire reste limité à la sienne', async () => {
    access = { shop: 'manage' };
    await call('PUT products/:id', 2).send({ name: 'Kit' }).expect(200);
    expect(products.update).toHaveBeenCalledTimes(1);
    await call('POST products', 2).send({ shop_id: 8 }).expect(201);
    expect(products.create).toHaveBeenLastCalledWith(expect.objectContaining({ shop_id: 8, owner_id: 30 }));
    // Le propriétaire de la boutique 7 ne touche pas un produit de la boutique 8
    expect((await call('PUT products/:id', 30).send({ name: 'Kit' })).status).toBe(403);
    expect((await call('POST products', 30).send({ shop_id: 8 })).status).toBe(403);
    expect((await call('POST products', 30).send({ shop_id: 7 })).status).toBe(201);
  });

  it('compteurs : le membre « Voir » lit toutes les boutiques, le propriétaire doit nommer la sienne', async () => {
    access = { shop: 'view' };
    await call('GET products/admin-facets', 2).expect(200);
    expect((await call('GET products/admin-facets', 30)).status).toBe(403);
    await call('GET products/admin-facets?shop_id=7', 30).expect(200);
  });
});
