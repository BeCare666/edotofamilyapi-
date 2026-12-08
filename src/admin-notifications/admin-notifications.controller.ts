import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { hasRole, Roles, SUPER_ADMIN } from '../auth/roles.decorator';
import { AnyMember } from '../auth/access';
import { AdminNotificationsService } from './admin-notifications.service';

@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(SUPER_ADMIN)
@Controller('admin/notifications')
export class AdminNotificationsController {
  constructor(private readonly service: AdminNotificationsService) {}

  // Membre de l'équipe : seulement les notifications de ses domaines (08/12/2026)
  @AnyMember()
  @Get()
  list(@Req() req: any) {
    return hasRole(req.user, SUPER_ADMIN) ? this.service.list() : this.service.listForMember(Number(req.user.id));
  }
}
