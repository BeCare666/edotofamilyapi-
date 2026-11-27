-- Produits et téléconsultations financés par une campagne (26/11/2026). Rejouable.
-- Une campagne peut, en plus de ses kits, financer un produit existant du catalogue (funded_product_id,
-- funded_product_qty unités) et un nombre de téléconsultations (funded_tc_qty). 0 = rien de financé : rien ne change.
-- Une personne qui remplit les critères de la campagne (dates, sexe, âge ; villes pour le produit) obtient
-- le produit ou la consultation à 0 FCFA.
-- Ville : toujours pour le produit (point de retrait) ; pour la téléconsultation, au choix du sponsor (funded_tc_city_only). La commande ou le rendez-vous garde le lien vers la campagne.
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS funded_product_id INT NULL;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS funded_product_qty INT NOT NULL DEFAULT 0;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS funded_tc_qty INT NOT NULL DEFAULT 0;
-- 1 = téléconsultations offertes seulement aux personnes situées (position GPS) dans une ville de la campagne
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS funded_tc_city_only TINYINT(1) NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS funded_campaign_id INT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_funded_campaign ON orders (funded_campaign_id);
ALTER TABLE tc_appointments ADD COLUMN IF NOT EXISTS funded_campaign_id INT NULL;
CREATE INDEX IF NOT EXISTS idx_tc_appointments_funded_campaign ON tc_appointments (funded_campaign_id);
