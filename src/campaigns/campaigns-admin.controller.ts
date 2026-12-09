import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles, SUPER_ADMIN } from '../auth/roles.decorator';
import { CampaignsAdminService } from './campaigns-admin.service';
import { CampaignRequestsService } from './campaign-requests.service';
import { CampaignInputDto, CreateSponsorDto } from './dto/campaign-body.dto';
import { SensitiveAction } from '../auth/step-up';
import { Access, withTeamAccess } from '../auth/access';
import { hasRole, TEAM_MEMBER } from '../auth/roles.decorator';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function sendFile(res: Response, file: { filename: string; buffer: Buffer }) {
  res.setHeader('Content-Type', XLSX);
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
  res.setHeader('Content-Length', String(file.buffer.length));
  res.end(file.buffer);
}

// Super admin ; l'équipe selon ses accès : campagnes, sponsors (étape 5), demandes de kit (étape 4).
// Suppression et exports restent au super admin (rapports/PROPOSITION_ROLES_ADMIN.md).
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(SUPER_ADMIN)
@Controller('admin')
export class CampaignsAdminController {
  constructor(private readonly admin: CampaignsAdminService, private readonly requests: CampaignRequestsService) { }

  // Aussi lue par le formulaire de campagne : sans l'accès Sponsors, un membre n'en voit que le nom
  @Access(['sponsors', 'campaigns'], 'view')
  @Get('sponsors')
  async listSponsors(@Req() req: any) {
    const rows = await this.admin.listSponsors();
    const user = withTeamAccess(req);
    if (!hasRole(user, TEAM_MEMBER) || user.teamAccess?.domain === 'sponsors') return rows;
    return rows.map((s: any) => ({ id: s.id, name: s.name }));
  }

  @Access('sponsors', 'manage')
  @Post('sponsors')
  createSponsor(@Body() body: CreateSponsorDto) {
    return this.admin.createSponsor(body);
  }

  // ?status=a_venir|en_cours|terminee (sans filtre : toutes)
  // Filtres réels : recherche (titre), ville, sponsor, tri ; « facets » = compteurs
  @Access('campaigns', 'view')
  @Get('campaigns')
  list(@Query() q: any) {
    return this.admin.list({ status: q.status, page: q.page, limit: q.limit, search: q.search, city: q.city, sponsor: q.sponsor, sort: q.sort });
  }

  // Déclarée avant campaigns/:id
  @Access('campaigns', 'view')
  @Get('campaigns/facets')
  facets() {
    return this.admin.facets();
  }

  // Déclarée avant campaigns/:id
  @SensitiveAction() // audit 3.1 : code redemandé
  @Get('campaigns/export')
  async exportAll(@Res() res: Response) {
    sendFile(res, await this.admin.exportAll());
  }

  // Demandes de kit : à traiter / traitées (kit emballé) / retirées — filtres réels
  @Access('kit_requests', 'view')
  @Get('campaign-requests')
  listRequests(@Query() q: any) {
    return this.requests.list(q);
  }

  @Access('kit_requests', 'view')
  @Get('campaign-requests/facets')
  requestFacets(@Query() q: any) {
    return this.requests.facets(q);
  }

  @Access('kit_requests', 'manage')
  @Patch('campaign-requests/:id/process')
  processRequest(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.requests.setProcessed(id, true, req.user.id);
  }

  @Access('kit_requests', 'manage')
  @Patch('campaign-requests/:id/unprocess')
  unprocessRequest(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.requests.setProcessed(id, false, req.user.id);
  }

  @Access('campaigns', 'view')
  @Get('campaigns/:id')
  detail(@Param('id', ParseIntPipe) id: number) {
    return this.admin.detail(id);
  }

  @SensitiveAction() // audit 3.1 : code redemandé
  @Get('campaigns/:id/export')
  async exportOne(@Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    sendFile(res, await this.admin.exportCampaign(id));
  }

  @Access('campaigns', 'manage')
  @Post('campaigns')
  create(@Body() body: CampaignInputDto) {
    return this.admin.create(body);
  }

  @Access('campaigns', 'manage')
  @Put('campaigns/:id')
  update(@Param('id', ParseIntPipe) id: number, @Body() body: CampaignInputDto) {
    return this.admin.update(id, body);
  }

  @SensitiveAction() // audit 3.1 : code redemandé
  @Delete('campaigns/:id')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.admin.remove(id);
  }
}
