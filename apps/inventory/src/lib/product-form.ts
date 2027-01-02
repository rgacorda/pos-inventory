import {
  type BundleFields,
  tierPricingFromProduct,
  tierPricingPayload,
} from "@pos/shared-utils";

/** Everything on the product form, as typed. */
export interface ProductFormData {
  sku: string;
  name: string;
  description: string;
  category: string;
  supplierId: string;
  price: string;
  cost: string;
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
  addonPrice: string;
  convenienceMarkupPercentage: string;
  convenienceMarkup: string;
  taxRate: string;
  stockQuantity: string;
  infiniteStock: boolean;
  isPromo: boolean;
  /** As YYYY-MM-DD, or empty. */
  promoEndsOn: string;
  lowStockThreshold: string;
  barcode: string;
  status: string;
}

export const EMPTY_PRODUCT_FORM: ProductFormData = {
  sku: "",
  name: "",
  description: "",
  category: "",
  supplierId: "",
  price: "",
  cost: "",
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
  addonPrice: "0",
  convenienceMarkupPercentage: "",
  convenienceMarkup: "0",
  taxRate: "0",
  stockQuantity: "",
  infiniteStock: false,
  isPromo: false,
  promoEndsOn: "",
  lowStockThreshold: "10",
  barcode: "",
  status: "ACTIVE",
};

export function productFormFrom(product: any): ProductFormData {
  return {
    sku: product.sku || "",
    name: product.name || "",
    description: product.description || "",
    category: product.category || "",
    supplierId: product.supplierId || product.supplier?.id || "",
    price: product.price?.toString() || "",
    cost: product.cost?.toString() || "",
    markupPercentage: product.markupPercentage?.toString() || "",
    markupFixed: product.markupFixed?.toString() || "",
    packQuantity: product.packQuantity?.toString() || "",
    packMarkupPercentage: product.packMarkupPercentage?.toString() || "",
    packMarkupFixed: product.packMarkupFixed?.toString() || "",
    packPrice: product.packPrice?.toString() || "",
    halfPackQuantity: product.halfPackQuantity?.toString() || "",
    halfPackMarkupPercentage: product.halfPackMarkupPercentage?.toString() || "",
    halfPackMarkupFixed: product.halfPackMarkupFixed?.toString() || "",
    halfPackPrice: product.halfPackPrice?.toString() || "",
    bundles: tierPricingFromProduct(product).bundles,
    addonPrice: product.addonPrice?.toString() || "0",
    convenienceMarkupPercentage: product.convenienceMarkupPercentage?.toString() || "",
    convenienceMarkup: product.convenienceMarkup?.toString() || "0",
    taxRate: product.taxRate?.toString() || "0",
    stockQuantity: product.infiniteStock ? "" : product.stockQuantity?.toString() || "",
    infiniteStock: Boolean(product.infiniteStock),
    isPromo: Boolean(product.isPromo),
    promoEndsOn: product.promoEndsOn || "",
    lowStockThreshold: product.lowStockThreshold?.toString() || "10",
    barcode: product.barcode || "",
    status: product.status || "ACTIVE",
  };
}

/** The categories in use, to choose from. */
export function productCategories(
  products: Array<{ category?: string | null }>,
): string[] {
  const names = products.flatMap(({ category }) =>
    category?.trim() ? [category] : [],
  );
  return [...new Set(names)].sort();
}

/** What is sent to save the form. Only an admin sets unlimited stock. */
export function productPayload(
  formData: ProductFormData,
  { editing, canEditStock }: { editing: boolean; canEditStock: boolean },
) {
  const payload: Record<string, unknown> = {
    sku: formData.sku,
    name: formData.name,
    description: formData.description.trim() || null,
    category: formData.category.trim() || null,
    supplierId: formData.supplierId || null,
    barcode: formData.barcode.trim() || null,
    status: formData.status,
    price: parseFloat(formData.price),
    cost: parseFloat(formData.cost),
    markupPercentage: formData.markupPercentage ? parseFloat(formData.markupPercentage) : null,
    markupFixed: formData.markupFixed ? parseFloat(formData.markupFixed) : null,
    packQuantity: formData.packQuantity ? parseInt(formData.packQuantity, 10) : null,
    packMarkupPercentage: formData.packMarkupPercentage ? parseFloat(formData.packMarkupPercentage) : null,
    packMarkupFixed: formData.packMarkupFixed ? parseFloat(formData.packMarkupFixed) : null,
    packPrice: formData.packPrice ? parseFloat(formData.packPrice) : null,
    halfPackQuantity: formData.halfPackQuantity ? parseInt(formData.halfPackQuantity, 10) : null,
    halfPackMarkupPercentage: formData.halfPackMarkupPercentage ? parseFloat(formData.halfPackMarkupPercentage) : null,
    halfPackMarkupFixed: formData.halfPackMarkupFixed ? parseFloat(formData.halfPackMarkupFixed) : null,
    halfPackPrice: formData.halfPackPrice ? parseFloat(formData.halfPackPrice) : null,
    bundles: tierPricingPayload(formData).bundles,
    addonPrice: formData.addonPrice ? parseFloat(formData.addonPrice) : 0,
    convenienceMarkupPercentage: formData.convenienceMarkupPercentage ? parseFloat(formData.convenienceMarkupPercentage) : null,
    convenienceMarkup: formData.convenienceMarkup ? parseFloat(formData.convenienceMarkup) : 0,
    taxRate: parseFloat(formData.taxRate),
    isPromo: formData.isPromo,
    promoEndsOn: (formData.isPromo && formData.promoEndsOn) || null,
    lowStockThreshold: formData.lowStockThreshold === "" ? null : parseInt(formData.lowStockThreshold, 10),
  };
  if (canEditStock) {
    payload.infiniteStock = formData.infiniteStock;
    // Edits never send stock. The number on the form is the quantity from
    // when the dialog opened, and writing it back would erase sales and
    // deliveries since then. New products still send their starting quantity.
    if (!editing && !formData.infiniteStock) {
      const nextStock =
        formData.stockQuantity === "" ? 0 : parseInt(formData.stockQuantity, 10);
      if (Number.isFinite(nextStock)) {
        payload.stockQuantity = nextStock;
      }
    }
  } else if (!editing) {
    payload.stockQuantity =
      formData.stockQuantity === "" ? 0 : parseInt(formData.stockQuantity, 10);
  }
  return payload;
}
