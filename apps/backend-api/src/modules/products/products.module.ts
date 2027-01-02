import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';
import { ProductDuplicatesController } from './product-duplicates.controller';
import { ProductDuplicatesService } from './product-duplicates.service';
import { PromoSchedulerService } from './promo-scheduler.service';
import { ProductDuplicateDismissal } from '../../entities/product-duplicate-dismissal.entity';
import { ProductEntity } from '../../entities/product.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([ProductEntity, ProductDuplicateDismissal]),
  ],
  controllers: [ProductsController, ProductDuplicatesController],
  providers: [ProductsService, ProductDuplicatesService, PromoSchedulerService],
  exports: [ProductsService],
})
export class ProductsModule {}
