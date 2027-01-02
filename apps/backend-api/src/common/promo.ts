import { BadRequestException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { ProductEntity } from '../entities/product.entity';
import {
  businessCalendarDay,
  parseRange,
} from '../modules/financials/financials.range';

/**
 * Shown in Archive instead of a person. No user id is stored with it, which
 * tells it apart from a promo that somebody archived by hand.
 */
const SOLD_OUT = 'Promo sold out';
const ENDED = 'Promo ended';

const archivedAs = (deletedByName: string) => ({
  deletedAt: new Date(),
  deletedByUserId: null,
  deletedByName,
});
export const archivedAsEnded = () => archivedAs(ENDED);

/** True from the day after the last day, in the store's time zone. */
export function promoIsOver(
  endsOn: string | null | undefined,
  now = new Date(),
): boolean {
  return !!endsOn && endsOn < businessCalendarDay(now).date;
}

/** The last moment of the last day. */
export function promoEndsAt(
  endsOn: string | null | undefined,
): string | undefined {
  return endsOn ? parseRange(endsOn, endsOn).endDate : undefined;
}

/**
 * Checks the promo settings before a product is saved. `savedEndsOn` is the
 * last day it already had, which may have just passed.
 */
export function preparePromo(
  product: Pick<ProductEntity, 'isPromo' | 'promoEndsOn' | 'infiniteStock'>,
  savedEndsOn?: string | null,
) {
  if (!product.isPromo) {
    product.promoEndsOn = null;
    return;
  }
  if (product.promoEndsOn !== savedEndsOn && promoIsOver(product.promoEndsOn)) {
    throw new BadRequestException('The last day of the promo is in the past');
  }
  if (product.infiniteStock && !product.promoEndsOn) {
    throw new BadRequestException(
      'A promo product with unlimited stock needs a last day, because it never runs out',
    );
  }
}

/**
 * Archives a promo product when its last units leave. When units come back,
 * such as from a voided sale, it is for sale again, unless its last day has
 * passed or somebody archived it by hand.
 *
 * A new promo product that is still waiting for its first delivery has no
 * stock either. It stays, because nothing left it. So does one with a saved
 * count that found more on the shelf than the system knows of.
 *
 * The caller has just changed the stock in this transaction, so the row is
 * locked.
 */
export async function followPromoStock(
  manager: EntityManager,
  productId: string,
  units: number,
  stockQuantity: number,
) {
  if (units < 0 && stockQuantity === 0) {
    await manager
      .createQueryBuilder()
      .update(ProductEntity)
      .set(archivedAs(SOLD_OUT))
      .where('"id" = :productId AND "deletedAt" IS NULL', { productId })
      .andWhere(
        `NOT EXISTS (
          SELECT 1 FROM inventory_variance_counts c
           WHERE c."productId" = :productId AND c.status = 'PENDING'
             AND c."countedQuantity" > c."systemQuantity")`,
      )
      .execute();
  }
  if (units > 0) {
    await manager
      .createQueryBuilder()
      .update(ProductEntity)
      .set({ deletedAt: null, deletedByName: null })
      .where('"id" = :productId', { productId })
      .andWhere('"deletedByUserId" IS NULL AND "deletedByName" = :soldOut', {
        soldOut: SOLD_OUT,
      })
      .andWhere('("promoEndsOn" IS NULL OR "promoEndsOn" >= :today)', {
        today: businessCalendarDay().date,
      })
      .execute();
  }
}
