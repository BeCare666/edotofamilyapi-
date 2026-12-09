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
import { DatabaseService } from './database/database.services';
import { QuestionController } from './questions/questions.controller';
import { QuestionService } from './questions/questions.service';
import { SiteAppearanceController } from './site-appearance/site-appearance.controller';
import { SiteAppearanceService } from './site-appearance/site-appearance.service';
import { SiteHeroController, SiteHeroService } from './site-appearance/site-hero';
import { SiteInfoController, SiteInfoService } from './site-appearance/site-info';
import { SponsorAccountService } from './sponsors/sponsor-account.service';
import { SponsorExportsAdminService } from './sponsors/sponsor-exports-admin.service';
import { SponsorLogoService } from './sponsors/sponsor-logo.service';
import { SponsorProposalsService } from './sponsors/sponsor-proposals.service';
import { SponsorsAdminController } from './sponsors/sponsors.controller';

const request = ((supertest as any).default ?? supertest) as (app: any) => supertest.SuperTest<supertest.Test>;
jest.setTimeout(60000);

// Étape 5 (09/12/2026, rapports/PROPOSITION_ROLES_ADMIN.md) : campagnes, sponsors, avis et questions, apparence du site
const OPEN: Record<string, [string, 'view' | 'manage']> = {
  'GET admin/campaigns': ['campaigns', 'view'],
  'GET admin/campaigns/facets': ['campaigns', 'view'],
  'GET admin/campaigns/:id': ['campaigns', 'view'],
  'POST admin/campaigns': ['campaigns', 'manage'],
  'PUT admin/campaigns/:id': ['campaigns', 'manage'],
  'GET admin/campaign-proposals': ['campaigns', 'view'],
  'GET admin/campaign-proposals/facets': ['campaigns', 'view'],
  'GET admin/campaign-proposals/:id': ['campaigns', 'view'],
  'POST admin/campaign-proposals/:id/approve': ['campaigns', 'manage'],
  'POST admin/campaign-proposals/:id/reject': ['campaigns', 'manage'],
  'POST admin/sponsors': ['sponsors', 'manage'],
  'POST admin/sponsors/:id/logo': ['sponsors', 'manage'],
  'DELETE admin/sponsors/:id/logo': ['sponsors', 'manage'],
  'PATCH admin/sponsors/:id/visibility': ['sponsors', 'manage'],
  'POST admin/sponsors/:id/invite': ['sponsors', 'manage'],
  'GET admin/sponsor-exports': ['sponsors', 'view'],
  'PUT admin/site-appearance': ['appearance', 'manage'],
  'POST admin/site-hero/:slot': ['appearance', 'manage'],
  'DELETE admin/site-hero/:slot': ['appearance', 'manage'],
  'PUT admin/site-info': ['appearance', 'manage'],
  'PUT questions/:id': ['reviews', 'manage'],
};
// Lecture minimale : la liste des sponsors sert aussi au formulaire de campagne
const SHARED = 'GET admin/sponsors';

const routesOf = (c: any): string[] =>
  Object.getOwnPropertyNames(c.prototype)
    .map((m) => c.prototype[m])
    .filter((h) => typeof h === 'function' && Reflect.hasMetadata(METHOD_METADATA, h))
    .map((h) => `${RequestMethod[Reflect.getMetadata(METHOD_METADATA, h)]} ${[Reflect.getMetadata(PATH_METADATA, c), Reflect.getMetadata(PATH_METADATA, h)].filter((p) => p && p !== '/').join('/')}`);

const roles: Record<number, string> = { 1: 'super_admin', 2: 'team_member', 10: 'customer' };
let access: Record<string, string> = {};
const query = jest.fn(async (sql: string, p: any[] = []): Promise<any> => {
  if (sql.includes('FROM team_access')) return [p.slice(1).filter((d) => access[d]).map((d) => ({ domain: d, level: access[d] })), []];
  if (sql.includes('token_version FROM users')) return [[{ id: p[0], role: roles[p[0]], is_active: 1, token_version: 0 }], []];
  return [[], []];
});
const db = { query, getPool: () => ({ query }) };
const stub = () => new Proxy({}, { get: (_t, k) => (k === 'then' || typeof k === 'symbol' || /^on[A-Z]/.test(String(k)) ? undefined : async () => ({ ok: true })) });
const sponsor = { id: 3, name: 'UNFPA', email: 'contact@exemple.org', phone: '+229 00 00 00 00', contact_name: 'Contact' };
const questions = { update: jest.fn(async () => ({ ok: true })) };

describe('Équipe, lot campagnes, sponsors, avis et apparence', () => {
  let app: INestApplication;
  const call = (route: string, id: number) => {
    const [method, path] = route.split(' ');
    return (request(app.getHttpServer()) as any)[method.toLowerCase()](`/${path.replace(':slot', 'desktop').replace(/:\w+/g, '5')}`)
      .set('Authorization', `Bearer ${jwt.sign({ id, permissions: [roles[id]], tv: 0 }, 'test-secret')}`);
  };
  const status = async (route: string, id = 2) => (await call(route, id)).status;

  beforeAll(async () => {
    const campaigns: any = stub();
    const ref = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [CampaignsAdminController, SponsorsAdminController, SiteAppearanceController, SiteHeroController, SiteInfoController, QuestionController],
      providers: [
        JwtStrategy,
        { provide: DatabaseService, useValue: db },
        { provide: CampaignsAdminService, useValue: new Proxy(campaigns, { get: (t, k) => (k === 'listSponsors' ? async () => [{ ...sponsor }] : t[k]) }) },
        { provide: CampaignRequestsService, useFactory: stub },
        { provide: SponsorAccountService, useFactory: stub },
        { provide: SponsorExportsAdminService, useFactory: stub },
        { provide: SponsorProposalsService, useFactory: stub },
        { provide: SponsorLogoService, useFactory: stub },
        { provide: SiteAppearanceService, useFactory: stub },
        { provide: SiteHeroService, useFactory: stub },
        { provide: SiteInfoService, useFactory: stub },
        { provide: QuestionService, useValue: questions },
        { provide: APP_GUARD, useClass: GlobalJwtAuthGuard },
        { provide: APP_GUARD, useClass: AccessGuard },
      ],
    }).compile();
    app = ref.createNestApplication();
    await app.init();
  });
  beforeEach(() => { access = {}; query.mockClear(); questions.update.mockClear(); });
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
    const closed = [CampaignsAdminController, SponsorsAdminController, SiteAppearanceController, SiteHeroController, SiteInfoController, QuestionController]
      .flatMap(routesOf)
      .filter((r) => !OPEN[r] && r !== SHARED && !r.startsWith('GET questions') && r !== 'GET site-appearance' && r !== 'GET site-hero' && r !== 'GET site-info');
    // Demandes de kit : étape 4 ; création d'une question : tout client connecté
    const others = closed.filter((r) => !r.includes('campaign-requests') && r !== 'POST questions');
    expect(others.sort()).toEqual([
      'DELETE admin/campaigns/:id',
      'DELETE questions/:id',
      'GET admin/campaigns/:id/export',
      'GET admin/campaigns/export',
      'POST admin/sponsor-exports/:id/approve',
      'POST admin/sponsor-exports/:id/reject',
    ]);
    for (const r of others) expect([r, await status(r)]).toEqual([r, 403]);
  });

  it('liste des sponsors : complète avec l’accès Sponsors, le nom seul avec l’accès Campagnes', async () => {
    expect((await call(SHARED, 2)).status).toBe(403);
    access = { reviews: 'manage', appearance: 'manage' };
    expect((await call(SHARED, 2)).status).toBe(403);
    access = { campaigns: 'view' };
    expect((await call(SHARED, 2)).body).toEqual([{ id: 3, name: 'UNFPA' }]);
    access = { campaigns: 'manage', sponsors: 'view' };
    expect((await call(SHARED, 2)).body).toEqual([sponsor]);
    access = {};
    expect((await call(SHARED, 1)).body).toEqual([sponsor]);
  });

  it('question : le membre répond, sans réécrire la question du client ; le super admin garde tout', async () => {
    access = { reviews: 'manage' };
    await call('PUT questions/:id', 2).send({ question: 'Réécrite', answer: 'Réponse' }).expect(200);
    expect(questions.update).toHaveBeenLastCalledWith(5, { answer: 'Réponse' });
    await call('PUT questions/:id', 2).send({ question: 'Réécrite' }).expect(200);
    expect(questions.update).toHaveBeenLastCalledWith(5, {});
    await call('PUT questions/:id', 1).send({ question: 'Corrigée', answer: 'Réponse' }).expect(200);
    expect(questions.update).toHaveBeenLastCalledWith(5, { question: 'Corrigée', answer: 'Réponse' });
  });
});
