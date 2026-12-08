-- Équipe E.doto family et accès par domaine (07/12/2026, rapports/PROPOSITION_ROLES_ADMIN.md, étape 2).
-- Rejouable, ne modifie aucune donnée existante. Compte : users.role = 'team_member', créé sur invitation du super admin.

-- Fiche du membre (profile : profil de départ choisi, pour mémoire ; seuls les accès ci-dessous comptent)
CREATE TABLE IF NOT EXISTS team_members (
  user_id INT NOT NULL PRIMARY KEY,
  profile VARCHAR(30) NULL,
  invited_by INT NULL,
  invited_at DATETIME NULL,
  activated_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Accès : domain = liste de src/auth/access.ts ; level = view (Voir) ou manage (Gérer) ; pas de ligne = aucun accès
CREATE TABLE IF NOT EXISTS team_access (
  user_id INT NOT NULL,
  domain VARCHAR(30) NOT NULL,
  level VARCHAR(10) NOT NULL,
  updated_by INT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, domain),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Lien d'invitation (empreinte SHA-256 du secret envoyé par e-mail), un seul actif par membre
CREATE TABLE IF NOT EXISTS team_invitations (
  user_id INT NOT NULL PRIMARY KEY,
  token_hash CHAR(64) NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_team_invitations_token (token_hash),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Journal d'audit : domaine de l'action (routes ouvertes à l'équipe)
ALTER TABLE admin_audit_log ADD COLUMN IF NOT EXISTS domain VARCHAR(30) NULL;
