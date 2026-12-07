import 'reflect-metadata';
import { UsersService } from './users.service';
import { CommissionsController } from '../commissions/commissions.controller';
import { ContraceptionService } from '../contraception/contraception.service';
import { SENSITIVE_KEY } from '../auth/step-up';

// Étape 1 de la gestion des accès de l'admin (07/12/2026, rapports/PROPOSITION_ROLES_ADMIN.md)

describe('Dernier super admin', () => {
  const make = (role: string, others: number) => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('COUNT(*) AS n FROM users')) return [[{ n: others }], []];
      if (sql.startsWith('SELECT')) return [[{ id: 5, role, is_active: 1 }], []];
      return [{ affectedRows: 1 }, []];
    });
    return { service: new UsersService({ getPool: () => ({ query }), query } as any), query };
  };
  const wrote = (query: jest.Mock) => query.mock.calls.some(([sql]) => /^(UPDATE|DELETE)/.test(sql));

  it('seul : ni bloqué ni supprimé, rien n’est écrit', async () => {
    const { service, query } = make('super_admin', 0);
    await expect(service.banUser(5)).rejects.toThrow('dernier super admin');
    await expect(service.remove(5)).rejects.toThrow('dernier super admin');
    expect(wrote(query)).toBe(false);
  });

  it('un autre super admin peut se connecter : blocage et suppression possibles', async () => {
    const a = make('super_admin', 1);
    await a.service.banUser(5);
    expect(a.query.mock.calls.some(([sql]) => sql.startsWith('UPDATE users SET is_active'))).toBe(true);
    const b = make('super_admin', 1);
    await b.service.remove(5);
    expect(b.query.mock.calls.some(([sql]) => sql.startsWith('DELETE FROM users'))).toBe(true);
  });

  it('les autres rôles ne sont pas concernés, et débloquer reste toujours possible', async () => {
    const a = make('super_pickuppoint', 0);
    await a.service.banUser(5);
    expect(wrote(a.query)).toBe(true);
    const b = make('super_admin', 0);
    await b.service.activeUser(5);
    expect(wrote(b.query)).toBe(true);
  });
});

it('noter un versement redemande le code de double authentification', () => {
  expect(Reflect.getMetadata(SENSITIVE_KEY, CommissionsController.prototype.addPayout)).toBe(true);
});

it('liste des demandes de contraception : aucune note de santé', async () => {
  const notes = { youth_note: 'secret-1', admin_note: 'secret-2', refuse_reason: 'secret-3', conclusion_note: 'secret-4', outcome_note: 'secret-5' };
  const query = jest.fn(async (sql: string) =>
    sql.includes('FROM contraception_requests r\n')
      ? [[{ id: 1, status: 'pending', method_id: 2, method_name: 'Pilule', user_name: 'A', user_email: 'a@t.io', ...notes }], []]
      : [[], []],
  );
  const service = new ContraceptionService({ getPool: () => ({ query }) } as any, {} as any);
  const res = await service.adminRequests({});
  expect(res.data).toHaveLength(1);
  expect(res.data[0]).toMatchObject({ id: 1, status: 'pending', user: { name: 'A' } });
  expect(JSON.stringify(res)).not.toContain('secret-');
});
