// Sponsors visibles sur les campagnes publiques (01/12/2026).
// Décisions : nom et logo sur la carte et le détail d'une campagne ; chaque sponsor choisit d'apparaître
// (sponsors.show_publicly) ; plusieurs sponsors classés par montant, du plus élevé au plus bas ;
// le montant n'est JAMAIS renvoyé au public (ni le budget total, qui le révélerait pour un sponsor seul).

export type PublicSponsor = { name: string; logo_url: string | null };

// Sponsors acceptant d'apparaître, pour une liste de campagnes. Les anciens liens sans fiche sponsor
// (sponsor_id NULL) ne sont pas affichés : aucun choix n'a pu être exprimé.
export function publicSponsorsSql(count: number): string {
  return `SELECT cs.campaign_id, s.name, s.logo_url, cs.amount
          FROM campaign_sponsors cs JOIN sponsors s ON s.id = cs.sponsor_id
          WHERE cs.campaign_id IN (${Array.from({ length: count }, () => '?').join(',')}) AND s.show_publicly = 1`;
}

// Regroupement par campagne, tri par montant décroissant puis par nom ; montant retiré
export function groupPublicSponsors(rows: any[]): Map<number, PublicSponsor[]> {
  const byCampaign = new Map<number, { name: string; logo_url: string | null; amount: number }[]>();
  for (const r of rows) {
    const id = Number(r.campaign_id);
    const list = byCampaign.get(id) ?? [];
    list.push({ name: String(r.name), logo_url: r.logo_url ? String(r.logo_url) : null, amount: Number(r.amount) || 0 });
    byCampaign.set(id, list);
  }
  const out = new Map<number, PublicSponsor[]>();
  for (const [id, list] of byCampaign) {
    list.sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name, 'fr'));
    out.set(id, list.map(({ name, logo_url }) => ({ name, logo_url })));
  }
  return out;
}

// Campagne telle que vue par le public : sans budget, avec ses sponsors visibles
export function toPublicCampaign<T extends { id: any; budget?: any }>(row: T, sponsors: Map<number, PublicSponsor[]>) {
  const { budget: _budget, ...rest } = row;
  return { ...rest, sponsors: sponsors.get(Number(row.id)) ?? [] };
}
