'use client';

import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, dbHelpers } from '@/lib/db';

export function usePendingSyncCount() {
  const count = useLiveQuery(async () => {
    const { orders, payments } = await dbHelpers.getPendingSyncItems();
    return orders.length + payments.length;
  }, []);

  return count ?? 0;
}

// setTimeout fires at once for anything longer than this.
const LONGEST_TIMER_MS = 2 ** 31 - 1;

export function useProducts() {
  const [promoChecks, setPromoChecks] = useState(0);
  const products = useLiveQuery(
    () => dbHelpers.getActiveProducts(),
    [promoChecks],
  );

  // The list is only read again when products change. A promo ends without
  // that, so the next one to end sets the time to look again.
  useEffect(() => {
    const ends = (products ?? []).flatMap(({ promoEndsAt }) =>
      promoEndsAt ? [Date.parse(promoEndsAt)] : [],
    );
    if (ends.length === 0) return;
    const wait = Math.max(0, Math.min(...ends) - Date.now()) + 1000;
    const timer = setTimeout(
      () => setPromoChecks((checks) => checks + 1),
      Math.min(wait, LONGEST_TIMER_MS),
    );
    return () => clearTimeout(timer);
  }, [products, promoChecks]);

  return products;
}

export function useProductSearch(query: string) {
  return useLiveQuery(
    () => (query ? dbHelpers.searchProducts(query) : Promise.resolve([])),
    [query]
  );
}

export function useTodaysOrders() {
  return useLiveQuery(() => dbHelpers.getTodaysOrders(), []);
}

export function useLocalOrders() {
  return useLiveQuery(
    () => db.orders.orderBy("localCreatedAt").reverse().toArray(),
    [],
  );
}

export function useTodaysPayments() {
  return useLiveQuery(async () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return db.payments.where("localCreatedAt").above(today).toArray();
  }, []);
}

export function useOrdersByStatus(status: any) {
  return useLiveQuery(() => dbHelpers.getOrdersByStatus(status), [status]);
}

export function useLastSyncTime() {
  return useLiveQuery(() => dbHelpers.getLastSyncTime(), []);
}

export function usePaymentsByOrder(orderPosLocalId: string | null) {
  return useLiveQuery(
    () => orderPosLocalId ? dbHelpers.getPaymentsByOrder(orderPosLocalId) : Promise.resolve([]),
    [orderPosLocalId]
  );
}

export function useUnknownBarcodes() {
  return useLiveQuery(() => dbHelpers.getUnknownBarcodes(), []);
}
