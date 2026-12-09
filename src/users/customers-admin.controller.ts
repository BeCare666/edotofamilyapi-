import { Controller, Get, Injectable, NotFoundException, Param, ParseIntPipe, Patch, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles, SUPER_ADMIN } from '../auth/roles.decorator';
import { Access } from '../auth/access';
import { bumpTokenVersion } from '../auth/session';
import { DatabaseService } from '../database/database.services';
import { UsersService } from './users.service';

/**
 * Clients, écran de l'admin (étape 6, 09/12/2026, rapports/PROPOSITION_ROLES_ADMIN.md) : domaine « Clients ».
 * Comptes clients seulement : la liste générale (GET users), users/block-user et users/unblock-user acceptent
 * tout compte et restent au super admin.
 */

// Colonnes renvoyées : ni mot de passe, ni double authentification, ni version de jeton
const CUSTOMER_COLUMNS = ['id', 'name', 'email', 'role', 'is_active', 'is_verified', 'sex', 'birth_date', 'created_at', 'last_activity_at', 'orders_count'];
const pick = (r: any) => Object.fromEntries(CUSTOMER_COLUMNS.filter((k) => k in r).map((k) => [k, r[k]]));

@Injectable()
export class CustomersAdminService {
  constructor(private readonly db: DatabaseService, private readonly users: UsersService) {}

  async list(q: any) {
    const res: any = await this.users.getUsers({ ...q, role: 'customer' });
    return { ...res, data: (res.data ?? []).map(pick) };
  }

  facets() {
    return this.users.getUserFacets('customer');
  }

  // Bloquer ou débloquer un client ; jamais un autre type de compte
  async setBlocked(id: number, blocked: boolean) {
    const pool = this.db.getPool();
    const [rows]: any = await pool.query(`SELECT id, name FROM users WHERE id = ? AND role = 'customer' LIMIT 1`, [id]);
    const customer = rows[0];
    if (!customer) throw new NotFoundException('Client introuvable.');
    await pool.query(`UPDATE users SET is_active = ? WHERE id = ? AND role = 'customer'`, [blocked ? 0 : 1, id]);
    // Comme users.service.ts (audit 1.5) : les jetons émis avant ne valent plus
    await bumpTokenVersion(pool, 'id = ?', [id]);
    return { success: true, message: `${customer.name} est ${blocked ? 'bloqué' : 'débloqué'}.` };
  }
}

@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(SUPER_ADMIN)
@Controller('admin/customers')
export class CustomersAdminController {
  constructor(private readonly service: CustomersAdminService) {}

  // Mêmes filtres que GET users (text, is_active, is_verified, sex, âge, commandes, période, tri, page)
  @Access('customers', 'view')
  @Get()
  list(@Query() q: any) {
    return this.service.list(q);
  }

  @Access('customers', 'view')
  @Get('facets')
  facets() {
    return this.service.facets();
  }

  @Access('customers', 'manage')
  @Patch(':id/block')
  block(@Param('id', ParseIntPipe) id: number) {
    return this.service.setBlocked(id, true);
  }

  @Access('customers', 'manage')
  @Patch(':id/unblock')
  unblock(@Param('id', ParseIntPipe) id: number) {
    return this.service.setBlocked(id, false);
  }
}
