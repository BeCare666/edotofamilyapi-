process.env.JWT_SECRET_KEY = 'test-secret';
process.env.NEW_DEVICE_ROLES = 'off';

import { Controller, Get, INestApplication, Post, UseGuards } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import * as fs from 'fs';
import * as jwt from 'jsonwebtoken';
import * as path from 'path';
import * as supertest from 'supertest';
import { Access, ACCESS_DOMAINS, AccessGuard, accessAllows, OPEN_DOMAINS } from './auth/access';
import { AuthService } from './auth/auth.service';
import { GlobalJwtAuthGuard } from './auth/global-jwt-auth.guard';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { JwtStrategy } from './auth/jwt.strategy';
import { Roles, STORE_OWNER, SUPER_ADMIN } from './auth/roles.decorator';
import { RolesGuard } from './auth/roles.guard';
import { sessionMaxSeconds } from './auth/session';
import { SensitiveAction, StepUpGuard } from './auth/step-up';
import { totpRequired } from './auth/totp';
import { AdminAuditInterceptor } from './common/admin-audit';
import { DatabaseService } from './database/database.services';

const request = ((supertest as any).default ?? supertest) as (app: any) => supertest.SuperTest<supertest.Test>;

// Équipe E.doto family, étape 2 (07/12/2026, rapports/PROPOSITION_ROLES_ADMIN.md)
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(SUPER_ADMIN)
@Controller('demo')
class DemoController {
  @Get('closed') closed() { return { ok: true }; }
  @Access('orders', 'view') @Get('orders') view() { return { ok: true }; }
  @Access('orders', 'manage') @Post('orders') manage() { return { ok: true }; }
  @Access('orders', 'view', STORE_OWNER) @Get('shared') shared() { return { ok: true }; }
  @Access('finances', 'manage') @Post('finances') pay() { return { ok: true }; }
  @SensitiveAction() @Access('orders', 'manage') @Post('sensitive') sensitive() { return { ok: true }; }
}

describe('Accès par domaine', () => {
  let app: INestApplication;
  let access: Record<string, string> = {};
  const roles: Record<number, string> = { 1: 'super_admin', 2: 'team_member', 10: 'customer', 30: 'store_owner' };
  const query = jest.fn(async (sql: string, p: any[] = []): Promise<any> => {
    if (sql.includes('FROM team_access')) return [p.slice(1).filter((d) => access[d]).map((d) => ({ domain: d, level: access[d] })), []];
    if (sql.includes('FROM users')) return [[{ id: p[0], role: roles[p[0]], is_active: 1, token_version: 0, totp_enabled_at: null }], []];
    return [{}, []];
  });
  const call = (method: 'get' | 'post', url: string, id: number) =>
    request(app.getHttpServer())[method](`/demo/${url}`).set('Authorization', `Bearer ${jwt.sign({ id, permissions: [roles[id]], tv: 0 }, 'test-secret')}`);

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [DemoController],
      providers: [
        JwtStrategy,
        { provide: DatabaseService, useValue: { query } },
        { provide: APP_GUARD, useClass: GlobalJwtAuthGuard },
        { provide: APP_GUARD, useClass: AccessGuard },
        { provide: APP_GUARD, useClass: StepUpGuard },
        { provide: APP_INTERCEPTOR, useClass: AdminAuditInterceptor },
      ],
    }).compile();
    app = ref.createNestApplication();
    await app.init();
  });
  beforeEach(() => { access = {}; query.mockClear(); });
  afterAll(() => app.close());

  it('membre sans accès : tout est refusé', async () => {
    await call('get', 'closed', 2).expect(403);
    await call('get', 'orders', 2).expect(403);
    await call('post', 'orders', 2).expect(403);
  });

  it('Voir : lecture seule ; Gérer : lecture et action ; un autre domaine ne donne rien', async () => {
    access = { orders: 'view' };
    await call('get', 'orders', 2).expect(200);
    await call('post', 'orders', 2).expect(403);
    access = { orders: 'manage' };
    await call('get', 'orders', 2).expect(200);
    await call('post', 'orders', 2).expect(201);
    access = { campaigns: 'manage' };
    await call('get', 'orders', 2).expect(403);
  });

  it('route d’admin sans @Access : refusée même avec tous les accès', async () => {
    access = Object.fromEntries(ACCESS_DOMAINS.map((d) => [d, 'manage']));
    await call('get', 'closed', 2).expect(403);
  });

  it('accès retiré : refus dès la requête suivante, même session', async () => {
    access = { orders: 'view' };
    await call('get', 'orders', 2).expect(200);
    access = {};
    await call('get', 'orders', 2).expect(403);
  });

  it('finances : « Gérer » reste au super admin', async () => {
    access = { finances: 'manage' };
    await call('post', 'finances', 2).expect(403);
    await call('post', 'finances', 1).expect(201);
    expect(accessAllows('finances', 'manage', 'view')).toBe(true);
    expect(accessAllows('orders', 'autre', 'view')).toBe(false);
  });

  it('super admin : tout passe, sans lire les tables de l’équipe', async () => {
    await call('get', 'closed', 1).expect(200);
    await call('post', 'orders', 1).expect(201);
    expect(query.mock.calls.some(([sql]) => sql.includes('team_access'))).toBe(false);
  });

  it('autres rôles : seulement ceux déjà admis sur la route ; sans jeton : 401', async () => {
    await call('get', 'shared', 30).expect(200);
    await call('get', 'orders', 30).expect(403);
    await call('get', 'shared', 10).expect(403);
    await request(app.getHttpServer()).get('/demo/orders').expect(401);
  });

  it('action sensible : le code est toujours demandé à un membre', async () => {
    access = { orders: 'manage' };
    const res = await call('post', 'sensitive', 2).expect(403);
    expect(res.body.error).toBe('STEP_UP_REQUIRED');
  });

  it('journal : l’action d’un membre est inscrite avec son domaine', async () => {
    access = { orders: 'manage' };
    await call('post', 'orders', 2).expect(201);
    const log: any = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO admin_audit_log'));
    expect(log[0]).toContain('ip, domain)');
    expect(log[1].slice(0, 2)).toEqual([2, 'team_member']);
    expect(log[1][8]).toBe('orders');
  });
});

describe('Connexion d’un membre de l’équipe', () => {
  const login = async (row: any) => {
    const user = { id: 2, email: 'a@t.io', password: await bcrypt.hash('Motdepasse1', 4), role: 'team_member', is_active: 1, is_verified: 1, token_version: 0, ...row };
    const query = jest.fn(async () => [[user], []]);
    return new AuthService({ query, getPool: () => ({ query }) } as any).login('a@t.io', 'Motdepasse1');
  };

  it('double authentification obligatoire même si TOTP_ROLES est vide', async () => {
    delete process.env.TOTP_ROLES;
    expect(totpRequired('team_member')).toBe(true);
    expect(totpRequired('customer')).toBe(false);
    const res: any = await login({});
    expect(res).toMatchObject({ totp_required: true, setup_required: true });
    expect(res.token).toBeUndefined();
  });

  it('compte suspendu ou e-mail non confirmé : refusé ; session de 12 h au plus', async () => {
    await expect(login({ is_active: 0 })).rejects.toThrow('désactivé');
    await expect(login({ is_verified: 0 })).rejects.toThrow('Confirmez');
    expect(sessionMaxSeconds('team_member')).toBe(12 * 3600);
  });
});

describe('Inventaire', () => {
  const files = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(path.join(dir, f.name)) : [path.join(dir, f.name)]));
  const sources = files(__dirname).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts')).map((f) => ({ f: path.basename(f), text: fs.readFileSync(f, 'utf8') }));

  // Complétée à chaque lot (étapes 4 à 6) : fichiers dont des routes sont ouvertes à l'équipe
  it('fichiers dont des routes sont ouvertes à l’équipe : liste fermée', () =>
    expect(sources.filter((s) => /^\s*@(Access|MemberAccess)\(/m.test(s.text)).map((s) => s.f).sort()).toEqual([
      'campaigns-admin.controller.ts', 'delivery.controller.ts', 'orders.controller.ts', 'pickup-admin.controller.ts', // étape 4
      'questions.controller.ts', 'site-appearance.controller.ts', 'site-hero.ts', 'site-info.ts', 'sponsors.controller.ts', // étape 5
      'products.controller.ts', 'tags.controller.ts', 'uploads.controller.ts', // étape 5, Boutique et produits
      'commissions.controller.ts', 'withdrawals.ts', 'transactions.ts', 'customers-admin.controller.ts', // étape 6
      'teleconsultation.controller.ts', 'contraception.controller.ts', // étape 6, santé
    ].sort()));

  it('domaines utilisés par les routes = domaines annoncés ouverts', () => {
    // Un domaine seul ou une liste : @Access('orders', …) ou @Access(['sponsors', 'campaigns'], …)
    const used = new Set(sources.flatMap((s) =>
      [...s.text.matchAll(/^\s*@(?:Access|MemberAccess)\((\[[^\]]*\]|'\w+')/gm)].flatMap((m) => [...m[1].matchAll(/'(\w+)'/g)].map((d) => d[1]))));
    expect([...used].sort()).toEqual([...OPEN_DOMAINS].sort());
  });

  it('routes ouvertes à tout membre sans domaine : liste fermée', () =>
    expect(sources.filter((s) => /^\s*@AnyMember\(/m.test(s.text)).map((s) => s.f).sort()).toEqual(['admin-notifications.controller.ts', 'team.controller.ts']));

  it('TEAM_MEMBER n’est jamais donné à une route sans domaine (@Roles direct)', () =>
    expect(sources.filter((s) => s.f !== 'access.ts' && /@Roles\([^)]*(TEAM_MEMBER|team_member)/.test(s.text)).map((s) => s.f)).toEqual([]));

  it('le contrôle est branché dans l’application, entre la session et la demande de code', () => {
    const app = sources.find((s) => s.f === 'app.module.ts')!.text;
    const at = ['GlobalJwtAuthGuard', 'AccessGuard', 'StepUpGuard'].map((g) => app.indexOf(`useClass: ${g} `));
    expect(at.every((i) => i > 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });
});
