"use client";

import { useState, type FormEvent } from "react";
import { format } from "date-fns";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import {
  pricingProblem,
  KEEP_SAVED_PRICES,
  type PriceManual,
} from "@pos/shared-utils";
import { CreateSupplierDialog } from "@/components/create-supplier-dialog";
import { TierMarkupSection } from "@/components/pricing/tier-markup-section";
import { PromoFields } from "@/components/promo-fields";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiClient } from "@/lib/api-client";
import { visibleEditHistory } from "@/lib/edit-history";
import { loadedPricing } from "@/lib/loaded-pricing";
import { productFormFrom, productPayload } from "@/lib/product-form";
import {
  ERROR_MESSAGES,
  showErrorFromException,
  showSuccessToast,
  SUCCESS_MESSAGES,
} from "@/lib/toast-utils";
import { cn } from "@/lib/utils";

interface EditEntry {
  editedAt: string;
  editedByName?: string;
  changes?: Array<{ label: string; from: string; to: string }>;
}

interface ProductFormDialogProps {
  /** The product to edit, as loaded from the server. Null when closed. */
  product: any | null;
  categories: string[];
  /** Loaded before the dialog opens, or the chosen supplier is not shown. */
  suppliers: Array<{ id: string; name: string }>;
  canEditStock: boolean;
  onClose: () => void;
  onSaved: () => void;
  onSuppliersChanged: () => Promise<void>;
}

/**
 * Every field of a product. The smaller ProductEditDialog is only for its
 * name, cost, and prices.
 */
export function ProductFormDialog(props: ProductFormDialogProps) {
  const { product, onClose } = props;
  return (
    <Dialog open={!!product} onOpenChange={(open) => !open && onClose()}>
      {product ? <ProductForm key={product.id} {...props} /> : null}
    </Dialog>
  );
}

function ProductForm({
  product,
  categories,
  suppliers,
  canEditStock,
  onClose,
  onSaved,
  onSuppliersChanged,
}: ProductFormDialogProps) {
  const [form, setForm] = useState(() => productFormFrom(product));
  const [manual, setManual] = useState<PriceManual>(KEEP_SAVED_PRICES);
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [addingSupplier, setAddingSupplier] = useState(false);
  const [saving, setSaving] = useState(false);
  const edits = visibleEditHistory<EditEntry>(
    product.editHistory,
    product.editHistoryDismissedAt,
  );
  const pricingError = pricingProblem(form);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (pricingError) {
      showErrorFromException(new Error(pricingError), "Pricing");
      return;
    }
    setSaving(true);

    try {
      await apiClient.updateProduct(product.id, {
        ...productPayload(form, { editing: true, canEditStock }),
        expected: loadedPricing(product),
      });
      showSuccessToast(SUCCESS_MESSAGES.UPDATED("Product"));
      onClose();
      onSaved();
    } catch (error) {
      showErrorFromException(error, ERROR_MESSAGES.UPDATE_FAILED("product"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DialogContent className="!max-w-4xl max-h-[90vh] !overflow-hidden">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            Edit Product
            {edits.length > 0 && <Badge variant="outline">Edited</Badge>}
          </DialogTitle>
          <DialogDescription>Update product information</DialogDescription>
        </DialogHeader>
        {edits.length > 0 && (
          <div
            className="shrink-0 space-y-2 overflow-y-auto rounded-md border bg-amber-50 p-3 text-sm leading-5"
            style={{ flexShrink: 0, maxHeight: "50vh", minHeight: "12rem" }}
          >
            <p className="text-muted-foreground">
              {edits.length} {edits.length === 1 ? "edit" : "edits"}
            </p>
            {[...edits].reverse().map((entry, index) => (
              <div key={`${entry.editedAt}-${index}`}>
                <p className="font-medium">
                  {entry.editedByName || "Unknown user"}
                  {" · "}
                  {format(new Date(entry.editedAt), "MMM d, yyyy h:mm a")}
                </p>
                {(entry.changes || []).map((change) => (
                  <p key={`${entry.editedAt}-${change.label}`}>
                    <span className="font-medium">{change.label}</span>
                    {" "}
                    {change.from}
                    {" → "}
                    {change.to}
                  </p>
                ))}
              </div>
            ))}
          </div>
        )}
        <form onSubmit={handleSubmit} className="min-h-0 flex-1 overflow-y-auto">
          <div className="grid gap-4 py-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="edit-sku">SKU *</Label>
                <Input
                  id="edit-sku"
                  value={form.sku}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      sku: e.target.value,
                    })
                  }
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-barcode">Barcode</Label>
                <Input
                  id="edit-barcode"
                  value={form.barcode}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      barcode: e.target.value,
                    })
                  }
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="edit-name">Product Name *</Label>
              <Input
                id="edit-name"
                value={form.name}
                onChange={(e) =>
                  setForm({
                    ...form,
                    name: e.target.value,
                  })
                }
                required
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="edit-description">Description</Label>
              <Input
                id="edit-description"
                value={form.description}
                onChange={(e) =>
                  setForm({
                    ...form,
                    description: e.target.value,
                  })
                }
              />
            </div>

            <div className="space-y-2">
              <Label>Category</Label>
              <Popover open={categoryOpen} onOpenChange={setCategoryOpen}>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    role="combobox"
                    aria-expanded={categoryOpen}
                    className="w-full justify-between"
                  >
                    {form.category || "Select or add category..."}
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="p-0" style={{ width: 'var(--radix-popover-trigger-width)' }}>
                  <Command>
                    <CommandInput 
                      placeholder="Search or type new category..." 
                      value={form.category}
                      onValueChange={(value) => setForm({ ...form, category: value })}
                    />
                    <CommandList>
                      <CommandEmpty>
                        <div className="p-2 text-sm">
                          Press Enter to add &quot;{form.category}&quot;
                        </div>
                      </CommandEmpty>
                      <CommandGroup>
                        {categories.map((cat) => (
                          <CommandItem
                            key={cat}
                            value={cat}
                            onSelect={(currentValue) => {
                              setForm({ ...form, category: currentValue });
                              setCategoryOpen(false);
                            }}
                          >
                            <Check
                              className={cn(
                                "mr-2 h-4 w-4",
                                form.category === cat ? "opacity-100" : "opacity-0"
                              )}
                            />
                            {cat}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
              {categories.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  Existing: {categories.join(", ")}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>Supplier</Label>
              <div className="flex gap-2">
                <Select
                  value={form.supplierId || "NONE"}
                  onValueChange={(value) =>
                    setForm({
                      ...form,
                      supplierId: value === "NONE" ? "" : value,
                    })
                  }
                >
                  <SelectTrigger className="flex-1">
                    <SelectValue placeholder="Select a supplier (optional)" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NONE">No supplier</SelectItem>
                    {suppliers.map((supplier) => (
                      <SelectItem key={supplier.id} value={supplier.id}>
                        {supplier.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => setAddingSupplier(true)}
                  title="Add new supplier"
                >
                  <Plus className="h-4 w-4" />
                </Button>
              </div>
            </div>

            <TierMarkupSection
              idPrefix="edit-product"
              fields={form}
              manual={manual}
              showCostInput
              costRequired
              priceRequired
              onChange={(fields, nextManual) => {
                setManual(nextManual);
                setForm((current) => ({ ...current, ...fields }));
              }}
            />

            {/* Convenience Markup Section */}
            <div className="border-t pt-4 mt-4">
              <h4 className="text-sm font-semibold mb-3 text-gray-700">Convenience Store Markup (Optional)</h4>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="edit-convenienceMarkupPercentage">Convenience Markup (%)</Label>
                  <Input
                    id="edit-convenienceMarkupPercentage"
                    type="number"
                    step="0.01"
                    value={form.convenienceMarkupPercentage}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        convenienceMarkupPercentage: e.target.value,
                      })
                    }
                    placeholder="5"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-convenienceMarkup">Fixed Convenience Markup (₱)</Label>
                  <Input
                    id="edit-convenienceMarkup"
                    type="number"
                    step="0.01"
                    value={form.convenienceMarkup}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        convenienceMarkup: e.target.value,
                      })
                    }
                    placeholder="2.00"
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground mt-2">
                Optional convenience store markup. Cashier can choose to add this when scanning the product.
              </p>
            </div>

            {/* Add-on Price Section */}
            <div className="border-t pt-4 mt-4">
              <div className="space-y-2">
                <Label htmlFor="edit-addonPrice">
                  Add-on Price (Refrigeration Fee)
                </Label>
                <Input
                  id="edit-addonPrice"
                  type="number"
                  step="0.01"
                  value={form.addonPrice}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      addonPrice: e.target.value,
                    })
                  }
                  placeholder="5.00"
                />
                <p className="text-xs text-muted-foreground">
                  Optional fee for refrigeration, cooling, etc. Cashier can choose to add this when scanning the product.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="edit-stockQuantity">
                  Stock Quantity
                </Label>
                <Input
                  id="edit-stockQuantity"
                  type="number"
                  value={form.infiniteStock ? "" : form.stockQuantity}
                  placeholder={form.infiniteStock ? "Unlimited" : undefined}
                  disabled
                  readOnly
                />
                {!form.infiniteStock && (
                  <p className="text-xs text-muted-foreground">
                    Shown for reference. Saving this product does not change stock. Sales, deliveries, and variance counts update the quantity.
                  </p>
                )}
                {!canEditStock && form.infiniteStock && (
                  <p className="text-xs text-muted-foreground">
                    Unlimited stock. Only an admin can turn this off.
                  </p>
                )}
                {canEditStock && !form.infiniteStock && product.infiniteStock && (
                  <p className="text-xs text-muted-foreground">
                    Turning this off keeps the quantity already stored. Use variance to set what is on the shelf.
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-lowStockThreshold">
                  Low Stock Alert
                </Label>
                <Input
                  id="edit-lowStockThreshold"
                  type="number"
                  value={form.lowStockThreshold}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      lowStockThreshold: e.target.value,
                    })
                  }
                  disabled={form.infiniteStock}
                />
              </div>
            </div>
            {canEditStock && (
              <div className="flex items-start gap-2">
                <Checkbox
                  id="edit-infiniteStock"
                  checked={form.infiniteStock}
                  onCheckedChange={(checked) =>
                    setForm({ ...form, infiniteStock: checked === true })
                  }
                />
                <div>
                  <Label htmlFor="edit-infiniteStock">Unlimited stock</Label>
                  <p className="text-xs text-muted-foreground">
                    This product has no quantity. Sales, deliveries, returns, voids, and exchanges will not change its stock.
                  </p>
                </div>
              </div>
            )}
            <PromoFields
              idPrefix="edit-"
              form={form}
              onChange={(fields) => setForm({ ...form, ...fields })}
            />

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="edit-taxRate">Tax Rate</Label>
                <Input
                  id="edit-taxRate"
                  type="number"
                  step="0.01"
                  value={form.taxRate}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      taxRate: e.target.value,
                    })
                  }
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-status">Status</Label>
                <Select
                  value={form.status}
                  onValueChange={(value) =>
                    setForm({
                      ...form,
                      status: value,
                    })
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ACTIVE">Active</SelectItem>
                    <SelectItem value="INACTIVE">Inactive</SelectItem>
                    <SelectItem value="OUT_OF_STOCK">
                      Out of Stock
                    </SelectItem>
                    <SelectItem value="DISCONTINUED">
                      Discontinued
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !!pricingError}>
              {saving ? "Updating..." : "Update Product"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
      <CreateSupplierDialog
        open={addingSupplier}
        onOpenChange={setAddingSupplier}
        onCreated={async (supplierId) => {
          await onSuppliersChanged();
          setForm((current) => ({ ...current, supplierId }));
        }}
      />
    </>
  );
}
