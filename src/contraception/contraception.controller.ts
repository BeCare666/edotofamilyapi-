import { Body, Controller, Get, HttpException, HttpStatus, Param, ParseIntPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { CUSTOMER, hasRole, Roles, SUPER_ADMIN, TEAM_MEMBER } from '../auth/roles.decorator';
import { Access } from '../auth/access';
import { allowAttempt } from '../sponsors/sponsor-rules';
import { ContraceptionService } from './contraception.service';
import { Public } from '../auth/public.decorator';
import { realClientIp } from '../common/client-ip';
import { ContraceptionAcceptDto, ContraceptionFollowupDto, ContraceptionMethodActiveDto, ContraceptionMethodDto, ContraceptionRefuseDto, ContraceptionRequestDto } from './dto/contraception-body.dto';

// Public : catalogue des contraceptifs et fiche détaillée
@Controller('contraception')
export class ContraceptionPublicController {
  constructor(private readonly svc: ContraceptionService) {}

  @Public()
  @Get('methods')
  methods() {
    return this.svc.methods();
  }

  @Public()
  @Get('methods/:slug')
  method(@Param('slug') slug: string) {
    return this.svc.method(slug);
  }
}

// Jeune connecté : demandes d'adoption et suivi
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(CUSTOMER)
@Controller('contraception/me')
export class ContraceptionYouthController {
  constructor(private readonly svc: ContraceptionService) {}

  @Post('requests')
  create(@Req() req: any, @Body() body: ContraceptionRequestDto) {
    if (!allowAttempt(`contra-req:${req.user.id}`, 10, 60 * 60 * 1000)) {
      throw new HttpException('Trop de tentatives. Réessayez dans une heure.', HttpStatus.TOO_MANY_REQUESTS);
    }
    return this.svc.createRequest(Number(req.user.id), body);
  }

  @Get('requests')
  mine(@Req() req: any) {
    return this.svc.myRequests(Number(req.user.id));
  }

  @Post('requests/:id/cancel')
  cancel(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.svc.cancelRequest(Number(req.user.id), id);
  }

  @Post('requests/:id/followups')
  followup(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: ContraceptionFollowupDto) {
    return this.svc.addYouthFollowup(Number(req.user.id), id, body);
  }
}

// Super admin : fiches et demandes ; équipe (étape 6, 09/12/2026) : domaine Contraception (santé), « Voir » ou « Gérer »
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(SUPER_ADMIN)
@Controller('admin/contraception')
export class ContraceptionAdminController {
  constructor(private readonly svc: ContraceptionService) {}

  @Access('contraception', 'view')
  @Get('summary')
  summary() {
    return this.svc.summary();
  }

  @Access('contraception', 'view')
  @Get('methods')
  methods() {
    return this.svc.adminMethods();
  }

  @Access('contraception', 'manage')
  @Post('methods')
  createMethod(@Body() body: ContraceptionMethodDto) {
    return this.svc.createMethod(body);
  }

  @Access('contraception', 'manage')
  @Put('methods/:id')
  updateMethod(@Param('id', ParseIntPipe) id: number, @Body() body: ContraceptionMethodDto) {
    return this.svc.updateMethod(id, body);
  }

  @Access('contraception', 'manage')
  @Patch('methods/:id/active')
  methodActive(@Param('id', ParseIntPipe) id: number, @Body() body: ContraceptionMethodActiveDto) {
    return this.svc.setMethodActive(id, Boolean(body?.active));
  }

  @Access('contraception', 'view')
  @Get('requests')
  requests(@Query() q: any) {
    return this.svc.adminRequests(q);
  }

  @Access('contraception', 'view')
  @Get('requests/:id')
  request(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    // Journal santé : le vrai rôle du lecteur (super admin ou membre de l'équipe)
    return this.svc.adminRequest(id, Number(req.user.id), realClientIp(req), hasRole(req.user, TEAM_MEMBER) ? 'team_member' : 'super_admin');
  }

  @Access('contraception', 'manage')
  @Post('requests/:id/accept')
  accept(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: ContraceptionAcceptDto) {
    return this.svc.accept(Number(req.user.id), id, body);
  }

  @Access('contraception', 'manage')
  @Post('requests/:id/refuse')
  refuse(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: ContraceptionRefuseDto) {
    return this.svc.refuse(Number(req.user.id), id, body);
  }

  @Access('contraception', 'manage')
  @Post('requests/:id/followups')
  followup(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: ContraceptionFollowupDto) {
    return this.svc.addAdminFollowup(Number(req.user.id), id, body);
  }
}
