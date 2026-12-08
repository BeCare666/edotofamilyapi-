import 'reflect-metadata';
jest.mock('../auth/mailer', () => ({ sendVerificationEmail: jest.fn(async () => undefined) }));
import { AdminNotificationsService } from '../admin-notifications/admin-notifications.service';
import { usableAccess } from '../auth/access';
import { sendVerificationEmail } from '../auth/mailer';
import { SENSITIVE_KEY } from '../auth/step-up';
import { maskUrl } from '../common/request-log';
import { sha256 } from '../sponsors/sponsor-rules';
import { catalog, parseAccess, PROFILES } from './team-rules';
import { TeamController } from './team.controller';
import { TeamService } from './team.service';

// Équipe E.doto family, étape 3 (08/12/2026)
const mail = sendVerificationEmail as jest.Mock;

function make(answers: [string, any][]) {
  const query = jest.fn(async (sql: string, _p: any[] = []): Promise<any> => [answers.find(([k]) => sql.includes(k))?.[1] ?? [], []]);
  const conn = { query, beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn() };
  const users = { banUser: jest.fn(), activeUser: jest.fn() };
  const service = new TeamService({ getPool: () => ({ query, getConnection: async () => conn }) } as any, users as any);
  const call = (part: string) => query.mock.calls.find(([sql]) => sql.includes(part));
  return { service, conn, users, call };
}
const CREATED: [string, any][] = [['INSERT INTO users', { insertId: 8 }]];
const MEMBER = { id: 8, name: 'Awa', email: 'awa@t.io', role: 'team_member', is_active: 1, member_id: 8, activated_at: null };

beforeEach(() => mail.mockClear());

describe('Règles des accès', () => {
  it('domaine ou niveau inconnu refusé, « none » = aucun accès, finances en Voir seulement', () => {
    expect(parseAccess({ orders: 'manage', shop: 'none', finances: 'view' })).toEqual({ orders: 'manage', finances: 'view' });
    for (const bad of [{ inconnu: 'view' }, { orders: 'tout' }, { finances: 'manage' }, null, []]) expect(() => parseAccess(bad)).toThrow();
  });

  it('profils valides, aucun ne réunit santé et finances', () => {
    for (const p of PROFILES) {
      expect(parseAccess(p.access)).toEqual(p.access);
      expect(!!p.access.finances && !!(p.access.contraception || p.access.teleconsultation)).toBe(false);
    }
    expect(catalog().domains).toHaveLength(12);
  });
});

describe('Invitation d’un membre', () => {
  it('compte inutilisable avant activation, accès et trace écrits, seule l’empreinte du lien est gardée', async () => {
    const { service, conn, call } = make(CREATED);
    await service.create({ name: 'Awa Dossou', email: 'AWA@t.io', profile: 'logistics', access: { orders: 'manage' } }, 1);
    const user = call('INSERT INTO users')!;
    expect(user[0]).toContain('VALUES (?, ?, ?, 0, ?, 1');
    expect(user[1]).toEqual(['Awa Dossou', 'awa@t.io', expect.stringMatching(/^!invitation-/), 'team_member']);
    expect(call('INSERT INTO team_access (')![1]).toEqual([8, 'orders', 'manage', 1]);
    expect(call('INSERT INTO team_access_changes')![1]).toEqual([8, 1, '{}', '{"orders":"manage"}']);
    expect(conn.commit).toHaveBeenCalled();
    const token = /team-activation\?token=([\w-]+)/.exec(mail.mock.calls[0][0].message)![1];
    expect(call('INSERT INTO team_invitations')![1]).toEqual([8, sha256(token)]);
  });

  it('adresse déjà connue : refus, rien n’est écrit ni envoyé', async () => {
    const { service, conn, call } = make([['SELECT id FROM users WHERE email', [{ id: 3 }]]]);
    await expect(service.create({ name: 'Awa', email: 'a@t.io' }, 1)).rejects.toThrow('déjà utilisée');
    expect(conn.rollback).toHaveBeenCalled();
    expect(call('INSERT')).toBeUndefined();
    expect(mail).not.toHaveBeenCalled();
  });

  it('second super admin : rôle super_admin, sans accès par domaine', async () => {
    const { service, call } = make(CREATED);
    await service.create({ name: 'Koffi', email: 'k@t.io', role: 'super_admin', access: { orders: 'view' } }, 1);
    expect(call('INSERT INTO users')![1][3]).toBe('super_admin');
    expect(call('INSERT INTO team_access')).toBeUndefined();
  });

  it('contraception : une seule personne', async () => {
    const { service, conn } = make([...CREATED, ["a.domain = 'contraception'", [{ name: 'Lydia' }]]]);
    await expect(service.create({ name: 'Awa', email: 'a@t.io', access: { contraception: 'view' } }, 1)).rejects.toThrow('Lydia');
    expect(conn.rollback).toHaveBeenCalled();
  });

  it('activation : mot de passe contrôlé, lien à usage unique, lien inconnu refusé', async () => {
    const token = 'a'.repeat(43);
    const ok = make([
      ['FROM team_invitations i', [{ user_id: 8, name: 'Awa', email: 'awa@t.io' }]],
      ['DELETE FROM team_invitations', { affectedRows: 1 }],
    ]);
    await expect(ok.service.accept({ token, password: 'court' })).rejects.toThrow('mot de passe');
    await expect(ok.service.accept({ token, password: 'Motdepasse1' })).resolves.toMatchObject({ email: 'awa@t.io' });
    expect(ok.call('token_version + 1')).toBeDefined();
    const twice = make([
      ['FROM team_invitations i', [{ user_id: 8 }]],
      ['DELETE FROM team_invitations', { affectedRows: 0 }],
    ]);
    await expect(twice.service.accept({ token, password: 'Motdepasse1' })).rejects.toThrow('invalide');
    expect(twice.call('UPDATE users')).toBeUndefined();
    await expect(make([]).service.accept({ token, password: 'Motdepasse1' })).rejects.toThrow('invalide');
  });

  it('le secret du lien n’apparaît pas dans les journaux', () =>
    expect(maskUrl('/api/team-invitations/secret')).toBe('/api/team-invitations/***'));
});

describe('Gestion d’un membre', () => {
  it('suspendre : blocage commun et lien effacé ; jamais son propre compte ni un compte hors équipe', async () => {
    const { service, users, call } = make([['FROM users u', [MEMBER]]]);
    await service.suspend(8, 1);
    expect(users.banUser).toHaveBeenCalledWith(8);
    expect(call('DELETE FROM team_invitations')).toBeDefined();
    await expect(service.suspend(1, 1)).rejects.toThrow('propre compte');
    const none = make([]);
    await expect(none.service.suspend(50, 1)).rejects.toThrow('introuvable');
    expect(none.users.banUser).not.toHaveBeenCalled();
  });

  it('accès d’un super admin non modifiables ; invitation non renvoyée à un compte actif', async () => {
    const admin = make([['FROM users u', [{ ...MEMBER, role: 'super_admin' }]]]);
    await expect(admin.service.updateAccess(8, { access: {} }, 1)).rejects.toThrow('tous les accès');
    const active = make([['FROM users u', [{ ...MEMBER, activated_at: 'x' }]]]);
    await expect(active.service.resend(8)).rejects.toThrow('déjà activé');
  });

  it('code redemandé pour créer, changer les accès et réactiver ; pas pour suspendre', () => {
    const marked = (m: keyof TeamController) => Reflect.getMetadata(SENSITIVE_KEY, TeamController.prototype[m]) === true;
    expect([marked('create'), marked('updateAccess'), marked('reactivate'), marked('suspend')]).toEqual([true, true, true, false]);
  });
});

describe('Ce que voit un membre', () => {
  it('seulement les domaines accordés et ouverts', async () => {
    const rows = [{ domain: 'orders', level: 'manage' }, { domain: 'finances', level: 'manage' }, { domain: 'shop', level: 'view' }];
    const db = { query: async () => [rows] };
    expect(await usableAccess(db, 2, ['orders', 'finances', 'campaigns'])).toEqual({ orders: 'manage', finances: 'view' });
    expect(await usableAccess(db, 2, [])).toEqual({});
  });

  it('notifications limitées à ses domaines', async () => {
    const query = jest.fn(async (sql: string): Promise<any> => {
      if (sql.includes('FROM team_access')) return [[{ domain: 'pickup_points', level: 'view' }]];
      if (sql.includes('pickup_approved = 0')) return [[{ id: 9, name: 'Point A', created_at: '2026-10-02T10:00:00Z', updated_at: null }]];
      if (sql.includes('FROM products')) return [[{ id: 7, name: 'Tampons', quantity: 0, updated_at: '2026-10-01T10:00:00Z' }]];
      return [[]];
    });
    const service = new AdminNotificationsService({ getPool: () => ({ query }) } as any);
    expect((await service.listForMember(2, ['pickup_points', 'shop'])).items.map((i) => i.type)).toEqual(['pickup_point']);
    query.mockClear();
    expect((await service.listForMember(2, [])).items).toEqual([]);
    expect(query).toHaveBeenCalledTimes(1);
  });
});
