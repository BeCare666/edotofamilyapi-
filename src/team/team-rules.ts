import { BadRequestException } from '@nestjs/common';
import { ACCESS_DOMAINS, AccessDomain, AccessLevel, maxLevel, OPEN_DOMAINS } from '../auth/access';

// Équipe E.doto family : libellés, profils de départ et contrôle des accès (rapports/PROPOSITION_ROLES_ADMIN.md)
export type AccessMap = Partial<Record<AccessDomain, AccessLevel>>;

export const DOMAIN_LABEL: Record<AccessDomain, string> = {
  campaigns: 'Campagnes',
  kit_requests: 'Demandes de kit',
  sponsors: 'Sponsors',
  teleconsultation: 'Téléconsultation (santé)',
  contraception: 'Contraception (santé)',
  shop: 'Boutique et produits',
  orders: 'Commandes et livraisons',
  pickup_points: 'Points de retrait',
  finances: 'Finances',
  customers: 'Clients',
  reviews: 'Avis et questions',
  appearance: 'Apparence du site',
};

// Ils préremplissent les cases ; le super admin ajuste ensuite. Finances : « Voir » seulement (décision du 07/12/2026).
export const PROFILES: { key: string; label: string; access: AccessMap }[] = [
  { key: 'logistics', label: 'Logistique', access: { orders: 'manage', kit_requests: 'manage', pickup_points: 'manage', shop: 'view' } },
  { key: 'campaigns', label: 'Campagnes et sponsors', access: { campaigns: 'manage', sponsors: 'manage', kit_requests: 'manage', pickup_points: 'view' } },
  { key: 'health', label: 'Santé', access: { teleconsultation: 'manage', contraception: 'manage' } },
  { key: 'finances', label: 'Finances', access: { finances: 'view', orders: 'view', pickup_points: 'view' } },
  { key: 'content', label: 'Boutique et contenu', access: { shop: 'manage', reviews: 'manage', appearance: 'manage' } },
];

export const catalog = () => ({
  domains: ACCESS_DOMAINS.map((key) => ({ key, label: DOMAIN_LABEL[key], max: maxLevel(key), open: OPEN_DOMAINS.includes(key) })),
  profiles: PROFILES,
});

export function parseProfile(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (!PROFILES.some((p) => p.key === raw)) throw new BadRequestException('Profil inconnu.');
  return String(raw);
}

/** { domaine: 'view' | 'manage' | 'none' } → accès contrôlés ; « none » ou absent = aucun accès */
export function parseAccess(raw: unknown): AccessMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('Accès invalides.');
  const out: AccessMap = {};
  for (const [key, level] of Object.entries(raw)) {
    const domain = ACCESS_DOMAINS.find((d) => d === key);
    if (!domain) throw new BadRequestException('Domaine inconnu.');
    if (level === 'none') continue;
    if (level !== 'view' && level !== 'manage') throw new BadRequestException('Niveau d’accès inconnu.');
    if (level === 'manage' && maxLevel(domain) === 'view') {
      throw new BadRequestException(`${DOMAIN_LABEL[domain]} : « Voir » seulement, le super admin garde les actions.`);
    }
    out[domain] = level;
  }
  return out;
}
