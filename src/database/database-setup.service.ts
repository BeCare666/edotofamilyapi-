import { Injectable, OnModuleInit } from '@nestjs/common';
import * as mysql from 'mysql2/promise';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { tidbSsl } from './tls';

@Injectable()
export class DatabaseSetupService implements OnModuleInit {
  private connection: mysql.Connection;

  // Les scripts SQL (création des tables, migrations) ne tournent plus à chaque démarrage :
  // ~45 requêtes à la suite retardaient chaque démarrage à froid de l'API.
  // Pour les exécuter : `npm run db:setup`, ou DB_SETUP_ON_BOOT=true au démarrage.
  async onModuleInit() {
    if (process.env.DB_SETUP_ON_BOOT !== 'true') {
      console.log('ℹ️ Scripts SQL non exécutés au démarrage (npm run db:setup ou DB_SETUP_ON_BOOT=true).');
      return;
    }
    await this.run();
  }

  async run() {
    const isProd = process.env.NODE_ENV === 'production';

    // Audit sécurité 2.4 : TLS vérifié (src/database/tls.ts)
    const sslConfig = tidbSsl();

    // ✅ connexion TiDB Cloud.   
    this.connection = await mysql.createConnection({
      host: process.env.DB_HOST || 'gateway01.eu-central-1.prod.aws.tidbcloud.com',
      user: process.env.DB_USER || '',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'test',
      port: parseInt(process.env.DB_PORT || '4000', 10),
      multipleStatements: true,
      ssl: sslConfig,
    });

    console.log('✅ Connexion TiDB Cloud MySQL établie');

    // ✅ dossier SQL
    const sqlFolder = join(__dirname, 'sql');

    const files = [
      'users.sql',
      'password_resets.sql',
      'avatars.sql',
      'profiles.sql',
      'media.sql',
      'shops.sql',
      'countries.sql',
      'products.sql',
      'categories.sql',
      'sous-categories.sql',
      'sub-categories.sql',
      'corridors.sql',
      'corridors_produits.sql',
      'types.sql',
      'tags.sql',
      'product_categories.sql',
      'product_tags.sql',
      'payment_gateways.sql',
      'payment_methods.sql',
      'questions.sql',
      'feedbacks.sql',
      'orders.sql',
      'order_children.sql',
      'order_files.sql',
      'order_status.sql',
      'payment_intents.sql',
      'analytics.sql',
      'terms_and_conditions.sql',
      'faqs.sql',
      'reviews.sql',
      'taxes.sql',
      'withdraws.sql',
      'invoices.sql',
      'wallet_transactions.sql',
      'settings.sql',
      'notifications.sql',
      'business_documents.sql',
      'vendor_bank_accounts.sql',
      'wallets.sql',
      'withdrawals.sql',
      'pending_payments.sql',
      '001_create_campaigns.sql',
      '002_create_campaign_registrations.sql',
      'campaign_sponsors.sql',
      '003_pickup_point_approval.sql',
      '004_custom_delivery.sql',
      '005_campaigns_admin.sql',
      '006_pickup_commissions.sql',
      '007_sponsor_space.sql',
      '008_campaign_registration_guards.sql',
      '009_order_processing.sql',
      '010_site_appearance.sql',
      '011_sponsor_signup_proposals.sql',
      '012_profile_targeting.sql',
      '013_teleconsultation.sql',
      '014_tc_house_doctor.sql',
      '015_contraception.sql',
      '016_password_resets_hardening.sql',
      '017_users_token_version.sql',
      'ai_chat_logs.sql',
      // Après ai_chat_logs.sql : élargit aussi ses colonnes
      '018_health_data.sql',
      '019_totp.sql',
      '020_admin_audit_log.sql',
      '021_feexpay_reference.sql',
      '022_inactivity.sql',
      '023_data_rights.sql',
      '024_pickup_payouts.sql',
      '025_withdrawals_refunds.sql',
      '026_site_info.sql',
      '027_platform_settings.sql',
      // Notifications push et rappel contraception (04/11/2026)
      '028_push_notifications.sql',
      // Choix des notifications par sujet (05/11/2026)
      '029_push_preferences.sql',
      // Tournées de retrait 09 h / 17 h et jours d'ouverture des points (12/11/2026)
      '030_pickup_rounds.sql',
      // Téléconsultation payante par consultation (23/11/2026)
      '031_tc_payment.sql',
      // Produits et téléconsultations financés par une campagne (26/11/2026)
      '032_sponsored_products_tc.sql',
      // Nom et logo des sponsors sur les campagnes publiques (01/12/2026)
      '033_sponsor_visibility.sql',
      // Image du hero de l'accueil, ordinateur et téléphone (02/12/2026)
      '034_site_hero.sql',
      // Équipe E.doto family : accès par domaine (07/12/2026)
      '035_team_access.sql',
      // Trace des changements d'accès de l'équipe (08/12/2026)
      '036_team_access_changes.sql'
    ];

    // Bilan final (07/10/2026) : une migration en échec ne doit plus passer inaperçue
    const failed: string[] = [];
    for (const file of files) {
      const filePath = join(sqlFolder, file);

      if (!existsSync(filePath)) {
        console.warn(`⚠️ Fichier manquant: ${file}`);
        continue;
      }

      const sql = readFileSync(filePath, 'utf8');

      try {
        await this.connection.query(sql);
        console.log(`✅ Table(s) créée(s) via ${file}`);
      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : JSON.stringify(err);
        console.error(`❌ Erreur via ${file} :`, errorMsg);
        failed.push(`${file} : ${errorMsg}`);
      }
    }

    await this.connection.end();
    console.log('✅ Connexion fermée après setup');
    if (failed.length) {
      console.error(`\n⚠️ ${failed.length} script(s) SQL en erreur :\n - ${failed.join('\n - ')}`);
      console.error('Vérifier la structure : npm run db:check');
    } else {
      console.log('🎉 Toutes les tables sont prêtes !');
    }
  }
}