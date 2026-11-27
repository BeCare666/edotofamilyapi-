import { statusSql, toIsoDate } from './campaign-rules';
import { readTarget, targetLabel } from './campaign-target';

// Colonnes calculées communes (statut, villes, budget, inscrits, kits retirés)
export function campaignExtraColumns(alias = 'c') {
  return `${statusSql(alias)} AS status,
    (SELECT GROUP_CONCAT(l.city ORDER BY l.city SEPARATOR '||') FROM campaign_locations l WHERE l.campaign_id = ${alias}.id) AS cities_raw,
    (SELECT COALESCE(SUM(cs.amount), 0) FROM campaign_sponsors cs WHERE cs.campaign_id = ${alias}.id) AS budget,
    (SELECT COUNT(*) FROM campaign_registrations r WHERE r.campaign_id = ${alias}.id) AS registrations_count,
    (SELECT COUNT(*) FROM campaign_registrations r WHERE r.campaign_id = ${alias}.id AND r.picked_up = 1) AS picked_up_count,
    ${alias}.funded_product_id, ${alias}.funded_product_qty, ${alias}.funded_tc_qty, ${alias}.funded_tc_city_only,
    (SELECT p.name FROM products p WHERE p.id = ${alias}.funded_product_id) AS funded_product_name,
    (SELECT COUNT(*) FROM orders o WHERE o.funded_campaign_id = ${alias}.id AND o.order_status NOT IN ('order-cancelled', 'order-failed', 'order-refunded')) AS funded_product_used,
    (SELECT COUNT(*) FROM tc_appointments a WHERE a.funded_campaign_id = ${alias}.id AND a.status <> 'cancelled') AS funded_tc_used`;
}

// Mise en forme : villes en tableau ; `location` = villes jointes (compatibilité de l'affichage existant)
export function decorateCampaign(row: any) {
  const { cities_raw, ...rest } = row;
  const cities: string[] = cities_raw ? String(cities_raw).split('||') : row.location ? [row.location] : [];
  return {
    ...rest,
    cities,
    location: cities.length ? cities.join(', ') : row.location ?? null,
    budget: Number(row.budget) || 0,
    registrations_count: Number(row.registrations_count) || 0,
    picked_up_count: Number(row.picked_up_count) || 0,
    // Produit et téléconsultations financés (26/11/2026) : quantités et nombres déjà attribués
    funded_product_id: row.funded_product_id === null || row.funded_product_id === undefined ? null : Number(row.funded_product_id),
    funded_product_qty: Number(row.funded_product_qty) || 0,
    funded_tc_qty: Number(row.funded_tc_qty) || 0,
    funded_tc_city_only: Number(row.funded_tc_city_only) === 1,
    funded_product_used: Number(row.funded_product_used) || 0,
    funded_tc_used: Number(row.funded_tc_used) || 0,
    // Public ciblé (16/10/2026), avec son libellé lisible
    ...readTarget(row),
    target_label: targetLabel(readTarget(row)),
  };
}

export function isoDates(row: any) {
  return { ...row, date_start: toIsoDate(row.date_start), date_end: toIsoDate(row.date_end) };
}
