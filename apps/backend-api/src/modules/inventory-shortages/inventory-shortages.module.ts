import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InventoryShortage } from '../../entities/inventory-shortage.entity';
import { InventoryShortagesController } from './inventory-shortages.controller';
import { InventoryShortagesService } from './inventory-shortages.service';

@Module({
  imports: [TypeOrmModule.forFeature([InventoryShortage])],
  controllers: [InventoryShortagesController],
  providers: [InventoryShortagesService],
})
export class InventoryShortagesModule {}
