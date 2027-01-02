import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { archivedAsEnded } from '../../common/promo';
import { InventoryVarianceCount } from '../../entities/inventory-variance-count.entity';
import { ProductEntity } from '../../entities/product.entity';
import { businessCalendarDay } from '../financials/financials.range';

@Injectable()
export class PromoSchedulerService {
  private readonly logger = new Logger(PromoSchedulerService.name);

  constructor(
    @InjectRepository(ProductEntity)
    private readonly products: Repository<ProductEntity>,
  ) {}

  /**
   * Archives promo products whose last day has passed. It runs every minute
   * instead of once at midnight, so a server that was off then catches up.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async archiveEndedPromos() {
    try {
      const ended = await this.products.manager.transaction(async (manager) => {
        // Locked in id order like a sale does, so neither can block the other
        // for good.
        const products = await manager
          .createQueryBuilder(ProductEntity, 'product')
          .setLock('pessimistic_write')
          .select('product.id')
          .where('product.isPromo = true AND product.deletedAt IS NULL')
          .andWhere('product.promoEndsOn < :today', {
            today: businessCalendarDay().date,
          })
          .orderBy('product.id')
          .getMany();
        if (products.length === 0) return 0;
        const ids = products.map(({ id }) => id);
        await manager.update(ProductEntity, { id: In(ids) }, archivedAsEnded());
        await manager.delete(InventoryVarianceCount, {
          productId: In(ids),
          status: 'PENDING',
        });
        return ids.length;
      });
      if (ended > 0)
        this.logger.log(`Archived ${ended} ended promo product(s)`);
    } catch (error) {
      this.logger.error('Could not archive ended promo products', error);
    }
  }
}
