/**
 * The cost and prices a product form was opened with. The server refuses the
 * save when one of them changed since, so an old form cannot undo it.
 */
export function loadedPricing(product: Record<string, unknown>) {
  const amount = (value: unknown) =>
    value == null || value === "" ? null : Number(value);
  return {
    cost: amount(product.cost),
    price: amount(product.price),
    packPrice: amount(product.packPrice),
    halfPackPrice: amount(product.halfPackPrice),
    bundles: product.bundles,
  };
}
