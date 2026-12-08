import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { UsersModule } from '../users/users.module';
import { TeamController, TeamInvitationsController } from './team.controller';
import { TeamService } from './team.service';

@Module({
  imports: [DatabaseModule, UsersModule],
  controllers: [TeamController, TeamInvitationsController],
  providers: [TeamService],
})
export class TeamModule {}
