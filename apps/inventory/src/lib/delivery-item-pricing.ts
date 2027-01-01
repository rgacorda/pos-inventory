import {
  type BundleFields,
  changeExternalUnitCost,
  deliveryPriceOverrides,
  PriceManual,
  TierPricingFields,
  tierPricingFromProduct,
  tierPricingPayload,
  tierQuantity,
} from "@pos/shared-utils";

export interface DeliveryItemPricing {
  sellingPrice: string;
  markupPercentage: string;
  markupFixed: string;
  packQuantity: string;
  packMarkupPercentage: string;
  packMarkupFixed: string;
  packPrice: string;
  halfPackQuantity: string;
  halfPackMarkupPercentage: string;
  halfPackMarkupFixed: string;
  halfPackPrice: string;
  bundles: BundleFields[];
}

export function emptyDeliveryItemPricing(): DeliveryItemPricing {
  return {
    sellingPrice: "",
    markupPercentage: "",
    markupFixed: "",
    packQuantity: "",
    packMarkupPercentage: "",
    packMarkupFixed: "",
    packPrice: "",
    halfPackQuantity: "",
    halfPackMarkupPercentage: "",
    halfPackMarkupFixed: "",
    halfPackPrice: "",
    bundles: [],
  };
}

export function fieldsFromDeliveryItemPricing(item: DeliveryItemPricing): TierPricingFields {
  return {
    cost: "",
    price: item.sellingPrice,
    markupPercentage: item.markupPercentage,
    markupFixed: item.markupFixed,
    packQuantity: item.packQuantity,
    packMarkupPercentage: item.packMarkupPercentage,
    packMarkupFixed: item.packMarkupFixed,
    packPrice: item.packPrice,
    halfPackQuantity: item.halfPackQuantity,
    halfPackMarkupPercentage: item.halfPackMarkupPercentage,
    halfPackMarkupFixed: item.halfPackMarkupFixed,
    halfPackPrice: item.halfPackPrice,
    bundles: item.bundles,
  };
}

export function deliveryItemPricingFromFields(fields: TierPricingFields): DeliveryItemPricing {
  return {
    sellingPrice: fields.price,
    markupPercentage: fields.markupPercentage,
    markupFixed: fields.markupFixed,
    packQuantity: fields.packQuantity,
    packMarkupPercentage: fields.packMarkupPercentage,
    packMarkupFixed: fields.packMarkupFixed,
    packPrice: fields.packPrice,
    halfPackQuantity: fields.halfPackQuantity,
    halfPackMarkupPercentage: fields.halfPackMarkupPercentage,
    halfPackMarkupFixed: fields.halfPackMarkupFixed,
    halfPackPrice: fields.halfPackPrice,
    bundles: fields.bundles,
  };
}

export function deliveryItemPricingFromProduct(
  product: Parameters<typeof tierPricingFromProduct>[0],
): DeliveryItemPricing {
  return deliveryItemPricingFromFields(tierPricingFromProduct(product));
}

export function applyDeliveryCostToPrices(
  item: DeliveryItemPricing,
  manual: PriceManual,
  unitCost: number,
) {
  const result = changeExternalUnitCost(
    fieldsFromDeliveryItemPricing(item),
    manual,
    unitCost,
  );
  return {
    pricing: deliveryItemPricingFromFields(result.fields),
    manual: result.manual,
  };
}

export type QuantityType = "UNIT" | "PACK" | "HALF_PACK";

/**
 * Pieces in one unit, pack, or half-pack, by the size on this form. That size
 * is saved on the product, so stock has to be counted with it too. 0 while the
 * size is blank.
 */
export function piecesPer(type: QuantityType, item: DeliveryItemPricing): number {
  if (type === "UNIT") return 1;
  return tierQuantity(
    fieldsFromDeliveryItemPricing(item),
    type === "PACK" ? "pack" : "halfPack",
  );
}

/**
 * Takes a change in the prices section. Another pack size gives a cost entered
 * per pack another cost per piece, so the prices that follow the cost move too.
 */
export function changeDeliveryPrices(
  item: DeliveryItemPricing & { quantityType: QuantityType; unitCost: string },
  fields: TierPricingFields,
  manual: PriceManual,
) {
  const pricing = deliveryItemPricingFromFields(fields);
  const pieces = piecesPer(item.quantityType, pricing);
  if (pieces === 0 || pieces === piecesPer(item.quantityType, item)) {
    return { pricing, manual };
  }
  return applyDeliveryCostToPrices(
    pricing,
    manual,
    (parseFloat(item.unitCost) || 0) / pieces,
  );
}

export { deliveryPriceOverrides, tierPricingPayload };
