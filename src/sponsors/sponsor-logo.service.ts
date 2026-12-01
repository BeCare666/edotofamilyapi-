import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { v2 as cloudinary, UploadApiResponse } from 'cloudinary';
import { DatabaseService } from '../database/database.services';
import { setting } from '../platform-settings/platform-settings.store';
import { PHOTO_TYPES, isRealImage } from '../users/profile-photo.controller';

// Logo et visibilité d'un sponsor sur les campagnes publiques (01/12/2026).
// Logo : JPEG, PNG ou WebP (SVG refusé : il peut contenir du script), contenu réel vérifié,
// image ENTIÈRE (pas de recadrage, contrairement à la photo de profil centrée sur un visage),
// réduite à 600 × 600 au plus, PNG pour garder la transparence.
// Envoyé par le sponsor (Mon organisation) ou par l'admin (y compris un sponsor sans compte).

export type LogoUploader = (buf: Buffer, sponsorId: number) => Promise<{ url: string; key: string }>;
export type LogoDestroyer = (key: string) => Promise<void>;

function configure() {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
}

const cloudinaryLogoUploader: LogoUploader = (buf, sponsorId) =>
  new Promise((resolve, reject) => {
    configure();
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: 'sponsor-logos',
        resource_type: 'image',
        public_id: `sponsor_${sponsorId}_${Date.now()}`,
        transformation: [{ width: 600, height: 600, crop: 'limit' }],
        format: 'png',
      },
      (err, res?: UploadApiResponse) => (err || !res ? reject(err) : resolve({ url: res.secure_url, key: res.public_id })),
    );
    stream.end(buf);
  });

const cloudinaryLogoDestroyer: LogoDestroyer = async (key) => {
  configure();
  await cloudinary.uploader.destroy(key, { resource_type: 'image' });
};

// Lecture d'une case à cocher envoyée en JSON ou en formulaire
export function parseVisibility(v: unknown): boolean {
  if (v === true || v === 1 || v === '1' || v === 'true') return true;
  if (v === false || v === 0 || v === '0' || v === 'false') return false;
  throw new BadRequestException('Choix d’affichage non valide.');
}

@Injectable()
export class SponsorLogoService {
  // Remplaçables dans les tests
  static uploader: LogoUploader = cloudinaryLogoUploader;
  static destroyer: LogoDestroyer = cloudinaryLogoDestroyer;

  constructor(private readonly db: DatabaseService) { }

  private async current(sponsorId: number) {
    const [[s]]: any = await this.db.getPool().query(
      `SELECT id, logo_url, logo_key, show_publicly FROM sponsors WHERE id = ? LIMIT 1`,
      [sponsorId],
    );
    if (!s) throw new NotFoundException('Sponsor introuvable.');
    return s;
  }

  // L'ancien logo est supprimé de Cloudinary sans bloquer si la suppression échoue
  private async forget(key: string | null) {
    if (!key) return;
    try { await SponsorLogoService.destroyer(key); } catch { /* fichier orphelin sans conséquence */ }
  }

  async setLogo(sponsorId: number, file: Express.Multer.File | undefined) {
    if (!file) throw new BadRequestException('Choisissez un logo.');
    const maxMb = setting('files.photo_max_mb');
    if (file.size > maxMb * 1024 * 1024) throw new BadRequestException(`Logo trop lourd : ${maxMb} Mo au maximum.`);
    if (!PHOTO_TYPES.includes(file.mimetype) || !isRealImage(file.buffer)) {
      throw new BadRequestException('Format non accepté : choisissez un logo JPEG, PNG ou WebP.');
    }
    const before = await this.current(sponsorId);
    let up: { url: string; key: string };
    try {
      up = await SponsorLogoService.uploader(file.buffer, sponsorId);
    } catch {
      throw new BadRequestException("Le logo n'a pas pu être enregistré. Réessayez dans un instant.");
    }
    await this.db.getPool().query(`UPDATE sponsors SET logo_url = ?, logo_key = ? WHERE id = ?`, [up.url, up.key, sponsorId]);
    await this.forget(before.logo_key);
    return { logo_url: up.url, message: 'Logo enregistré.' };
  }

  async removeLogo(sponsorId: number) {
    const before = await this.current(sponsorId);
    await this.db.getPool().query(`UPDATE sponsors SET logo_url = NULL, logo_key = NULL WHERE id = ?`, [sponsorId]);
    await this.forget(before.logo_key);
    return { logo_url: null, message: 'Logo retiré.' };
  }

  async setVisibility(sponsorId: number, value: unknown) {
    const show = parseVisibility(value);
    await this.current(sponsorId);
    await this.db.getPool().query(`UPDATE sponsors SET show_publicly = ? WHERE id = ?`, [show ? 1 : 0, sponsorId]);
    return {
      show_publicly: show,
      message: show ? 'Nom et logo affichés sur les campagnes.' : 'Nom et logo masqués sur les campagnes.',
    };
  }
}
