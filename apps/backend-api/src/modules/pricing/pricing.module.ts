import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OrganizationEntity } from '../../entities/organization.entity';
import { PriceAdjustmentEntity } from '../../entities/price-adjustment.entity';
import { PriceChange } from '../../entities/price-change.entity';
import { ProductEntity } from '../../entities/product.entity';
import { BulkPricingService } from './bulk-pricing.service';
import { PricingController } from './pricing.controller';
import { PricingService } from './pricing.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ProductEntity,
      PriceChange,
      PriceAdjustmentEntity,
      OrganizationEntity,
    ]),
  ],
  controllers: [PricingController],
  providers: [PricingService, BulkPricingService],
})
export class PricingModule {}
