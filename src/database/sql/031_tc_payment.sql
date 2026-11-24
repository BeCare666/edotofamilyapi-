-- Téléconsultation payante par consultation (23/11/2026). Rejouable.
-- Prix réglé par le super admin (paramètre tc.price_fcfa, 0 FCFA par défaut : gratuit, rien ne change).
-- price : prix payé pour ce rendez-vous (0 = gratuit) ; payment_reference : transaction FeexPay vérifiée par le
-- serveur, une transaction ne paie qu'un seul rendez-vous (index unique) ; paid_at : date de la vérification.
ALTER TABLE tc_appointments ADD COLUMN IF NOT EXISTS price INT NOT NULL DEFAULT 0;
ALTER TABLE tc_appointments ADD COLUMN IF NOT EXISTS payment_reference VARCHAR(64) NULL;
ALTER TABLE tc_appointments ADD COLUMN IF NOT EXISTS paid_at DATETIME NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_tc_appointments_payment_ref ON tc_appointments (payment_reference);
