import { BadRequestException } from '@nestjs/common';
import { SITE_HERO_EMPTY, SiteHeroService, parseSlot } from './site-hero';

// Image du hero de l'accueil (02/12/2026)
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0]);
const file = (over: Partial<Express.Multer.File> = {}) =>
  ({ buffer: PNG, size: PNG.length, mimetype: 'image/png', originalname: 'hero.png', ...over }) as Express.Multer.File;

function fakeDb(row: any = { k: 'site-hero/ancienne', desktop_url: 'https://res.cloudinary.com/x/new.png', mobile_url: null, updated_at: 'x' }) {
  const calls: { sql: string; params: any[] }[] = [];
  const query = jest.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    return sql.startsWith('SELECT') ? [[row]] : [{ affectedRows: 1 }];
  });
  return { calls, db: { getPool: () => ({ query }) } as any };
}

describe('Image du hero : règles', () => {
  it('emplacement : desktop ou mobile seulement', () => {
    expect(parseSlot('desktop')).toBe('desktop');
    expect(parseSlot('mobile')).toBe('mobile');
    expect(() => parseSlot('desktop_url = NULL; --')).toThrow(BadRequestException);
    expect(() => parseSlot(undefined)).toThrow(BadRequestException);
  });

  it('table absente : images d’origine', async () => {
    const svc = new SiteHeroService({ getPool: () => ({ query: async () => { throw new Error("Table 'site_hero' doesn't exist"); } }) } as any);
    expect(await svc.get()).toEqual(SITE_HERO_EMPTY);
  });
});

describe('Image du hero : envoi et retrait', () => {
  const uploader = SiteHeroService.uploader;
  const destroyer = SiteHeroService.destroyer;
  afterEach(() => { SiteHeroService.uploader = uploader; SiteHeroService.destroyer = destroyer; });

  it('fichier absent, faux PNG ou PDF : refusé sans envoi', async () => {
    SiteHeroService.uploader = jest.fn();
    const svc = new SiteHeroService(fakeDb().db);
    await expect(svc.setImage('desktop', undefined, 1)).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.setImage('desktop', file({ buffer: Buffer.from('<svg onload=alert(1)>...') }), 1)).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.setImage('desktop', file({ mimetype: 'application/pdf' }), 1)).rejects.toBeInstanceOf(BadRequestException);
    expect(SiteHeroService.uploader).not.toHaveBeenCalled();
  });

  it('envoi : image enregistrée dans la bonne colonne, ancienne supprimée', async () => {
    SiteHeroService.uploader = jest.fn(async () => ({ url: 'https://res.cloudinary.com/x/new.png', key: 'site-hero/hero_desktop_1' }));
    SiteHeroService.destroyer = jest.fn(async () => undefined);
    const f = fakeDb();
    const res = await new SiteHeroService(f.db).setImage('desktop', file(), 7);
    const write = f.calls.find((c) => c.sql.startsWith('INSERT'))!;
    expect(write.sql).toContain('desktop_url = VALUES(desktop_url)');
    expect(write.sql).not.toContain('mobile_url');
    expect(write.params).toEqual(['https://res.cloudinary.com/x/new.png', 'site-hero/hero_desktop_1', 7]);
    expect(SiteHeroService.destroyer).toHaveBeenCalledWith('site-hero/ancienne');
    expect(res.desktop_url).toBe('https://res.cloudinary.com/x/new.png');
  });

  it('table absente (migration 034 non lancée) : message clair, pas d’erreur 500, rien envoyé', async () => {
    SiteHeroService.uploader = jest.fn();
    const err = Object.assign(new Error("Table 'test.site_hero' doesn't exist"), { code: 'ER_NO_SUCH_TABLE' });
    const svc = new SiteHeroService({ getPool: () => ({ query: async () => { throw err; } }) } as any);
    await expect(svc.setImage('desktop', file(), 1)).rejects.toThrow(/migration 034/);
    await expect(svc.removeImage('mobile', 1)).rejects.toThrow(/migration 034/);
    expect(SiteHeroService.uploader).not.toHaveBeenCalled();
  });

  it('retrait : colonne vidée (image d’origine), ancienne supprimée', async () => {
    SiteHeroService.destroyer = jest.fn(async () => undefined);
    const f = fakeDb();
    await new SiteHeroService(f.db).removeImage('mobile', 7);
    const write = f.calls.find((c) => c.sql.startsWith('INSERT'))!;
    expect(write.sql).toContain('mobile_url = VALUES(mobile_url)');
    expect(write.params).toEqual([null, null, 7]);
    expect(SiteHeroService.destroyer).toHaveBeenCalledWith('site-hero/ancienne');
  });
});
