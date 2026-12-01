-- Visibilité des sponsors sur les campagnes publiques (01/12/2026). Rejouable.
-- Nom et logo du sponsor affichés sur la carte et le détail d'une campagne, si le sponsor l'accepte.
-- Décision : case cochée par défaut pour les NOUVEAUX sponsors, sponsors déjà enregistrés MASQUÉS :
-- la colonne est créée avec 0 (lignes existantes masquées), puis sa valeur par défaut passe à 1.
-- Rejouer le script ne modifie aucune ligne (ADD COLUMN IF NOT EXISTS sans effet, SET DEFAULT idempotent).
ALTER TABLE sponsors ADD COLUMN IF NOT EXISTS show_publicly TINYINT(1) NOT NULL DEFAULT 0;
ALTER TABLE sponsors ALTER COLUMN show_publicly SET DEFAULT 1;
-- Logo : image entière (sans recadrage), hébergée sur Cloudinary (dossier sponsor-logos)
ALTER TABLE sponsors ADD COLUMN IF NOT EXISTS logo_url VARCHAR(512) NULL;
ALTER TABLE sponsors ADD COLUMN IF NOT EXISTS logo_key VARCHAR(255) NULL;
