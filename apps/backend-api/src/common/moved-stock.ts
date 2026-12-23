import { EntityManager } from 'typeorm';
import { InventoryVarianceCount } from '../entities/inventory-variance-count.entity';
import { lockProduct, moveStockAt } from './sale-stock';
import { adjustTrackedStock, sumStockByProduct } from './stock-quantity';

/** Units a record moved at one time, by the server's clock. */
interface MovedUnits {
  units: number;
  at: string;
  /** The product was unlimited, so stock did not change. */
  skipped?: true;
}

/** What a saved delivery or supplier return did to stock, per product id. */
export type StockMoves = Record<
  string,
  {
    /** Units on the record, oldest first. */
    units: MovedUnits[];
    /** Units taken off it again, the last ones at the end. */
    undone: Array<MovedUnits & { undoneAt: string }>;
  }
>;

type Lines = Array<{ productId?: string | null; quantity?: unknown }>;

/** Removes `count` units from the end of the list and returns them. */
function takeLast<T extends MovedUnits>(list: T[], count: number): T[] {
  const taken: T[] = [];
  let left = count;
  while (left > 0 && list.length > 0) {
    const last = list.pop()!;
    const units = Math.min(last.units, left);
    if (units < last.units) list.push({ ...last, units: last.units - units });
    taken.push({ ...last, units });
    left -= units;
  }
  return taken;
}

/**
 * Moves stock for a record whose lines change from `before` to `after`, and
 * returns what the record did to stock in total.
 *
 * Added units arrive now. Removed units are undone as if they never moved,
 * the last ones first. Units that never reached stock, because the product
 * was unlimited, are not taken off. Units that a count has seen since are
 * already right in the counted stock, see `moveStockAt`. Putting removed
 * units back undoes that, unless the product was counted in between.
 *
 * `direction` is 1 for units that come in and -1 for units that go out.
 */
export async function moveRecordedStock(
  manager: EntityManager,
  organizationId: string,
  change: { direction: 1 | -1; before: Lines; after: Lines; moves: StockMoves },
): Promise<StockMoves> {
  const before = sumStockByProduct(change.before);
  const after = sumStockByProduct(change.after);
  const result = { ...change.moves };
  for (const productId of [
    ...new Set([...before.keys(), ...after.keys()]),
  ].sort()) {
    const product = await lockProduct(manager, productId, organizationId);
    if (!product) {
      delete result[productId];
      continue;
    }
    const difference =
      (after.get(productId) ?? 0) - (before.get(productId) ?? 0);
    if (difference === 0) continue;

    const now = new Date().toISOString();
    const units = [...(result[productId]?.units ?? [])];
    let undone = [...(result[productId]?.undone ?? [])];
    const correct = async (moved: MovedUnits, sign: 1 | -1) => {
      if (moved.skipped || product.infiniteStock) return;
      await moveStockAt(
        manager,
        organizationId,
        productId,
        change.direction * sign * moved.units,
        new Date(moved.at),
      );
    };

    if (difference < 0) {
      for (const moved of takeLast(units, -difference)) {
        await correct(moved, -1);
        undone.push({ ...moved, undoneAt: now });
      }
    } else {
      if (undone.length > 0) {
        const lastCount = await manager.findOne(InventoryVarianceCount, {
          where: { organizationId, productId },
          order: { countedAt: 'DESC' },
        });
        undone = undone.filter(
          ({ undoneAt }) =>
            !lastCount || new Date(undoneAt) >= lastCount.countedAt,
        );
      }
      let added = difference;
      for (const { units: again, at, skipped } of takeLast(
        undone,
        difference,
      )) {
        const moved = { units: again, at, ...(skipped ? { skipped } : {}) };
        await correct(moved, 1);
        units.push(moved);
        added -= moved.units;
      }
      if (added > 0) {
        units.push({
          units: added,
          at: now,
          ...(product.infiniteStock ? { skipped: true } : {}),
        });
        await adjustTrackedStock(
          manager,
          productId,
          change.direction * added,
          organizationId,
        );
      }
      units.sort((a, b) => a.at.localeCompare(b.at));
    }
    result[productId] = { units, undone };
  }
  return result;
}

/**
 * What a record did to stock if it was saved before that was written down.
 * Products that were unlimited at that time moved nothing; their edit history
 * tells. The time is when the record was created, unless `at` says otherwise.
 */
export async function movesBeforeRecorded(
  manager: EntityManager,
  lines: Lines,
  record: {
    table: 'inventory_deliveries' | 'inventory_returns';
    id: string;
    at?: Date | null;
  },
): Promise<StockMoves> {
  const units = sumStockByProduct(lines);
  if (units.size === 0) return {};
  let at = record.at;
  if (!at) {
    // createdAt has no time zone of its own, so the database converts it.
    const [row] = await manager.query<Array<{ at: Date }>>(
      `SELECT "createdAt"::timestamptz AS at FROM ${record.table} WHERE id = $1`,
      [record.id],
    );
    at = row.at;
  }
  const unlimited = await manager.query<Array<{ id: string }>>(
    `SELECT p.id FROM products p
      WHERE p.id::text = ANY($1)
        AND COALESCE(
          (SELECT change->>'from' = 'Unlimited'
             FROM jsonb_array_elements(p."editHistory") entry,
                  jsonb_array_elements(entry->'changes') change
            WHERE change->>'label' = 'Stock'
              AND (entry->>'editedAt')::timestamptz > $2::timestamptz
            ORDER BY (entry->>'editedAt')::timestamptz
            LIMIT 1),
          p."infiniteStock")`,
    [[...units.keys()], at.toISOString()],
  );
  const skipped = new Set(unlimited.map(({ id }) => id));
  return Object.fromEntries(
    [...units].map(([id, quantity]) => [
      id,
      {
        units: [
          {
            units: quantity,
            at: at.toISOString(),
            ...(skipped.has(id) ? { skipped: true as const } : {}),
          },
        ],
        undone: [],
      },
    ]),
  );
}
