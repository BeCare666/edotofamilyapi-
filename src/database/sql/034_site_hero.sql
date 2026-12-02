-- Image du hero de la page d'accueil réglée par le super admin (02/12/2026) : admin → Paramètres → Simples.
-- Une image pour ordinateur, une pour téléphone ; vide = image d'origine du site. Une seule ligne (id = 1). Rejouable.
CREATE TABLE IF NOT EXISTS site_hero (
  id TINYINT NOT NULL PRIMARY KEY,
  desktop_url VARCHAR(500) NULL,
  desktop_key VARCHAR(255) NULL,
  mobile_url VARCHAR(500) NULL,
  mobile_key VARCHAR(255) NULL,
  updated_at DATETIME NULL,
  updated_by INT NULL
);

INSERT IGNORE INTO site_hero (id) VALUES (1);
