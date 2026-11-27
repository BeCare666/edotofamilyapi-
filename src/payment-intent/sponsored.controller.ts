import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseIntPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { IsOptional } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Public } from '../auth/public.decorator';
import { DatabaseService } from '../database/database.services';
import { IsScalar, StrictDto } from '../common/strict-body';
import { pickupCityOf } from '../campaigns/pickup-city';
import { normCity } from '../common/geo-city';
import { checkFunding, offeredBy, openFundings, ORDER_COUNTS_SQL } from '../campaigns/sponsored-rules';
import { PaymentIntentService } from './payment-intent.service';

// Produits et téléconsultations offerts par une campagne (26/11/2026, migration 032).
// GET  /sponsored/products                   public : produits offerts en ce moment (badge de la boutique)
// GET  /sponsored/products/:id/eligibility   connecté : ce produit est-il à 0 FCFA pour moi ?
// POST /sponsored/products/:id/order         connecté : commande offerte (une unité, retrait en point)
// GET  /sponsored/teleconsultation           connecté : ma prochaine consultation est-elle offerte ? (?lat=&lng= si réservée à une ville)

@StrictDto()
export class SponsoredOrderDto {
  @IsOptional() @IsScalar() pickup_point_id: number;
}

@Controller('sponsored')
export class SponsoredController {
  constructor(private readonly db: DatabaseService, private readonly payments: PaymentIntentService) { }

  private get pool() {
    return this.db.getPool();
  }

  // Public : badges « Offert par … » visibles sans compte (aucune donnée personnelle)
  @Public()
  @Get('products')
  async products() {
    const [rows]: any = await this.pool.query(
      `SELECT DISTINCT funded_product_id AS id FROM campaigns WHERE funded_product_id IS NOT NULL AND funded_product_qty > 0`,
    );
    const out: any[] = [];
    for (const r of rows) {
      const offers = await openFundings(this.pool, 'product', Number(r.id));
      if (!offers.length) continue;
      const sponsors = [...new Set(offers.flatMap((o) => o.sponsors))];
      out.push({
        product_id: Number(r.id),
        offered_by: offeredBy(sponsors),
        remaining: offers.reduce((n, o) => n + o.remaining, 0),
        offers: offers.map(({ target, ...o }) => o),
      });
    }
    return { data: out };
  }

  @UseGuards(JwtAuthGuard)
  @Get('products/:id/eligibility')
  async productEligibility(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    const check = await checkFunding(this.pool, 'product', Number(req.user.id), id);
    return this.present(check);
  }

  @UseGuards(JwtAuthGuard)
  @Get('teleconsultation')
  async tcEligibility(@Req() req: any, @Query('lat') lat?: string, @Query('lng') lng?: string) {
    const check = await checkFunding(this.pool, 'tc', Number(req.user.id), null, { lat, lng });
    return this.present(check);
  }

  private present(check: Awaited<ReturnType<typeof checkFunding>>) {
    const c: any = check;
    const offer = c.offer as { sponsors: string[]; campaign_title: string; target_label: string; cities: string[] } | undefined;
    return {
      eligible: c.eligible,
      reason: c.eligible ? null : c.reason,
      message: c.eligible ? null : c.message || null,
      offered_by: offer ? offeredBy(offer.sponsors) : null,
      campaign_title: offer?.campaign_title ?? null,
      target_label: offer?.target_label ?? null,
      cities: offer?.cities ?? [],
      city_only: Boolean((offer as any)?.city_only),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post('products/:id/order')
  async order(@Param('id', ParseIntPipe) productId: number, @Body() body: SponsoredOrderDto, @Req() req: any) {
    const userId = Number(req.user.id);
    const check = await checkFunding(this.pool, 'product', userId, productId);
    if (!check.eligible) {
      throw new BadRequestException((check as any).message || 'Ce produit ne vous est pas offert en ce moment.');
    }
    const offer = (check as any).offer as import('../campaigns/sponsored-rules').FundingOffer;

    // Point de retrait : validé, actif, dans une ville de la campagne (comme les kits)
    const pointId = Number(body?.pickup_point_id);
    if (!Number.isInteger(pointId) || pointId <= 0) throw new BadRequestException('Choisissez votre point de retrait.');
    const [points]: any = await this.pool.query(
      `SELECT id, name, role, is_active, pickup_approved, pickup_lat, pickup_lng, pickup_city, pickup_city_src FROM users WHERE id = ? LIMIT 1`,
      [pointId],
    );
    const point = points[0];
    if (!point || point.role !== 'super_pickuppoint' || Number(point.pickup_approved) === 0) throw new NotFoundException('Point de retrait introuvable.');
    if (Number(point.is_active) === 0) throw new BadRequestException('Ce point de retrait est actuellement bloqué.');
    const pointCity = await pickupCityOf(this.pool, point);
    if (offer.cities.length && (!pointCity || !offer.cities.some((c) => normCity(c) === normCity(pointCity)))) {
      throw new BadRequestException(`Ce produit est offert à ${offer.cities.join(', ')} : choisissez un point de retrait de ${offer.cities.length > 1 ? 'ces villes' : 'cette ville'}.`);
    }

    const [products]: any = await this.pool.query(
      `SELECT id, price, sale_price, shop_id, image FROM products WHERE id = ? LIMIT 1`,
      [productId],
    );
    const product = products[0];
    if (!product) throw new NotFoundException('Produit introuvable.');
    const unit = product.sale_price !== null && product.sale_price !== undefined ? Number(product.sale_price) : Number(product.price);
    if (!Number.isFinite(unit)) throw new BadRequestException('Produit sans prix.');

    // Création dans une transaction : la campagne est verrouillée pendant le décompte (pas de dépassement du nombre financé)
    const conn: any = await this.pool.getConnection();
    let orderId: number;
    try {
      await conn.beginTransaction();
      const [[camp]]: any = await conn.query(
        `SELECT funded_product_qty FROM campaigns WHERE id = ? AND funded_product_id = ? FOR UPDATE`,
        [offer.campaign_id, productId],
      );
      const [[used]]: any = await conn.query(
        `SELECT COUNT(*) AS n FROM orders o WHERE o.funded_campaign_id = ? AND ${ORDER_COUNTS_SQL}`,
        [offer.campaign_id],
      );
      if (!camp || Number(used.n) >= Number(camp.funded_product_qty)) {
        throw new BadRequestException('Toutes les unités offertes de ce produit ont déjà été attribuées.');
      }
      const [[mine]]: any = await conn.query(
        `SELECT COUNT(*) AS n FROM orders o WHERE o.funded_campaign_id = ? AND o.customer_id = ? AND ${ORDER_COUNTS_SQL}`,
        [offer.campaign_id, userId],
      );
      if (Number(mine.n) > 0) throw new BadRequestException('Vous avez déjà reçu ce produit offert pour cette campagne.');

      const [res]: any = await conn.query(
        `INSERT INTO orders (tracking_number, customer_id, shop_id, total, paid_total, payment_gateway, order_status, payment_status,
           amount, pickup_point_id, delivery_type, funded_campaign_id, created_at, updated_at)
         VALUES (?, ?, ?, 0, 0, NULL, 'order-pending', 'payment-pending', ?, ?, 'PICKUP', ?, NOW(), NOW())`,
        [`TEMP-${Date.now()}`, userId, product.shop_id || null, unit, pointId, offer.campaign_id],
      );
      orderId = Number(res.insertId);
      await conn.query(`UPDATE orders SET tracking_number = ? WHERE id = ?`, [`ORD-${orderId}-${Date.now()}`, orderId]);
      await conn.query(
        `INSERT INTO order_children (order_id, product_id, order_quantity, unit_price, subtotal, order_status, payment_status, shop_id, image, created_at)
         VALUES (?, ?, 1, ?, ?, 'order-pending', 'payment-pending', ?, ?, NOW())`,
        [orderId, productId, unit, unit, product.shop_id || null, product.image ? JSON.stringify(product.image) : null],
      );
      await conn.commit();
    } catch (e) {
      await conn.rollback().catch(() => undefined);
      throw e;
    } finally {
      conn.release?.();
    }

    const done = await this.payments.completeSponsoredOrder(orderId);
    return {
      id: orderId,
      offered_by: offeredBy(offer.sponsors),
      pickup_point_name: point.name,
      available_at: done.available_at,
      otp_expires_at: done.otp_expires_at,
      message: 'Produit offert réservé. Votre code de retrait vous a été envoyé par e-mail.',
    };
  }
}
