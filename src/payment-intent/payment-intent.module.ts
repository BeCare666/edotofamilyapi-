import { Module } from '@nestjs/common';
import { PaymentIntentController } from './payment-intent.controller';
import { PaymentIntentService } from './payment-intent.service';
import { SponsoredController } from './sponsored.controller';
import { PaymentModule } from 'src/payment/payment.module';
import { DatabaseModule } from 'src/database/database.module';

@Module({
  imports: [PaymentModule, DatabaseModule],
  controllers: [PaymentIntentController, SponsoredController],
  providers: [PaymentIntentService],
})
export class PaymentIntentModule { }
