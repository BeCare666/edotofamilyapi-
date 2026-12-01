// Visibilité des sponsors sur les campagnes publiques, logo, répartition par sexe et âge (01/12/2026)
import { BadRequestException } from '@nestjs/common';
import { CampaignsService } from '../campaigns/campaigns.service';
import { groupPublicSponsors, publicSponsorsSql, toPublicCampaign } from '../campaigns/public-sponsors';
import { SponsorLogoService, parseVisibility } from './sponsor-logo.service';
import { AGE_BANDS, NOT_PROVIDED, ageBandOf, demographics } from './sponsor-rules';

type Handler = (sql: string, params: any[]) => any;
function fakeDb(handler: Handler) {
  const calls: { sql: string; params: any[] }[] = [];
  const query = jest.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    return [handler(sql, params) ?? [], []];
  });
  return { calls, db: { getPool: () => ({ query }), query } as any };
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const file = (buffer: Buffer, mimetype = 'image/png') => ({ buffer, mimetype, size: buffer.length }) as any;

describe('Sponsors visibles sur les campagnes', () => {
  it('classés par montant décroissant (puis par nom), sans montant', () => {
    const m = groupPublicSponsors([
      { campaign_id: 1, name: 'Petit', logo_url: null, amount: '1000' },
      { campaign_id: 1, name: 'Grand', logo_url: 'https://x/l.png', amount: '90000' },
      { campaign_id: 1, name: 'Aaa', logo_url: null, amount: '1000' },
      { campaign_id: 2, name: 'Seul', logo_url: null, amount: '5' },
    ]);
    expect(m.get(1)).toEqual([
      { name: 'Grand', logo_url: 'https://x/l.png' },
      { name: 'Aaa', logo_url: null },
      { name: 'Petit', logo_url: null },
    ]);
    expect(JSON.stringify([...m.values()])).not.toContain('amount');
  });

  it('seuls les sponsors qui acceptent, reliés à une fiche', () => {
    const sql = publicSponsorsSql(2);
    expect(sql).toContain('s.show_publicly = 1');
    expect(sql).toContain('JOIN sponsors s ON s.id = cs.sponsor_id');
    expect(sql).toContain('IN (?,?)');
  });

  it('campagne publique : budget retiré, sponsors ajoutés (liste vide sinon)', () => {
    const out: any = toPublicCampaign({ id: 3, title: 'T', budget: 50000 }, new Map());
    expect(out.budget).toBeUndefined();
    expect(out.sponsors).toEqual([]);
  });

  it('API publique : aucun montant, e-mail ni budget dans la réponse', async () => {
    const { db, calls } = fakeDb((sql) => {
      if (sql.includes('FROM campaigns c')) return [{ id: 7, title: 'Kits', budget: '120000', cities_raw: 'Cotonou' }];
      if (sql.includes('FROM campaign_sponsors cs JOIN sponsors s')) return [
        { campaign_id: 7, name: 'B', logo_url: null, amount: '20000' },
        { campaign_id: 7, name: 'A', logo_url: 'https://x/a.png', amount: '100000' },
      ];
      return [];
    });
    const c: any = await new CampaignsService(db).getCampaignById(7);
    expect(c.sponsors.map((s: any) => s.name)).toEqual(['A', 'B']);
    const txt = JSON.stringify(c);
    expect(txt).not.toMatch(/amount|budget|email/);
    expect(calls[1].params).toEqual([7]);
  });

  it('aucune campagne : pas de requête des sponsors', async () => {
    const { db, calls } = fakeDb(() => []);
    expect(await new CampaignsService(db).getUpcomingCampaigns()).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});

describe('Choix d’apparaître', () => {
  it('lecture de la case', () => {
    expect(parseVisibility(true)).toBe(true);
    expect(parseVisibility('1')).toBe(true);
    expect(parseVisibility(false)).toBe(false);
    expect(parseVisibility('false')).toBe(false);
    expect(() => parseVisibility('peut-être')).toThrow(BadRequestException);
    expect(() => parseVisibility(undefined)).toThrow(BadRequestException);
  });

  it('enregistrée sur la fiche du sponsor', async () => {
    const { db, calls } = fakeDb((sql) => (sql.startsWith('SELECT id, logo_url') ? [{ id: 4 }] : []));
    const r = await new SponsorLogoService(db).setVisibility(4, false);
    expect(r.show_publicly).toBe(false);
    expect(calls[1]).toEqual({ sql: 'UPDATE sponsors SET show_publicly = ? WHERE id = ?', params: [0, 4] });
  });
});

describe('Logo du sponsor', () => {
  const up = jest.fn(async () => ({ url: 'https://res/new.png', key: 'sponsor-logos/new' }));
  const del = jest.fn(async () => undefined);
  beforeEach(() => {
    SponsorLogoService.uploader = up;
    SponsorLogoService.destroyer = del;
    up.mockClear();
    del.mockClear();
  });

  it('refuse un fichier qui n’est pas une image (SVG, texte déguisé)', async () => {
    const { db } = fakeDb(() => [{ id: 1 }]);
    const svc = new SponsorLogoService(db);
    await expect(svc.setLogo(1, undefined)).rejects.toThrow('Choisissez un logo');
    await expect(svc.setLogo(1, file(Buffer.from('<svg onload=alert(1)>'), 'image/svg+xml'))).rejects.toThrow('Format non accepté');
    await expect(svc.setLogo(1, file(Buffer.from('pas une image du tout'), 'image/png'))).rejects.toThrow('Format non accepté');
    expect(up).not.toHaveBeenCalled();
  });

  it('enregistre le nouveau logo puis supprime l’ancien', async () => {
    const { db, calls } = fakeDb((sql) => (sql.startsWith('SELECT id, logo_url') ? [{ id: 2, logo_key: 'sponsor-logos/old' }] : []));
    const r = await new SponsorLogoService(db).setLogo(2, file(PNG));
    expect(r.logo_url).toBe('https://res/new.png');
    expect(calls.find((c) => c.sql.startsWith('UPDATE sponsors SET logo_url'))!.params).toEqual(['https://res/new.png', 'sponsor-logos/new', 2]);
    expect(del).toHaveBeenCalledWith('sponsor-logos/old');
  });

  it('sponsor inconnu : introuvable', async () => {
    const { db } = fakeDb(() => []);
    await expect(new SponsorLogoService(db).removeLogo(99)).rejects.toThrow('Sponsor introuvable');
  });

  it('retrait du logo', async () => {
    const { db, calls } = fakeDb((sql) => (sql.startsWith('SELECT id, logo_url') ? [{ id: 2, logo_key: 'k' }] : []));
    expect((await new SponsorLogoService(db).removeLogo(2)).logo_url).toBeNull();
    expect(calls[1].sql).toBe('UPDATE sponsors SET logo_url = NULL, logo_key = NULL WHERE id = ?');
    expect(del).toHaveBeenCalledWith('k');
  });
});

describe('Répartition par sexe et par âge', () => {
  it('tranche d’âge au jour de l’inscription', () => {
    expect(ageBandOf('2010-06-15', '2026-06-14')).toBe('15 à 19 ans'); // 15 ans la veille de ses 16
    expect(ageBandOf('2012-06-15', '2026-06-14')).toBe('10 à 14 ans');
    expect(ageBandOf('2006-12-01', '2026-12-01')).toBe('20 à 24 ans');
    expect(ageBandOf('1990-01-01', '2026-12-01')).toBe('30 ans et plus');
    expect(ageBandOf(null, '2026-12-01')).toBe(NOT_PROVIDED);
    expect(ageBandOf('2020-01-01', '2026-12-01')).toBe(NOT_PROVIDED); // moins de 10 ans : hors tranches
  });

  it('comptes par catégorie, ordre fixe, « Non renseigné » seulement s’il compte', () => {
    const d = demographics([
      { sex: 'female', birth_date: '2008-01-01', created_day: '2026-11-01', picked_up: true },
      { sex: 'female', birth_date: '2004-01-01', created_day: '2026-11-01', picked_up: false },
      { sex: 'male', birth_date: '2008-05-05', created_day: '2026-11-01', picked_up: true },
    ]);
    expect(d.by_sex).toEqual([
      { label: 'Féminin', registrations: 2, withdrawn: 1 },
      { label: 'Masculin', registrations: 1, withdrawn: 1 },
    ]);
    expect(d.by_age.map((b) => b.label)).toEqual(AGE_BANDS.map((b) => b.label));
    expect(d.by_age.find((b) => b.label === '15 à 19 ans')).toEqual({ label: '15 à 19 ans', registrations: 2, withdrawn: 2 });
    const withMissing = demographics([{ sex: null, birth_date: null, created_day: '2026-11-01', picked_up: false }]);
    expect(withMissing.by_sex[withMissing.by_sex.length - 1]).toEqual({ label: NOT_PROVIDED, registrations: 1, withdrawn: 0 });
  });
});
