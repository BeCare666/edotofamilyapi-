import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsObject, IsOptional } from 'class-validator';
import { AnyMember } from '../auth/access';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Public } from '../auth/public.decorator';
import { Roles, SUPER_ADMIN } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { SensitiveAction } from '../auth/step-up';
import { THROTTLE_SENSITIVE } from '../common/client-throttler.guard';
import { IsScalar, StrictDto } from '../common/strict-body';
import { TeamService } from './team.service';

// Contrôles métier : team-rules.ts et common/field-rules.ts
@StrictDto()
export class TeamCreateDto {
  @IsOptional() @IsScalar() name: string;
  @IsOptional() @IsScalar() email: string;
  @IsOptional() @IsScalar() role?: string;
  @IsOptional() @IsScalar() profile?: string;
  @IsOptional() @IsObject() access?: Record<string, string>;
}

@StrictDto()
export class TeamAccessDto {
  @IsOptional() @IsScalar() profile?: string;
  @IsOptional() @IsObject() access: Record<string, string>;
}

@StrictDto()
export class TeamInvitationAcceptDto {
  @IsOptional() @IsScalar() token: string;
  @IsOptional() @IsScalar() password: string;
}

// Équipe (08/12/2026) : réservé au super admin, sauf « me » (les accès du membre connecté)
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(SUPER_ADMIN)
@Controller('admin/team')
export class TeamController {
  constructor(private readonly team: TeamService) {}

  @Get()
  list() {
    return this.team.list();
  }

  @AnyMember()
  @Get('me')
  me(@Req() req: any) {
    return this.team.myAccess(Number(req.user.id));
  }

  @SensitiveAction()
  @Post()
  create(@Req() req: any, @Body() body: TeamCreateDto) {
    return this.team.create(body, Number(req.user.id));
  }

  @SensitiveAction()
  @Put(':id/access')
  updateAccess(@Param('id', ParseIntPipe) id: number, @Req() req: any, @Body() body: TeamAccessDto) {
    return this.team.updateAccess(id, body, Number(req.user.id));
  }

  @Post(':id/invite')
  resend(@Param('id', ParseIntPipe) id: number) {
    return this.team.resend(id);
  }

  // Sans code : couper un accès doit rester immédiat
  @Post(':id/suspend')
  suspend(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.team.suspend(id, Number(req.user.id));
  }

  @SensitiveAction()
  @Post(':id/reactivate')
  reactivate(@Param('id', ParseIntPipe) id: number) {
    return this.team.reactivate(id);
  }
}

// Public : lien d'invitation (secret aléatoire, 7 jours, un seul usage)
@Controller('team-invitations')
export class TeamInvitationsController {
  constructor(private readonly team: TeamService) {}

  @Public()
  @Throttle(THROTTLE_SENSITIVE)
  @Get(':token')
  info(@Param('token') token: string) {
    return this.team.invitationInfo(token);
  }

  @Public()
  @Throttle(THROTTLE_SENSITIVE)
  @Post('accept')
  accept(@Body() body: TeamInvitationAcceptDto) {
    return this.team.accept(body);
  }
}
