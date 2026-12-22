import { ConflictException } from '@nestjs/common';
import { sumStockByProduct } from './stock-quantity';

type Items = Array<{ productId?: string | null; quantity?: unknown }>;

export function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: string; driverError?: { code?: string } };
  return (candidate?.driverError?.code ?? candidate?.code) === '23505';
}

/**
 * Saves a form that carries a clientRequestId at most once. A repeat of the
 * same form gets the record that was already saved. If its quantities
 * differ, the first save went through before the user changed the form, and
 * they are told so instead of losing the change.
 */
export async function saveOnce<T>(options: {
  requestId?: string | null;
  find: () => Promise<T | null>;
  itemsOf: (saved: T) => Items;
  items: Items;
  label: string;
  save: () => Promise<T>;
}): Promise<T> {
  if (!options.requestId) return options.save();
  const repeat = (saved: T) => {
    if (!sameQuantities(options.itemsOf(saved), options.items)) {
      throw new ConflictException(
        `This ${options.label} was already saved. Open it from the list to change it.`,
      );
    }
    return saved;
  };

  const existing = await options.find();
  if (existing) return repeat(existing);
  try {
    return await options.save();
  } catch (error) {
    if (isUniqueViolation(error)) {
      const raced = await options.find();
      if (raced) return repeat(raced);
    }
    throw error;
  }
}

function sameQuantities(left: Items, right: Items): boolean {
  const a = sumStockByProduct(left);
  const b = sumStockByProduct(right);
  return (
    a.size === b.size && [...a].every(([id, units]) => b.get(id) === units)
  );
}
