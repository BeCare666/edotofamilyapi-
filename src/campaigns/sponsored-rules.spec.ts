import { BadRequestException } from '@nestjs/common';
import { parseFunding } from './campaign-rules';
import { checkFunding, offeredBy } from './sponsored-rules';

// Produits et téléconsultations financés (26/11/2026, migration 032)

describe('parseFunding : formulaire de campagne', () => {
  it('rien envoyé = rien de financé (comme avant)', () => {
    expect(parseFunding({})).toEqual({ funded_product_id: null, funded_product_qty: 0, funded_tc_qty: 0, funded_tc_city_only: false });
  });
  it('produit + unités + téléconsultations', () => {
    expect(parseFunding({ funded_product_id: '12', funded_product_qty: '300', funded_tc_qty: 50 }))
      .toEqual({ funded_product_id: 12, funded_product_qty: 300, funded_tc_qty: 50, funded_tc_city_only: false });
  });
  it('produit sans unités, unités sans produit, valeurs invalides : refusés', () => {
    expect(() => parseFunding({ funded_product_id: 12 })).toThrow(BadRequestException);
    expect(() => parseFunding({ funded_product_qty: 10 })).toThrow(BadRequestException);
    expect(() => parseFunding({ funded_product_id: -1, funded_product_qty: 1 })).toThrow(BadRequestException);
    expect(() => parseFunding({ funded_tc_qty: 1.5 })).toThrow(BadRequestException);
    expect(() => parseFunding({ funded_tc_qty: -2 })).toThrow(BadRequestException);
  });
});

describe('offeredBy', () => {
  it('libellés', () => {
    expect(offeredBy([])).toBe('Offert par un sponsor');
    expect(offeredBy(['ONG A'])).toBe('Offert par ONG A');
    expect(offeredBy(['A', 'B', 'C'])).toBe('Offert par A, B et C');
  });
});

// Base simulée : campagnes ouvertes, profil de la personne, unités déjà utilisées par elle
function fakeDb(opts: { campaigns: any[]; user: any; usedBy?: number[] }) {
  return {
    query: async (sql: string, params: any[] = []) => {
      if (sql.includes('FROM campaigns c')) return [opts.campaigns];
      if (sql.includes('FROM users')) return [[opts.user]];
      if (sql.includes('funded_campaign_id = ?')) return [(opts.usedBy ?? []).includes(Number(params[0])) ? [{ id: 1 }] : []];
      return [[]];
    },
  };
}
const camp = (id: number, extra: any = {}) => ({
  id, title: `C${id}`, target_sex: 'all', target_age_min: null, target_age_max: null, remaining: 5,
  sponsor_names: 'ONG A', cities_raw: 'Cotonou', ...extra,
});

describe('checkFunding : 0 FCFA si la personne remplit les critères', () => {
  const adult = { sex: 'female', birth_date: '2004-05-01' };

  it('aucune campagne : pas offert', async () => {
    const r = await checkFunding(fakeDb({ campaigns: [], user: adult }), 'product', 1, 9);
    expect(r).toEqual({ eligible: false, reason: 'none', message: '' });
  });

  it('personne ciblée : offert, avec le sponsor', async () => {
    const r: any = await checkFunding(fakeDb({ campaigns: [camp(3)], user: adult }), 'product', 1, 9);
    expect(r.eligible).toBe(true);
    expect(r.offer).toMatchObject({ campaign_id: 3, sponsors: ['ONG A'], cities: ['Cotonou'] });
  });

  it('plus aucune unité : la campagne est ignorée', async () => {
    const r = await checkFunding(fakeDb({ campaigns: [camp(3, { remaining: 0 })], user: adult }), 'tc', 1);
    expect(r.eligible).toBe(false);
  });

  it('hors cible (sexe) : refus expliqué', async () => {
    const r: any = await checkFunding(fakeDb({ campaigns: [camp(3, { target_sex: 'male' })], user: adult }), 'product', 1, 9);
    expect(r).toMatchObject({ eligible: false, reason: 'not_targeted' });
    expect(r.message).toMatch(/offre est réservée/);
  });

  it('profil incomplet : demande de compléter le profil', async () => {
    const r: any = await checkFunding(fakeDb({ campaigns: [camp(3)], user: { sex: null, birth_date: null } }), 'tc', 1);
    expect(r).toMatchObject({ eligible: false, reason: 'profile_incomplete' });
  });

  it('déjà reçu dans une campagne : la campagne suivante est proposée', async () => {
    const r: any = await checkFunding(fakeDb({ campaigns: [camp(3), camp(4, { sponsor_names: 'Entreprise B' })], user: adult, usedBy: [3] }), 'product', 1, 9);
    expect(r.eligible).toBe(true);
    expect(r.offer.campaign_id).toBe(4);
  });

  it('déjà reçu partout : refus « déjà reçu »', async () => {
    const r: any = await checkFunding(fakeDb({ campaigns: [camp(3)], user: adult, usedBy: [3] }), 'tc', 1);
    expect(r).toMatchObject({ eligible: false, reason: 'already_used' });
  });

  it('téléconsultation réservée aux villes, sans position : position demandée', async () => {
    const r: any = await checkFunding(fakeDb({ campaigns: [camp(3, { funded_tc_city_only: 1 })], user: adult }), 'tc', 1);
    expect(r).toMatchObject({ eligible: false, reason: 'position_required' });
    expect(r.message).toMatch(/Cotonou/);
  });

  it('téléconsultation ouverte à tous : aucune position demandée', async () => {
    const r: any = await checkFunding(fakeDb({ campaigns: [camp(3, { funded_tc_city_only: 0 })], user: adult }), 'tc', 1);
    expect(r.eligible).toBe(true);
    expect(r.offer.city_only).toBe(false);
  });
});

describe('parseFunding : ville des téléconsultations', () => {
  it('réservée aux villes seulement si des téléconsultations sont financées', () => {
    expect(parseFunding({ funded_tc_qty: 10, funded_tc_city_only: true }).funded_tc_city_only).toBe(true);
    expect(parseFunding({ funded_tc_qty: 0, funded_tc_city_only: true }).funded_tc_city_only).toBe(false);
    expect(parseFunding({ funded_tc_qty: 10 }).funded_tc_city_only).toBe(false);
  });
});
