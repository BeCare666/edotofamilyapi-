import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { UsersModule } from '../users/users.module';
import { TeamController, TeamInvitationsController } from './team.controller';
import { TeamService } from './team.service';
import { AuditLogController, AuditLogService } from './audit-log';

@Module({
  imports: [DatabaseModule, UsersModule],
  controllers: [TeamController, TeamInvitationsController, AuditLogController], // journal : étape 7
  providers: [TeamService, AuditLogService],
})
export class TeamModule {}
