import { categoryKey } from "@pos/shared-utils";
import type { PricingProduct } from "@/lib/api-client";

export const peso = (value: number) =>
  `₱${value.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const signedPeso = (value: number) =>
  `${value > 0 ? "+" : value < 0 ? "−" : ""}${peso(Math.abs(value))}`;

/** Every category in use as [key, label]. The key of products without one is "". */
export function categoryOptions(products: PricingProduct[]): Array<[string, string]> {
  const labels = new Map<string, string>();
  for (const { category } of products) {
    const key = categoryKey(category);
    if (!labels.has(key)) {
      labels.set(key, category?.trim().replace(/\s+/g, " ") || "Uncategorized");
    }
  }
  return [...labels].sort(
    (a, b) => Number(!a[0]) - Number(!b[0]) || a[1].localeCompare(b[1]),
  );
}

/** Matches every typed word against the name, SKU, and barcode. */
export function matchesSearch(product: PricingProduct, search: string) {
  const text =
    `${product.name} ${product.sku} ${product.barcode ?? ""}`.toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((term) => text.includes(term));
}
