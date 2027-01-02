"use client";

import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  TableArea,
  TableLoading,
  TablePager,
  usePagedRows,
} from "@/components/table-area";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { apiClient } from "@/lib/api-client";
import {
  EMPTY_PRODUCT_FORM,
  productCategories,
  productPayload,
} from "@/lib/product-form";
import { visibleEditHistory } from "@/lib/edit-history";
import { Plus, Edit, Trash2, Search, Package, AlertTriangle, Check, ChevronsUpDown, ArrowUpDown, ArrowUp, ArrowDown, SlidersHorizontal } from "lucide-react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { CreateSupplierDialog } from "@/components/create-supplier-dialog";
import { TierMarkupSection } from "@/components/pricing/tier-markup-section";
import { ProductFormDialog } from "@/components/product-form-dialog";
import { PromoBadge, PromoLastDay } from "@/components/promo-fields";
import {
  bundleLabel,
  formatStockQuantity,
  isUnlimitedStock,
  PriceManual,
  pricingProblem,
  soldBundles,
  TierPricingFields,
  TRACK_COST,
} from "@pos/shared-utils";
import { 
  showSuccessToast, 
  showErrorFromException,
  SUCCESS_MESSAGES,
  ERROR_MESSAGES 
} from "@/lib/toast-utils";

const PRODUCTS_PER_PAGE = 20;

const PRODUCT_TABLE_COLUMNS: { id: string; label: string }[] = [
  { id: "name", label: "Product" },
  { id: "sku", label: "SKU" },
  { id: "category", label: "Category" },
  { id: "supplier", label: "Supplier" },
  { id: "cost", label: "Cost" },
  { id: "markupPercentage", label: "Markup %" },
  { id: "markupFixed", label: "Fixed ₱" },
  { id: "price", label: "Selling Price" },
  { id: "packPrice", label: "Pack / Half-Pack / Bundles" },
  { id: "packsAvailable", label: "Packs Sellable" },
  { id: "profit", label: "Profit" },
  { id: "stockQuantity", label: "Stock" },
  { id: "status", label: "Status" },
];

const DEFAULT_HIDDEN_PRODUCT_COLUMNS = ["markupPercentage", "markupFixed", "sku", "category"];

const PRODUCT_TABLE_COLUMNS_STORAGE_KEY = "products-table-hidden-columns";

export default function ProductsPage() {
  const [products, setProducts] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [editingProduct, setEditingProduct] = useState<any>(null);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [isCreateSupplierDialogOpen, setIsCreateSupplierDialogOpen] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<any>(null);
  const [openCategoryCombobox, setOpenCategoryCombobox] = useState(false);
  const [sortColumn, setSortColumn] = useState<string | null>(null);
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(
    new Set(DEFAULT_HIDDEN_PRODUCT_COLUMNS)
  );
  const [formData, setFormData] = useState(EMPTY_PRODUCT_FORM);
  const [priceManual, setPriceManual] = useState<PriceManual>(TRACK_COST);
  const [isSaving, setIsSaving] = useState(false);
  const [canEditStock, setCanEditStock] = useState(false);
  const [canDeleteProduct, setCanDeleteProduct] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem("user");
      const user = raw ? JSON.parse(raw) : null;
      const isAdmin = user?.role === "ADMIN";
      setCanEditStock(isAdmin);
      setCanDeleteProduct(isAdmin);
    } catch {
      setCanEditStock(false);
      setCanDeleteProduct(false);
    }
  }, []);

  useEffect(() => {
    loadProducts();
    loadSuppliers();
  }, []);

  // Restore any previously saved column visibility preference, falling back
  // to the defaults (markup %, fixed markup, SKU, and category hidden).
  useEffect(() => {
    try {
      const stored = localStorage.getItem(PRODUCT_TABLE_COLUMNS_STORAGE_KEY);
      if (stored) {
        setHiddenColumns(new Set(JSON.parse(stored)));
      }
    } catch {
      // Ignore malformed/unavailable storage and keep the defaults.
    }
  }, []);

  const isColumnVisible = (columnId: string) => !hiddenColumns.has(columnId);

  const toggleColumn = (columnId: string) => {
    setHiddenColumns((prev) => {
      const next = new Set(prev);
      if (next.has(columnId)) {
        next.delete(columnId);
      } else {
        next.add(columnId);
      }
      try {
        localStorage.setItem(PRODUCT_TABLE_COLUMNS_STORAGE_KEY, JSON.stringify(Array.from(next)));
      } catch {
        // Ignore storage errors (e.g. private browsing mode).
      }
      return next;
    });
  };

  const loadProducts = async () => {
    try {
      const data = await apiClient.getProducts();
      setProducts(data);
    } catch (error) {
      showErrorFromException(error, ERROR_MESSAGES.LOAD_FAILED("products"));
    } finally {
      setLoading(false);
    }
  };

  const loadSuppliers = async () => {
    try {
      const data = await apiClient.getSuppliers();
      setSuppliers(data);
    } catch (error) {
      showErrorFromException(error, ERROR_MESSAGES.LOAD_FAILED("suppliers"));
    }
  };

  const applyPricingChange = (
    fields: TierPricingFields,
    manual: PriceManual,
  ) => {
    setPriceManual(manual);
    setFormData((prev) => ({ ...prev, ...fields }));
  };

  const resetForm = () => {
    setPriceManual(TRACK_COST);
    setFormData(EMPTY_PRODUCT_FORM);
  };

  const handleAddProduct = (isPromo: boolean) => {
    setPriceManual(TRACK_COST);
    setFormData({ ...EMPTY_PRODUCT_FORM, isPromo });
    setShowAddDialog(true);
  };

  const handleDeleteProduct = (product: any) => {
    if (!canDeleteProduct) return;
    setSelectedProduct(product);
    setShowDeleteDialog(true);
  };

  const pricingError = pricingProblem(formData);

  const handleSubmitAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const profitError = pricingProblem(formData);
    if (profitError) {
      showErrorFromException(new Error(profitError), "Pricing");
      return;
    }
    setIsSaving(true);

    try {
      await apiClient.createProduct(
        productPayload(formData, { editing: false, canEditStock }),
      );
      showSuccessToast(SUCCESS_MESSAGES.CREATED("Product"));
      setShowAddDialog(false);
      resetForm();
      loadProducts();
    } catch (error: any) {
      showErrorFromException(error, ERROR_MESSAGES.CREATE_FAILED("product"));
    } finally {
      setIsSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!canDeleteProduct) return;
    try {
      await apiClient.deleteProduct(selectedProduct.id);
      showSuccessToast("Product archived");
      setShowDeleteDialog(false);
      setSelectedProduct(null);
      loadProducts();
    } catch (error: any) {
      showErrorFromException(error, ERROR_MESSAGES.DELETE_FAILED("product"));
    }
  };

  // The list follows the search a moment later, so typing never waits for it.
  const shownSearch = useDeferredValue(searchQuery);

  // Split search query into individual terms for multi-word search
  const filteredProducts = useMemo(() => {
    const searchTerms = shownSearch.toLowerCase().trim().split(/\s+/).filter(term => term.length > 0);
    return products.filter((p) => {
      if (searchTerms.length === 0) return true;

      // Check if ALL search terms are present in any of the product fields
      return searchTerms.every(term =>
        p.name?.toLowerCase().includes(term) ||
        p.sku?.toLowerCase().includes(term) ||
        p.category?.toLowerCase().includes(term) ||
        p.description?.toLowerCase().includes(term) ||
        p.barcode?.toLowerCase().includes(term) ||
        p.supplier?.name?.toLowerCase().includes(term)
      );
    });
  }, [products, shownSearch]);

  // Handle sorting
  const handleSort = (column: string) => {
    if (sortColumn === column) {
      // Toggle direction if same column
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      // New column, default to ascending
      setSortColumn(column);
      setSortDirection('asc');
    }
  };

  const sortedProducts = useMemo(() => {
    if (!sortColumn) return filteredProducts;
    return [...filteredProducts].sort((a, b) => {
      let aValue = a[sortColumn];
      let bValue = b[sortColumn];

      // Handle special cases
      if (sortColumn === 'profit') {
        aValue = (Number(a.price) || 0) - (Number(a.cost) || 0);
        bValue = (Number(b.price) || 0) - (Number(b.cost) || 0);
      }

      if (sortColumn === 'supplier') {
        aValue = a.supplier?.name || '';
        bValue = b.supplier?.name || '';
      }

      if (sortColumn === 'stockQuantity') {
        aValue = isUnlimitedStock(a) ? Number.POSITIVE_INFINITY : Number(a.stockQuantity) || 0;
        bValue = isUnlimitedStock(b) ? Number.POSITIVE_INFINITY : Number(b.stockQuantity) || 0;
      }

      if (sortColumn === 'packsAvailable') {
        aValue = !a.packQuantity
          ? -1
          : isUnlimitedStock(a)
            ? Number.POSITIVE_INFINITY
            : Math.floor((Number(a.stockQuantity) || 0) / Number(a.packQuantity));
        bValue = !b.packQuantity
          ? -1
          : isUnlimitedStock(b)
            ? Number.POSITIVE_INFINITY
            : Math.floor((Number(b.stockQuantity) || 0) / Number(b.packQuantity));
      }

      // Handle null/undefined
      if (aValue == null) aValue = '';
      if (bValue == null) bValue = '';

      // Convert to numbers if numeric
      if (typeof aValue === 'number' || !isNaN(Number(aValue))) {
        aValue = Number(aValue);
        bValue = Number(bValue);
      } else {
        // Convert to lowercase for string comparison
        aValue = String(aValue).toLowerCase();
        bValue = String(bValue).toLowerCase();
      }

      if (aValue < bValue) return sortDirection === 'asc' ? -1 : 1;
      if (aValue > bValue) return sortDirection === 'asc' ? 1 : -1;
      return 0;
    });
  }, [filteredProducts, sortColumn, sortDirection]);

  // Render sort icon
  const SortIcon = ({ column }: { column: string }) => {
    if (sortColumn !== column) {
      return <ArrowUpDown className="h-3 w-3 ml-1 opacity-50" />;
    }
    return sortDirection === 'asc' ? (
      <ArrowUp className="h-3 w-3 ml-1" />
    ) : (
      <ArrowDown className="h-3 w-3 ml-1" />
    );
  };

  // Unlimited products have no quantity, so they are never low stock.
  const lowStockProducts = products.filter(
    (p) => !isUnlimitedStock(p) && p.stockQuantity <= (p.lowStockThreshold ?? 10)
  );

  const productPages = usePagedRows(
    sortedProducts,
    PRODUCTS_PER_PAGE,
    `${shownSearch}|${sortColumn}|${sortDirection}`,
  );
  const lowStockPages = usePagedRows(lowStockProducts, PRODUCTS_PER_PAGE);

  const uniqueCategories = productCategories(products);

  return (
    <div className="px-4 lg:px-6 space-y-6">
      {/* Product Inventory Card */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>Product Inventory</CardTitle>
              <CardDescription>
                View and manage all products in your store
              </CardDescription>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => handleAddProduct(true)}>
                <Plus className="mr-2 h-4 w-4" />
                Add Promo Product
              </Button>
              <Button onClick={() => handleAddProduct(false)}>
                <Plus className="mr-2 h-4 w-4" />
                Add Product
              </Button>
            </div>
          </div>
          <div className="flex items-center gap-4 pt-4">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                type="search"
                placeholder="Search products..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-8"
              />
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">
                  <SlidersHorizontal className="mr-2 h-4 w-4" />
                  Columns
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel>Toggle columns</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {PRODUCT_TABLE_COLUMNS.map((column) => (
                  <DropdownMenuCheckboxItem
                    key={column.id}
                    checked={isColumnVisible(column.id)}
                    onCheckedChange={() => toggleColumn(column.id)}
                    onSelect={(e) => e.preventDefault()}
                  >
                    {column.label}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </CardHeader>
        <CardContent>
          <TableArea {...productPages.area}>
            {loading ? (
              <TableLoading label="Loading products..." />
            ) : filteredProducts.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12">
                <Package className="h-12 w-12 text-muted-foreground mb-4" />
                <div className="text-muted-foreground">No products found</div>
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    {isColumnVisible('name') && (
                      <TableHead 
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => handleSort('name')}
                      >
                        <div className="flex items-center">
                          Product
                          <SortIcon column="name" />
                        </div>
                      </TableHead>
                    )}
                    {isColumnVisible('sku') && (
                      <TableHead 
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => handleSort('sku')}
                      >
                        <div className="flex items-center">
                          SKU
                          <SortIcon column="sku" />
                        </div>
                      </TableHead>
                    )}
                    {isColumnVisible('category') && (
                      <TableHead 
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => handleSort('category')}
                      >
                        <div className="flex items-center">
                          Category
                          <SortIcon column="category" />
                        </div>
                      </TableHead>
                    )}
                    {isColumnVisible('supplier') && (
                      <TableHead 
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => handleSort('supplier')}
                      >
                        <div className="flex items-center">
                          Supplier
                          <SortIcon column="supplier" />
                        </div>
                      </TableHead>
                    )}
                    {isColumnVisible('cost') && (
                      <TableHead 
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => handleSort('cost')}
                      >
                        <div className="flex items-center">
                          Cost
                          <SortIcon column="cost" />
                        </div>
                      </TableHead>
                    )}
                    {isColumnVisible('markupPercentage') && (
                      <TableHead 
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => handleSort('markupPercentage')}
                      >
                        <div className="flex items-center">
                          Markup %
                          <SortIcon column="markupPercentage" />
                        </div>
                      </TableHead>
                    )}
                    {isColumnVisible('markupFixed') && (
                      <TableHead 
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => handleSort('markupFixed')}
                      >
                        <div className="flex items-center">
                          Fixed ₱
                          <SortIcon column="markupFixed" />
                        </div>
                      </TableHead>
                    )}
                    {isColumnVisible('price') && (
                      <TableHead 
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => handleSort('price')}
                      >
                        <div className="flex items-center">
                          Selling Price
                          <SortIcon column="price" />
                        </div>
                      </TableHead>
                    )}
                    {isColumnVisible('packPrice') && (
                      <TableHead 
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => handleSort('packPrice')}
                      >
                        <div className="flex items-center">
                          Pack / Half-Pack
                          <SortIcon column="packPrice" />
                        </div>
                      </TableHead>
                    )}
                    {isColumnVisible('packsAvailable') && (
                      <TableHead 
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => handleSort('packsAvailable')}
                      >
                        <div className="flex items-center">
                          Packs Sellable
                          <SortIcon column="packsAvailable" />
                        </div>
                      </TableHead>
                    )}
                    {isColumnVisible('profit') && (
                      <TableHead 
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => handleSort('profit')}
                      >
                        <div className="flex items-center">
                          Profit
                          <SortIcon column="profit" />
                        </div>
                      </TableHead>
                    )}
                    {isColumnVisible('stockQuantity') && (
                      <TableHead 
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => handleSort('stockQuantity')}
                      >
                        <div className="flex items-center">
                          Stock
                          <SortIcon column="stockQuantity" />
                        </div>
                      </TableHead>
                    )}
                    {isColumnVisible('status') && (
                      <TableHead 
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => handleSort('status')}
                      >
                        <div className="flex items-center">
                          Status
                          <SortIcon column="status" />
                        </div>
                      </TableHead>
                    )}
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {productPages.pageRows.map((product) => {
                    const cost = Number(product.cost) || 0;
                    const sellingPrice = Number(product.price) || 0;
                    const profit = sellingPrice - cost;
                    
                    return (
                    <TableRow key={product.id}>
                      {isColumnVisible('name') && (
                        <TableCell className="font-medium">
                          {product.name}
                          <PromoBadge product={product} />
                          {visibleEditHistory(
                            product.editHistory,
                            product.editHistoryDismissedAt,
                          ).length > 0 && (
                            <Badge variant="outline" className="ml-2">
                              Edited
                            </Badge>
                          )}
                        </TableCell>
                      )}
                      {isColumnVisible('sku') && (
                        <TableCell className="font-mono text-sm">
                          {product.sku}
                        </TableCell>
                      )}
                      {isColumnVisible('category') && (
                        <TableCell>{product.category || "N/A"}</TableCell>
                      )}
                      {isColumnVisible('supplier') && (
                        <TableCell>
                          {product.supplier?.name || (
                            <span className="text-gray-400">—</span>
                          )}
                        </TableCell>
                      )}
                      {isColumnVisible('cost') && (
                        <TableCell className="font-medium">
                          ₱{cost.toFixed(2)}
                        </TableCell>
                      )}
                      {isColumnVisible('markupPercentage') && (
                        <TableCell>
                          {product.markupPercentage ? `${Number(product.markupPercentage).toFixed(2)}%` : "-"}
                        </TableCell>
                      )}
                      {isColumnVisible('markupFixed') && (
                        <TableCell>
                          {product.markupFixed ? `₱${Number(product.markupFixed).toFixed(2)}` : "-"}
                        </TableCell>
                      )}
                      {isColumnVisible('price') && (
                        <TableCell className="font-semibold text-green-600">
                          ₱{sellingPrice.toFixed(2)}
                        </TableCell>
                      )}
                      {isColumnVisible('packPrice') && (
                        <TableCell>
                          {product.packPrice || product.halfPackPrice || product.bundles?.length ? (
                            <div className="text-sm space-y-1">
                              {product.packPrice && product.packQuantity && (
                                <div>
                                  <div className="font-medium text-blue-600">
                                    ₱{Number(product.packPrice).toFixed(2)}
                                  </div>
                                  <div className="text-xs text-gray-500">
                                    Pack · {product.packQuantity} pcs
                                  </div>
                                </div>
                              )}
                              {product.halfPackPrice && product.halfPackQuantity && (
                                <div>
                                  <div className="font-medium text-indigo-600">
                                    ₱{Number(product.halfPackPrice).toFixed(2)}
                                  </div>
                                  <div className="text-xs text-gray-500">
                                    Half · {product.halfPackQuantity} pcs
                                  </div>
                                </div>
                              )}
                              {soldBundles(product.bundles).map((bundle) => (
                                <div key={bundle.quantity}>
                                  <div className="font-medium text-violet-600">
                                    ₱{bundle.price.toFixed(2)}
                                  </div>
                                  <div className="text-xs text-gray-500">
                                    {bundleLabel(bundle.quantity)}
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <span className="text-gray-400">-</span>
                          )}
                        </TableCell>
                      )}
                      {isColumnVisible('packsAvailable') && (
                        <TableCell>
                          {isUnlimitedStock(product) && product.packQuantity ? (
                            <span className="font-medium text-blue-600">Unlimited</span>
                          ) : product.packQuantity ? (
                            (() => {
                              const packsSellable = Math.floor(
                                (Number(product.stockQuantity) || 0) / Number(product.packQuantity)
                              );
                              return (
                                <span
                                  className={`font-medium ${
                                    packsSellable > 0 ? "text-blue-600" : "text-red-600"
                                  }`}
                                >
                                  {packsSellable} pack{packsSellable === 1 ? "" : "s"}
                                </span>
                              );
                            })()
                          ) : (
                            <span className="text-gray-400">-</span>
                          )}
                        </TableCell>
                      )}
                      {isColumnVisible('profit') && (
                        <TableCell className={`font-medium ${
                          profit > 0 ? "text-green-600" : profit < 0 ? "text-red-600" : "text-gray-600"
                        }`}>
                          ₱{profit.toFixed(2)}
                        </TableCell>
                      )}
                      {isColumnVisible('stockQuantity') && (
                        <TableCell>
                          <span
                            className={`font-medium ${
                              isUnlimitedStock(product) || product.stockQuantity > 10
                                ? "text-green-600"
                                : product.stockQuantity > 0
                                  ? "text-yellow-600"
                                  : "text-red-600"
                            }`}
                          >
                            {formatStockQuantity(product)}
                          </span>
                        </TableCell>
                      )}
                      {isColumnVisible('status') && (
                        <TableCell>
                          <Badge
                            variant={
                              product.status === "ACTIVE"
                                ? "default"
                                : "secondary"
                            }
                          >
                            {product.status}
                          </Badge>
                        </TableCell>
                      )}
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-2">
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => setEditingProduct(product)}
                          >
                            <Edit className="h-4 w-4" />
                          </Button>
                          {canDeleteProduct && (
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => handleDeleteProduct(product)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );})}
                </TableBody>
              </Table>
            )}
          </TableArea>
          <TablePager {...productPages.pager} noun="products" />
        </CardContent>
      </Card>

      {/* Low Stock Alert Card */}
      {lowStockProducts.length > 0 && (
        <Card className="border-amber-200 bg-amber-50/50">
          <CardHeader>
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-600" />
              <div>
                <CardTitle className="text-amber-900">Low Stock Alert</CardTitle>
                <CardDescription className="text-amber-700">
                  {lowStockProducts.length} product{lowStockProducts.length !== 1 ? 's' : ''} running low on stock
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <TableArea
              {...lowStockPages.area}
              className="[&_[data-slot=table-header]]:bg-amber-50"
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead>SKU</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead>Current Stock</TableHead>
                    <TableHead>Threshold</TableHead>
                    <TableHead>Selling Price</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lowStockPages.pageRows.map((product) => (
                    <TableRow key={product.id}>
                      <TableCell className="font-medium">
                        {product.name}
                      </TableCell>
                      <TableCell className="font-mono text-sm">
                        {product.sku}
                      </TableCell>
                      <TableCell>{product.category || "N/A"}</TableCell>
                      <TableCell>
                        <span className={`font-semibold ${
                          product.stockQuantity === 0 
                            ? "text-red-600" 
                            : "text-amber-600"
                        }`}>
                          {product.stockQuantity}
                        </span>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {product.lowStockThreshold ?? 10}
                      </TableCell>
                      <TableCell className="font-medium">
                        ₱{Number(product.price || 0).toFixed(2)}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => setEditingProduct(product)}
                          title="Update stock"
                        >
                          <Edit className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableArea>
            <TablePager {...lowStockPages.pager} noun="low stock items" />
          </CardContent>
        </Card>
      )}

      {/* Add Product Dialog */}
      <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
        {showAddDialog && (
          <DialogContent className="!max-w-4xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>
                {formData.isPromo ? "Add Promo Product" : "Add New Product"}
              </DialogTitle>
              <DialogDescription>
                {formData.isPromo
                  ? "Sold for a while only. It is archived automatically when its stock runs out or its last day is over."
                  : "Add a new product to your inventory"}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleSubmitAdd}>
              <div className="grid gap-4 py-4">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="sku">SKU *</Label>
                    <Input
                      id="sku"
                      value={formData.sku}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          sku: e.target.value,
                        })
                      }
                      placeholder="PROD-001"
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="barcode">Barcode</Label>
                    <Input
                      id="barcode"
                      value={formData.barcode}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          barcode: e.target.value,
                        })
                      }
                      placeholder="123456789012"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="name">Product Name *</Label>
                  <Input
                    id="name"
                    value={formData.name}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        name: e.target.value,
                      })
                    }
                    placeholder="Coca-Cola 500ml"
                    required
                  />
                </div>

                {formData.isPromo && (
                  <PromoLastDay
                    form={formData}
                    onChange={(fields) =>
                      setFormData({ ...formData, ...fields })
                    }
                  />
                )}

                <div className="space-y-2">
                  <Label htmlFor="description">Description</Label>
                  <Input
                    id="description"
                    value={formData.description}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        description: e.target.value,
                      })
                    }
                    placeholder="Refreshing cola drink"
                  />
                </div>

                <div className="space-y-2">
                  <Label>Category</Label>
                  <Popover open={openCategoryCombobox} onOpenChange={setOpenCategoryCombobox}>
                    <PopoverTrigger asChild>
                      <Button
                        variant="outline"
                        role="combobox"
                        aria-expanded={openCategoryCombobox}
                        className="w-full justify-between"
                      >
                        {formData.category || "Select or add category..."}
                        <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="p-0" style={{ width: 'var(--radix-popover-trigger-width)' }}>
                      <Command>
                        <CommandInput 
                          placeholder="Search or type new category..." 
                          value={formData.category}
                          onValueChange={(value) => setFormData({ ...formData, category: value })}
                        />
                        <CommandList>
                          <CommandEmpty>
                            <div className="p-2 text-sm">
                              Press Enter to add &quot;{formData.category}&quot;
                            </div>
                          </CommandEmpty>
                          <CommandGroup>
                            {uniqueCategories.map((cat) => (
                              <CommandItem
                                key={cat}
                                value={cat}
                                onSelect={(currentValue) => {
                                  setFormData({ ...formData, category: currentValue });
                                  setOpenCategoryCombobox(false);
                                }}
                              >
                                <Check
                                  className={cn(
                                    "mr-2 h-4 w-4",
                                    formData.category === cat ? "opacity-100" : "opacity-0"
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
                  {uniqueCategories.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      Existing: {uniqueCategories.join(", ")}
                    </p>
                  )}
                </div>

                <div className="space-y-2">
                  <Label>Supplier</Label>
                  <div className="flex gap-2">
                    <Select
                      value={formData.supplierId || "NONE"}
                      onValueChange={(value) =>
                        setFormData({
                          ...formData,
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
                      onClick={() => setIsCreateSupplierDialogOpen(true)}
                      title="Add new supplier"
                    >
                      <Plus className="h-4 w-4" />
                    </Button>
                  </div>
                </div>

                <TierMarkupSection
                  idPrefix="product"
                  fields={formData}
                  manual={priceManual}
                  showCostInput
                  costRequired
                  priceRequired
                  onChange={applyPricingChange}
                />

                {/* Convenience Markup Section */}
                <div className="border-t pt-4 mt-4">
                  <h4 className="text-sm font-semibold mb-3 text-gray-700">Convenience Store Markup (Optional)</h4>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="convenienceMarkupPercentage">Convenience Markup (%)</Label>
                      <Input
                        id="convenienceMarkupPercentage"
                        type="number"
                        step="0.01"
                        value={formData.convenienceMarkupPercentage}
                        onChange={(e) =>
                          setFormData({
                            ...formData,
                            convenienceMarkupPercentage: e.target.value,
                          })
                        }
                        placeholder="5"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="convenienceMarkup">Fixed Convenience Markup (₱)</Label>
                      <Input
                        id="convenienceMarkup"
                        type="number"
                        step="0.01"
                        value={formData.convenienceMarkup}
                        onChange={(e) =>
                          setFormData({
                            ...formData,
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
                    <Label htmlFor="addonPrice">
                      Add-on Price (Refrigeration Fee)
                    </Label>
                    <Input
                      id="addonPrice"
                      type="number"
                      step="0.01"
                      value={formData.addonPrice}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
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
                    <Label htmlFor="stockQuantity">
                      Stock Quantity{formData.infiniteStock ? "" : " *"}
                    </Label>
                    <Input
                      id="stockQuantity"
                      type="number"
                      value={formData.infiniteStock ? "" : formData.stockQuantity}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          stockQuantity: e.target.value,
                        })
                      }
                      placeholder={formData.infiniteStock ? "Unlimited" : "100"}
                      required={!formData.infiniteStock}
                      disabled={formData.infiniteStock}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="lowStockThreshold">Low Stock Alert</Label>
                    <Input
                      id="lowStockThreshold"
                      type="number"
                      value={formData.lowStockThreshold}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          lowStockThreshold: e.target.value,
                        })
                      }
                      placeholder="10"
                      disabled={formData.infiniteStock}
                    />
                  </div>
                </div>
                {canEditStock && (
                  <div className="flex items-start gap-2">
                    <Checkbox
                      id="infiniteStock"
                      checked={formData.infiniteStock}
                      onCheckedChange={(checked) =>
                        setFormData({ ...formData, infiniteStock: checked === true })
                      }
                    />
                    <div>
                      <Label htmlFor="infiniteStock">Unlimited stock</Label>
                      <p className="text-xs text-muted-foreground">
                        This product has no quantity. Sales, deliveries, returns, voids, and exchanges will not change its stock.
                      </p>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="taxRate">Tax Rate</Label>
                    <Input
                      id="taxRate"
                      type="number"
                      step="0.01"
                      value={formData.taxRate}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          taxRate: e.target.value,
                        })
                      }
                      placeholder="0.08"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="status">Status</Label>
                    <Select
                      value={formData.status}
                      onValueChange={(value) =>
                        setFormData({
                          ...formData,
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
                  onClick={() => setShowAddDialog(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={isSaving || !!pricingError}>
                  {isSaving
                    ? "Adding..."
                    : formData.isPromo
                      ? "Add Promo Product"
                      : "Add Product"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>

      <ProductFormDialog
        product={editingProduct}
        categories={uniqueCategories}
        suppliers={suppliers}
        canEditStock={canEditStock}
        onClose={() => setEditingProduct(null)}
        onSaved={loadProducts}
        onSuppliersChanged={loadSuppliers}
      />

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive this product?</AlertDialogTitle>
            <AlertDialogDescription>
              <span className="font-semibold">{selectedProduct?.name}</span> will
              disappear from Products and the POS. Deliveries that already include
              it will show it as Deleted. You can restore it, or permanently
              delete it, from Archive.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete}>Archive</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <CreateSupplierDialog
        open={isCreateSupplierDialogOpen}
        onOpenChange={setIsCreateSupplierDialogOpen}
        onCreated={async (supplierId) => {
          await loadSuppliers();
          setFormData((prev) => ({ ...prev, supplierId }));
        }}
      />
    </div>
  );
}













