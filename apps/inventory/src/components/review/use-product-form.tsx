"use client";

import { useState } from "react";
import { ProductFormDialog } from "@/components/product-form-dialog";
import { apiClient } from "@/lib/api-client";
import { productCategories } from "@/lib/product-form";
import { ERROR_MESSAGES, showErrorFromException } from "@/lib/toast-utils";

/**
 * The full product form over a list in Review. Place `productForm` next to the
 * list. The tabs that list products are only for admins, who may also change
 * unlimited stock.
 */
export function useProductForm(onSaved: (productId: string) => void) {
  const [product, setProduct] = useState<{ id: string } | null>(null);
  /** The product whose form is being loaded. */
  const [opening, setOpening] = useState<string | null>(null);
  const [categories, setCategories] = useState<string[]>([]);
  const [suppliers, setSuppliers] = useState<
    Array<{ id: string; name: string }>
  >([]);

  async function loadSuppliers() {
    setSuppliers(await apiClient.getSuppliers());
  }

  /** Read again, so the form never starts from an old price. */
  async function openProduct(id: string) {
    if (opening) return;
    setOpening(id);
    try {
      const [loaded, products] = await Promise.all([
        apiClient.getProduct(id),
        apiClient.getProducts(),
        loadSuppliers(),
      ]);
      setCategories(productCategories(products));
      setProduct(loaded);
    } catch (error) {
      showErrorFromException(error, ERROR_MESSAGES.LOAD_FAILED("product"));
    } finally {
      setOpening(null);
    }
  }

  return {
    openProduct,
    opening,
    productForm: (
      <ProductFormDialog
        product={product}
        categories={categories}
        suppliers={suppliers}
        canEditStock
        onClose={() => setProduct(null)}
        onSaved={() => product && onSaved(product.id)}
        onSuppliersChanged={loadSuppliers}
      />
    ),
  };
}
