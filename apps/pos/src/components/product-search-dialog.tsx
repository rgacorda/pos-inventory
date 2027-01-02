"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useArrowSelection } from "@/hooks/use-arrow-selection";
import { LocalProduct } from "@/lib/db";
import { cn } from "@/lib/utils";
import {
  PRODUCT_SEARCH_LIMIT,
  SearchableProduct,
  bestMatchIndex,
  searchIndexedProducts,
  uniqueCategories,
} from "@/lib/product-search";
import { Eye, EyeOff, Search } from "lucide-react";
import { formatStockQuantity, soldBundles } from "@pos/shared-utils";

interface ProductSearchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  searchIndex: SearchableProduct[];
  loading: boolean;
  /** Another dialog is open on top and has the arrow keys and Enter. */
  paused: boolean;
  onSelectProduct: (product: LocalProduct) => void;
}

export function ProductSearchDialog({
  open,
  onOpenChange,
  searchIndex,
  loading,
  paused,
  onSelectProduct,
}: ProductSearchDialogProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [showItemCounts, setShowItemCounts] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchInput), 120);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!open) {
      setSearchInput("");
      setDebouncedQuery("");
      setSelectedCategory("All");
    }
  }, [open]);

  const categories = useMemo(
    () => uniqueCategories(searchIndex),
    [searchIndex],
  );

  const trimmedQuery = debouncedQuery.trim();
  const shouldSearch = trimmedQuery.length > 0 || selectedCategory !== "All";

  const { results, hasMore } = useMemo(() => {
    if (!shouldSearch) return { results: [] as LocalProduct[], hasMore: false };
    return searchIndexedProducts(
      searchIndex,
      trimmedQuery,
      selectedCategory,
      PRODUCT_SEARCH_LIMIT,
    );
  }, [searchIndex, trimmedQuery, selectedCategory, shouldSearch]);

  const selection = useArrowSelection(
    results,
    bestMatchIndex(results, trimmedQuery),
  );

  // Back from adding a product: the next one can be typed over this search.
  useEffect(() => {
    if (!paused && document.activeElement === inputRef.current) {
      inputRef.current?.select();
    }
  }, [paused]);

  const pickOnEnter = () => {
    if (searchInput === debouncedQuery) {
      if (selection.active) onSelectProduct(selection.active);
      return;
    }
    // A scanner presses Enter before the list has caught up with the text.
    setDebouncedQuery(searchInput);
    if (!searchInput.trim()) return;
    const live = searchIndexedProducts(
      searchIndex,
      searchInput,
      selectedCategory,
      PRODUCT_SEARCH_LIMIT,
    ).results;
    const product = live[bestMatchIndex(live, searchInput)];
    if (product) onSelectProduct(product);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // The category list and the buttons keep their own keys.
    const ours =
      event.target === inputRef.current || event.target === event.currentTarget;
    if (paused || !ours) return;
    // The S that opened this is still held down.
    if (event.repeat && event.key.toLowerCase() === "s" && !searchInput) {
      event.preventDefault();
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (searchInput !== debouncedQuery) setDebouncedQuery(searchInput);
      else selection.move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      // The quantity dialog listens on the document as soon as it opens. This
      // same key press must not reach it, or it would add one straight away.
      event.stopPropagation();
      if (!event.repeat) pickOnEnter();
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={contentRef}
        onKeyDown={handleKeyDown}
        className="!max-w-7xl h-[85vh] flex flex-col"
      >
        <DialogHeader className="flex-shrink-0">
          <DialogTitle>Search Products</DialogTitle>
          <DialogDescription>
            Type a name, SKU, or barcode. Use ↑ ↓ to choose a product and Enter
            to add it. Press Esc when there is nothing more to add.
          </DialogDescription>
        </DialogHeader>
        <div className="flex-1 flex flex-col space-y-4 overflow-hidden">
          <div className="flex gap-3 flex-shrink-0">
            <div className="flex-1 relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
              <input
                ref={inputRef}
                type="text"
                role="combobox"
                aria-label="Search products"
                aria-haspopup="grid"
                aria-expanded={results.length > 0}
                aria-controls={selection.listId}
                aria-activedescendant={
                  selection.active && selection.rowId(selection.active)
                }
                autoComplete="off"
                placeholder="Search products..."
                value={searchInput}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                  selection.reset();
                }}
                className="w-full h-9 pl-9 pr-4 border border-gray-200 rounded-lg focus:outline-none"
                autoFocus
              />
            </div>
            <Select
              value={selectedCategory}
              onValueChange={(category) => {
                setSelectedCategory(category);
                selection.reset();
              }}
            >
              <SelectTrigger className="w-[200px] h-10">
                <SelectValue placeholder="Select category" />
              </SelectTrigger>
              <SelectContent
                // The arrow keys go on to the results. The search box is left
                // alone, so no on-screen keyboard covers them on a tablet.
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  contentRef.current?.focus();
                }}
              >
                {categories.map((category) => (
                  <SelectItem key={category} value={category}>
                    {category}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="sm"
              className="h-10 px-3 flex items-center gap-2"
              onClick={() => setShowItemCounts(!showItemCounts)}
            >
              {showItemCounts ? (
                <EyeOff className="h-4 w-4" />
              ) : (
                <Eye className="h-4 w-4" />
              )}
              Stock
            </Button>
          </div>

          <div className="flex-1 border rounded-lg overflow-hidden">
            <div className="h-full overflow-y-auto">
              {loading ? (
                <div className="text-center text-gray-600 py-8">
                  Loading products...
                </div>
              ) : !shouldSearch ? (
                <div className="text-center text-gray-500 py-12 px-6">
                  <Search className="h-8 w-8 mx-auto mb-3 text-gray-400" />
                  <p className="font-medium text-gray-700">Type to search</p>
                  <p className="text-sm mt-1">
                    Enter a product name, SKU, or barcode, or pick a category.
                  </p>
                </div>
              ) : results.length === 0 ? (
                <div className="text-center text-gray-600 py-8">
                  No products found
                </div>
              ) : (
                <Table id={selection.listId} role="grid">
                  <TableHeader className="sticky top-0 bg-white z-10">
                    <TableRow>
                      <TableHead>Product Name</TableHead>
                      <TableHead>SKU</TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead className="text-right">Price</TableHead>
                      {showItemCounts && (
                        <TableHead className="text-right">Stock</TableHead>
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {results.map((product) => (
                      <TableRow
                        key={product.id}
                        id={selection.rowId(product)}
                        aria-selected={product === selection.active}
                        onClick={() => onSelectProduct(product)}
                        // Moving, not entering: scrolling with the arrows also
                        // slides rows under a pointer that is standing still.
                        onMouseMove={() => {
                          if (product !== selection.active) {
                            selection.choose(product);
                          }
                        }}
                        className={cn(
                          "scroll-mt-10 cursor-pointer transition-none",
                          product === selection.active
                            ? "bg-blue-100 hover:bg-blue-100"
                            : "hover:bg-blue-50",
                        )}
                      >
                        <TableCell className="font-medium">
                          {product.name}
                        </TableCell>
                        <TableCell>{product.sku}</TableCell>
                        <TableCell>{product.category}</TableCell>
                        <TableCell className="text-right">
                          <div>
                            <div className="font-semibold">
                              ₱{product.price.toFixed(2)}
                            </div>
                            {product.packPrice && product.packQuantity && (
                              <div className="text-xs text-green-600">
                                ₱{product.packPrice.toFixed(2)}/
                                {product.packQuantity}pc
                              </div>
                            )}
                            {product.halfPackPrice &&
                              product.halfPackQuantity && (
                                <div className="text-xs text-indigo-500">
                                  ₱{product.halfPackPrice.toFixed(2)}/
                                  {product.halfPackQuantity}pc
                                </div>
                              )}
                            {soldBundles(product.bundles).map((bundle) => (
                              <div
                                key={bundle.quantity}
                                className="text-xs text-violet-600"
                              >
                                ₱{bundle.price.toFixed(2)}/{bundle.quantity}pc
                              </div>
                            ))}
                          </div>
                        </TableCell>
                        {showItemCounts && (
                          <TableCell className="text-right">
                            {formatStockQuantity(product)}
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          </div>
          {shouldSearch && results.length > 0 && (
            <p className="text-xs text-gray-500 flex-shrink-0">
              Showing {results.length}
              {hasMore ? ` of more than ${PRODUCT_SEARCH_LIMIT}` : ""} match
              {results.length === 1 ? "" : "es"}
              {hasMore ? ". Type more to narrow results." : "."}
            </p>
          )}
        </div>
        <DialogFooter className="flex-shrink-0">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
