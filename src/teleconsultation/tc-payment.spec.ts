import { ConflictException, HttpException } from '@nestjs/common';
import { TeleconsultationService } from './teleconsultation.service';
import { loadSettings } from '../platform-settings/platform-settings.store';
import { emailVerificationLink, readEmailVerification } from '../auth/session';

/**
 * Téléconsultation payante (23/11/2026) : prix réglé par le super admin (tc.price_fcfa, 0 par défaut),
 * paiement FeexPay vérifié par le serveur avant la réservation.
 */
const svcWith = (used: { appt?: boolean; order?: boolean } = {}) => {
  const pool = {
    query: jest.fn(async (sql: string) => {
      if (/FROM tc_appointments WHERE payment_reference/.test(sql)) return [[used.appt ? { id: 1 } : undefined]];
      if (/FROM payment_intents WHERE feexpay_reference/.test(sql)) return [[used.order ? { id: 2 } : undefined]];
      return [[]];
    }),
  };
  return new TeleconsultationService({ getPool: () => pool } as any) as any;
};

const feex = (body: any, status = 200) =>
  jest.spyOn(global, 'fetch' as any).mockResolvedValue({ ok: status < 400, status, json: async () => body } as any);

describe('Téléconsultation payante : prix', () => {
  afterEach(() => loadSettings([]));

  it('0 FCFA par défaut (gratuite)', () => {
    expect(svcWith().consultationPrice()).toBe(0);
  });
  it('prix réglé par le super admin', () => {
    loadSettings([{ setting_key: 'tc.price_fcfa', value: '2000' }]);
    expect(svcWith().consultationPrice()).toBe(2000);
  });
  it('valeur hors bornes ignorée : reste gratuite', () => {
    loadSettings([{ setting_key: 'tc.price_fcfa', value: '-5' }]);
    expect(svcWith().consultationPrice()).toBe(0);
  });
});

describe('Téléconsultation payante : vérification FeexPay', () => {
  const OLD = process.env.FEEXPAY_API_KEY;
  beforeAll(() => { process.env.FEEXPAY_API_KEY = 'test-key'; });
  afterAll(() => { process.env.FEEXPAY_API_KEY = OLD; });
  afterEach(() => jest.restoreAllMocks());

  it('sans référence : 402, paiement demandé', async () => {
    await expect(svcWith().verifyConsultationPayment('', 2000)).rejects.toMatchObject({ status: 402 });
  });
  it('paiement confirmé et montant suffisant : accepté', async () => {
    feex({ reference: 'REF-12345678', amount: 2000, status: 'SUCCESSFUL' });
    await expect(svcWith().verifyConsultationPayment('REF-12345678', 2000)).resolves.toBe('REF-12345678');
  });
  it('montant insuffisant : 402', async () => {
    feex({ reference: 'REF-12345678', amount: 1000, status: 'SUCCESSFUL' });
    await expect(svcWith().verifyConsultationPayment('REF-12345678', 2000)).rejects.toBeInstanceOf(HttpException);
  });
  it('paiement échoué : 402', async () => {
    feex({ reference: 'REF-12345678', amount: 2000, status: 'FAILED' });
    await expect(svcWith().verifyConsultationPayment('REF-12345678', 2000)).rejects.toMatchObject({ status: 402 });
  });
  it('transaction déjà utilisée (rendez-vous ou commande) : 409', async () => {
    feex({ reference: 'REF-12345678', amount: 2000, status: 'SUCCESSFUL' });
    await expect(svcWith({ appt: true }).verifyConsultationPayment('REF-12345678', 2000)).rejects.toBeInstanceOf(ConflictException);
    await expect(svcWith({ order: true }).verifyConsultationPayment('REF-12345678', 2000)).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('Lien de confirmation d’e-mail (23/11/2026)', () => {
  const OLD = process.env.FRONTEND_CALLBACK_URL;
  const OLD_KEY = process.env.JWT_SECRET_KEY;
  beforeAll(() => { process.env.JWT_SECRET_KEY = OLD_KEY || 'test-secret'; });
  afterAll(() => { process.env.FRONTEND_CALLBACK_URL = OLD; process.env.JWT_SECRET_KEY = OLD_KEY; });

  it('ouvre une page du site, jamais l’API', () => {
    process.env.FRONTEND_CALLBACK_URL = 'https://edotofamily.vercel.app/';
    const link = emailVerificationLink('a@b.co');
    expect(link.startsWith('https://edotofamily.vercel.app/confirmation-email?token=')).toBe(true);
    expect(link).not.toContain('onrender.com');
    const token = decodeURIComponent(link.split('token=')[1]);
    expect(readEmailVerification(token)).toBe('a@b.co');
  });
});
