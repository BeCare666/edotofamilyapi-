import {
  BadRequestException, Controller, Delete, Get, Injectable, Param, Post, Req, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { v2 as cloudinary, UploadApiResponse } from 'cloudinary';
import { DatabaseService } from '../database/database.services';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles, SUPER_ADMIN } from '../auth/roles.decorator';
import { Public } from '../auth/public.decorator';
import { FILE_CEILING_BYTES, setting } from '../platform-settings/platform-settings.store';
import { PHOTO_TYPES, isRealImage } from '../users/profile-photo.controller';

/**
 * Image du hero de la page d'accueil (02/12/2026, migration 034) : réglée par le super admin
 * (admin → Paramètres → Simples), lue par le site (components/home/vitrine/HeroVitrine.tsx).
 * Deux images : « desktop » (ordinateur, à partir de 1024 px) et « mobile » (téléphone et tablette).
 * Image vide = image d'origine du site. Même contrôle que le logo sponsor : JPEG, PNG ou WebP,
 * contenu réel vérifié, taille réglée par files.attachment_max_mb ; image entière, réduite à 2400 px au plus.
 */
export const HERO_SLOTS = ['desktop', 'mobile'] as const;
export type HeroSlot = (typeof HERO_SLOTS)[number];

export function parseSlot(raw: unknown): HeroSlot {
  if (typeof raw === 'string' && (HERO_SLOTS as readonly string[]).includes(raw)) return raw as HeroSlot;
  throw new BadRequestException('Emplacement inconnu : desktop ou mobile.');
}

export type HeroUploader = (buf: Buffer, slot: HeroSlot) => Promise<{ url: string; key: string }>;
export type HeroDestroyer = (key: string) => Promise<void>;

function configure() {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
}

const cloudinaryHeroUploader: HeroUploader = (buf, slot) =>
  new Promise((resolve, reject) => {
    configure();
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: 'site-hero',
        resource_type: 'image',
        public_id: `hero_${slot}_${Date.now()}`,
        transformation: [{ width: 2400, height: 2400, crop: 'limit' }],
      },
      (err, res?: UploadApiResponse) => (err || !res ? reject(err) : resolve({ url: res.secure_url, key: res.public_id })),
    );
    stream.end(buf);
  });

const cloudinaryHeroDestroyer: HeroDestroyer = async (key) => {
  configure();
  await cloudinary.uploader.destroy(key, { resource_type: 'image' });
};

export const SITE_HERO_EMPTY = { desktop_url: null as string | null, mobile_url: null as string | null, updated_at: null as string | null };

@Injectable()
export class SiteHeroService {
  // Remplaçables dans les tests
  static uploader: HeroUploader = cloudinaryHeroUploader;
  static destroyer: HeroDestroyer = cloudinaryHeroDestroyer;

  constructor(private readonly db: DatabaseService) {}

  // Public. Table absente ou vide : images d'origine (null)
  async get() {
    try {
      const [rows]: any = await this.db.getPool().query(`SELECT desktop_url, mobile_url, updated_at FROM site_hero WHERE id = 1 LIMIT 1`);
      const r = rows?.[0];
      if (!r) return { ...SITE_HERO_EMPTY };
      return { desktop_url: r.desktop_url ?? null, mobile_url: r.mobile_url ?? null, updated_at: r.updated_at ?? null };
    } catch {
      return { ...SITE_HERO_EMPTY };
    }
  }

  // Les migrations ne tournent pas au démarrage (npm run db:setup) : table absente = message clair plutôt qu'une erreur 500
  private async currentKey(slot: HeroSlot): Promise<string | null> {
    try {
      const [rows]: any = await this.db.getPool().query(`SELECT ${slot}_key AS k FROM site_hero WHERE id = 1 LIMIT 1`);
      return rows?.[0]?.k ?? null;
    } catch (e: any) {
      if (e?.code === 'ER_NO_SUCH_TABLE' || /doesn't exist/i.test(e?.message || '')) {
        throw new BadRequestException("Base de données à mettre à jour : lancez la migration 034 (npm run db:setup) dans l'API.");
      }
      throw e;
    }
  }

  // L'ancienne image est supprimée de Cloudinary sans bloquer si la suppression échoue
  private async forget(key: string | null) {
    if (!key) return;
    try { await SiteHeroService.destroyer(key); } catch { /* fichier orphelin sans conséquence */ }
  }

  private async save(slot: HeroSlot, url: string | null, key: string | null, adminId: number) {
    await this.db.getPool().query(
      `INSERT INTO site_hero (id, ${slot}_url, ${slot}_key, updated_at, updated_by) VALUES (1, ?, ?, NOW(), ?)
       ON DUPLICATE KEY UPDATE ${slot}_url = VALUES(${slot}_url), ${slot}_key = VALUES(${slot}_key), updated_at = NOW(), updated_by = VALUES(updated_by)`,
      [url, key, adminId || null],
    );
  }

  async setImage(rawSlot: unknown, file: Express.Multer.File | undefined, adminId: number) {
    const slot = parseSlot(rawSlot);
    if (!file) throw new BadRequestException('Choisissez une image.');
    // Fichier envoyé depuis l'admin : même limite que les autres fichiers de l'admin (5 Mo par défaut, réglable)
    const maxMb = setting('files.attachment_max_mb');
    if (file.size > maxMb * 1024 * 1024) throw new BadRequestException(`Image trop lourde : ${maxMb} Mo au maximum.`);
    if (!PHOTO_TYPES.includes(file.mimetype) || !isRealImage(file.buffer)) {
      throw new BadRequestException('Format non accepté : choisissez une image JPEG, PNG ou WebP.');
    }
    const before = await this.currentKey(slot);
    let up: { url: string; key: string };
    try {
      up = await SiteHeroService.uploader(file.buffer, slot);
    } catch {
      throw new BadRequestException("L'image n'a pas pu être enregistrée. Réessayez dans un instant.");
    }
    await this.save(slot, up.url, up.key, adminId);
    await this.forget(before);
    return { success: true, message: slot === 'desktop' ? 'Image ordinateur enregistrée.' : 'Image téléphone enregistrée.', ...(await this.get()) };
  }

  async removeImage(rawSlot: unknown, adminId: number) {
    const slot = parseSlot(rawSlot);
    const before = await this.currentKey(slot);
    await this.save(slot, null, null, adminId);
    await this.forget(before);
    return { success: true, message: 'Image d’origine rétablie.', ...(await this.get()) };
  }
}

const HERO_UPLOAD = FileInterceptor('image', { storage: memoryStorage(), limits: { fileSize: FILE_CEILING_BYTES, files: 1 } });

@Controller()
export class SiteHeroController {
  constructor(private readonly service: SiteHeroService) {}

  @Public()
  @Get('site-hero')
  get() {
    return this.service.get();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(SUPER_ADMIN)
  @Post('admin/site-hero/:slot')
  @UseInterceptors(HERO_UPLOAD)
  upload(@Param('slot') slot: string, @UploadedFile() file: Express.Multer.File, @Req() req: any) {
    return this.service.setImage(slot, file, Number(req.user?.id));
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(SUPER_ADMIN)
  @Delete('admin/site-hero/:slot')
  remove(@Param('slot') slot: string, @Req() req: any) {
    return this.service.removeImage(slot, Number(req.user?.id));
  }
}
