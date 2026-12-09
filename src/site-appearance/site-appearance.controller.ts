import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { Access } from '../auth/access';
import { SiteAppearanceService } from './site-appearance.service';
import { Public } from '../auth/public.decorator';
import { SetFontDto } from './dto/set-font.dto';

// Police du site et de l'admin : lecture publique, modification par le super admin et l'équipe « Apparence du site » (étape 5)
@Controller()
export class SiteAppearanceController {
  constructor(private readonly service: SiteAppearanceService) {}

  @Public()
  @Get('site-appearance')
  get() {
    return this.service.get();
  }

  @Access('appearance', 'manage')
  @Put('admin/site-appearance')
  update(@Body() body: SetFontDto, @Req() req: any) {
    return this.service.setFont(body?.font, req.user.id);
  }
}
