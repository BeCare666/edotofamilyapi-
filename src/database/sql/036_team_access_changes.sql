-- Trace des changements d'accès de l'équipe (08/12/2026, rapports/PROPOSITION_ROLES_ADMIN.md, étape 3). Rejouable.
-- Une ligne par création ou modification : qui a changé les accès de qui, avant et après (JSON { domaine: niveau }).
CREATE TABLE IF NOT EXISTS team_access_changes (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id INT NOT NULL,
  changed_by INT NOT NULL,
  before_access VARCHAR(1000) NOT NULL,
  after_access VARCHAR(1000) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_team_access_changes_user (user_id, created_at)
);
