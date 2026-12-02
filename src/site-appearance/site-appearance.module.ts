import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { SiteAppearanceController } from './site-appearance.controller';
import { SiteAppearanceService } from './site-appearance.service';
import { SiteInfoController, SiteInfoService } from './site-info';
import { SiteHeroController, SiteHeroService } from './site-hero';

@Module({
  imports: [DatabaseModule],
  controllers: [SiteAppearanceController, SiteInfoController, SiteHeroController],
  providers: [SiteAppearanceService, SiteInfoService, SiteHeroService],
})
export class SiteAppearanceModule {}
