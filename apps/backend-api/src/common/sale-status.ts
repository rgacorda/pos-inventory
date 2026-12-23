import { OrderStatus } from '@pos/shared-types';

/**
 * Sales that count as revenue. An exchange total is the amount still paid
 * after the return credit, so it belongs with completed and synced sales.
 * Pending drafts and voids do not.
 */
export const SALE_STATUSES = [
  OrderStatus.COMPLETED,
  OrderStatus.SYNCED,
  OrderStatus.EXCHANGE,
] as const;

/** Safe to interpolate: values come from the enum above, not from input. */
export const SALE_STATUS_SQL = SALE_STATUSES.map((status) => `'${status}'`).join(
  ', ',
);

/** Pending drafts and voids have not taken stock. Sales have. */
export function isSaleStatus(status: string | null | undefined): boolean {
  return (SALE_STATUSES as readonly string[]).includes(String(status ?? ''));
}

/**
 * Whether the units of one exchange still have to go back into stock. A void
 * already put the whole sale back. A register that is online reports the same
 * exchange twice, directly and with the sale it uploads, and only the first
 * may count. An exchange made on another register is a different one.
 */
export function exchangeShouldRestoreStock(
  order: {
    exchangedAt?: Date | string | null;
    status?: string | null;
    returnedItems?: Array<{ exchangePosLocalId?: string }> | null;
  },
  exchange?: { posLocalId: string; isOnlyExchange: boolean },
): boolean {
  if (order.status === OrderStatus.VOID) return false;
  if (!order.exchangedAt) return true;
  if (!exchange) return false;
  const recorded = (order.returnedItems ?? []).flatMap(
    (line) => line.exchangePosLocalId ?? [],
  );
  // Returns saved before they named their exchange belong to the first one.
  if (recorded.length === 0) return !exchange.isOnlyExchange;
  return !recorded.includes(exchange.posLocalId);
}
