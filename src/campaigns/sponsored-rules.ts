import { BadRequestException } from '@nestjs/common';
import { statusSql } from './campaign-rules';
import { readTarget, targetLabel, targetMismatch } from './campaign-target';
import type { Funding } from './campaign-rules';
import { cityAmong, cleanPosition } from '../common/geo-city';

// Produits et téléconsultations financés par une campagne (26/11/2026).
// Mêmes critères que les kits : campagne en cours (dates, heure du Bénin), public ciblé (sexe, tranche d'âge),
// une seule fois par personne et par campagne. En plus des kits : le nombre financé est un plafond réel
// (commandes ou rendez-vous non annulés). Pour un produit, le point de retrait doit être dans une ville de la campagne.
// Pour la téléconsultation, la ville est au choix du sponsor (funded_tc_city_only) : la personne partage alors sa
// position GPS au moment de réserver, comme pour une demande de kit.

export type FundedKind = 'product' | 'tc';

// Commandes et rendez-vous qui consomment une unité financée
export const ORDER_COUNTS_SQL = `o.order_status NOT IN ('order-cancelled', 'order-failed', 'order-refunded')`;
export const TC_COUNTS_SQL = `a.status <> 'cancelled'`;

export type FundingOffer = {
  campaign_id: number;
  campaign_title: string;
  sponsors: string[];
  remaining: number;
  target_label: string;
  cities: string[];
  city_only: boolean;
};

export type FundingCheck =
  | { eligible: true; offer: FundingOffer }
  | { eligible: false; reason: 'none' | 'profile_incomplete' | 'not_targeted' | 'already_used' | 'position_required' | 'not_in_city'; message: string; offer?: FundingOffer };

export type Position = { lat: unknown; lng: unknown } | null | undefined;

export async function assertFundedProduct(conn: any, funding: Funding) {
  if (!funding.funded_product_id) return;
  const [rows]: any = await conn.query('SELECT id FROM products WHERE id = ? LIMIT 1', [funding.funded_product_id]);
  if (!rows[0]) throw new BadRequestException('Le produit financé est introuvable dans la boutique.');
}

// Campagnes en cours qui financent encore quelque chose (produit donné, ou téléconsultations), les plus anciennes d'abord
export async function openFundings(db: any, kind: FundedKind, productId?: number | null): Promise<(FundingOffer & { target: ReturnType<typeof readTarget> })[]> {
  const where = kind === 'product'
    ? 'c.funded_product_id = ? AND c.funded_product_qty > 0'
    : 'c.funded_tc_qty > 0';
  const used = kind === 'product'
    ? `(SELECT COUNT(*) FROM orders o WHERE o.funded_campaign_id = c.id AND ${ORDER_COUNTS_SQL})`
    : `(SELECT COUNT(*) FROM tc_appointments a WHERE a.funded_campaign_id = c.id AND ${TC_COUNTS_SQL})`;
  const qty = kind === 'product' ? 'c.funded_product_qty' : 'c.funded_tc_qty';
  const [rows]: any = await db.query(
    `SELECT c.id, c.title, c.target_sex, c.target_age_min, c.target_age_max, c.funded_tc_city_only, ${qty} - ${used} AS remaining,
            (SELECT GROUP_CONCAT(COALESCE(s.name, cs.name) ORDER BY cs.id SEPARATOR '||')
               FROM campaign_sponsors cs LEFT JOIN sponsors s ON s.id = cs.sponsor_id WHERE cs.campaign_id = c.id) AS sponsor_names,
            (SELECT GROUP_CONCAT(l.city ORDER BY l.city SEPARATOR '||') FROM campaign_locations l WHERE l.campaign_id = c.id) AS cities_raw
     FROM campaigns c
     WHERE ${where} AND ${statusSql('c')} = 'en_cours'
     ORDER BY c.date_end ASC, c.id ASC`,
    kind === 'product' ? [productId] : [],
  );
  return rows
    .filter((r: any) => Number(r.remaining) > 0)
    .map((r: any) => {
      const target = readTarget(r);
      return {
        campaign_id: Number(r.id),
        campaign_title: String(r.title),
        sponsors: r.sponsor_names ? String(r.sponsor_names).split('||') : [],
        remaining: Number(r.remaining),
        target_label: targetLabel(target),
        cities: r.cities_raw ? String(r.cities_raw).split('||') : [],
        city_only: kind === 'product' || Number(r.funded_tc_city_only) === 1,
        target,
      };
    });
}

async function alreadyUsed(db: any, kind: FundedKind, campaignId: number, userId: number): Promise<boolean> {
  const [rows]: any = kind === 'product'
    ? await db.query(`SELECT o.id FROM orders o WHERE o.funded_campaign_id = ? AND o.customer_id = ? AND ${ORDER_COUNTS_SQL} LIMIT 1`, [campaignId, userId])
    : await db.query(`SELECT a.id FROM tc_appointments a WHERE a.funded_campaign_id = ? AND a.patient_user_id = ? AND ${TC_COUNTS_SQL} LIMIT 1`, [campaignId, userId]);
  return rows.length > 0;
}

const strip = (o: FundingOffer & { target?: unknown }): FundingOffer => {
  const { target, ...rest } = o as any;
  return rest;
};

// La personne peut-elle obtenir ce produit (ou une consultation) à 0 FCFA ? Première campagne qui lui convient.
export async function checkFunding(db: any, kind: FundedKind, userId: number, productId?: number | null, position?: Position): Promise<FundingCheck> {
  const offers = await openFundings(db, kind, productId);
  if (!offers.length) return { eligible: false, reason: 'none', message: '' };
  const [users]: any = await db.query(`SELECT sex, DATE_FORMAT(birth_date, '%Y-%m-%d') AS birth_date FROM users WHERE id = ? LIMIT 1`, [userId]);
  const person = { birth_date: users[0]?.birth_date ?? null, sex: users[0]?.sex ?? null };
  let firstRefusal: FundingCheck | null = null;
  for (const o of offers) {
    const mismatch = targetMismatch(o.target, person);
    if (mismatch) {
      if (!firstRefusal) {
        const message = mismatch.reason === 'profile_incomplete'
          ? `Indiquez votre date de naissance et votre sexe dans votre profil pour savoir si ${kind === 'product' ? 'ce produit' : 'votre consultation'} vous est offert${kind === 'product' ? '' : 'e'}.`
          : mismatch.message.replace('Cette campagne est réservée', 'Cette offre est réservée');
        firstRefusal = { eligible: false, reason: mismatch.reason, message, offer: strip(o) };
      }
      continue;
    }
    if (await alreadyUsed(db, kind, o.campaign_id, userId)) {
      if (!firstRefusal) {
        firstRefusal = {
          eligible: false,
          reason: 'already_used',
          message: kind === 'product'
            ? 'Vous avez déjà reçu ce produit offert pour cette campagne.'
            : 'Vous avez déjà bénéficié d’une consultation offerte pour cette campagne.',
          offer: strip(o),
        };
      }
      continue;
    }
    // Téléconsultation réservée aux villes de la campagne : position GPS (le produit, lui, est contrôlé par son point de retrait)
    if (kind === 'tc' && o.city_only && o.cities.length) {
      const where = o.cities.join(', ');
      const hasPos = position && position.lat !== undefined && position.lat !== null && position.lat !== '' && position.lng !== undefined && position.lng !== null && position.lng !== '';
      if (!hasPos) {
        if (!firstRefusal || (firstRefusal as any).reason === 'none') {
          firstRefusal = {
            eligible: false,
            reason: 'position_required',
            message: `Une consultation est offerte aux habitants de ${where} : partagez votre position pour en bénéficier.`,
            offer: strip(o),
          };
        }
        continue;
      }
      let city: string | null = null;
      try {
        const p = cleanPosition(position.lat, position.lng);
        city = await cityAmong(p.lat, p.lng, o.cities);
      } catch {
        city = null;
      }
      if (!city) {
        if (!firstRefusal || (firstRefusal as any).reason === 'position_required') {
          firstRefusal = {
            eligible: false,
            reason: 'not_in_city',
            message: `Les consultations offertes sont réservées aux habitants de ${where}.`,
            offer: strip(o),
          };
        }
        continue;
      }
    }
    return { eligible: true, offer: strip(o) };
  }
  return firstRefusal ?? { eligible: false, reason: 'none', message: '' };
}

// Libellé « Offert par X et Y »
export function offeredBy(sponsors: string[]): string {
  if (!sponsors.length) return 'Offert par un sponsor';
  if (sponsors.length === 1) return `Offert par ${sponsors[0]}`;
  return `Offert par ${sponsors.slice(0, -1).join(', ')} et ${sponsors[sponsors.length - 1]}`;
}
