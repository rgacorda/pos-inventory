"use client";

import { useMemo, useState } from "react";
import { format } from "date-fns";
import {
  apiClient,
  type DuplicateProduct,
  type DuplicateProducts,
  type DuplicateReason,
} from "@/lib/api-client";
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
import { useProductForm } from "@/components/review/use-product-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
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
import { peso } from "@/lib/pricing";
import {
  ERROR_MESSAGES,
  showErrorFromException,
  showSuccessToast,
} from "@/lib/toast-utils";

const REASONS: Record<DuplicateReason, string> = {
  BARCODE: "Same barcode",
  NAME: "Same name",
  SIMILAR: "Similar name",
};
const REASON_ORDER = Object.keys(REASONS) as DuplicateReason[];

type View = "ALL" | DuplicateReason | "KEPT" | "DIFFERENT";

function day(value: string) {
  return format(new Date(value), "MMM d, yyyy");
}

/** The one product of a group that was delivered last, if there is one. */
function latestDelivered(products: DuplicateProduct[]) {
  const [first, second] = products
    .flatMap(({ id, lastDelivery }) =>
      lastDelivery && !lastDelivery.isFree
        ? [{ id, at: new Date(lastDelivery.at).getTime() }]
        : [],
    )
    .sort((a, b) => b.at - a.at);
  return first && first.at !== second?.at ? first.id : null;
}

function LastDelivery({
  delivery,
  latest,
}: {
  delivery: DuplicateProduct["lastDelivery"];
  /** Delivered after the others in its group. */
  latest: boolean;
}) {
  if (!delivery) return "None";
  return (
    <>
      <div className="flex items-center gap-2">
        {day(delivery.at)}
        {latest ? <Badge>Latest</Badge> : null}
      </div>
      {delivery.isFree || delivery.unitCost != null ? (
        <div className="text-xs text-muted-foreground">
          {delivery.isFree
            ? "Free"
            : `Cost ${peso(Number(delivery.unitCost))}`}
        </div>
      ) : null}
    </>
  );
}

/** Listed only because one of them was changed, not for looking alike. */
const isKept = (group: DuplicateProducts["groups"][number]) =>
  group.reasons.length === 0;

/** Whether every typed word is in one of the texts. */
function matches(search: string, texts: Array<string | null>) {
  const text = texts.join(" ").toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((term) => text.includes(term));
}

export function DuplicatesPanel({
  duplicates,
  failed,
  onEdited,
  onReload,
}: {
  /** Null until it is loaded. */
  duplicates: DuplicateProducts | null;
  failed: boolean;
  /** Keeps the product listed, whatever was changed about it. */
  onEdited: (productId: string) => Promise<void>;
  onReload: () => Promise<void>;
}) {
  const [view, setView] = useState<View>("ALL");
  const [search, setSearch] = useState("");
  const [archiving, setArchiving] = useState<DuplicateProduct | null>(null);
  const [busy, setBusy] = useState(false);
  /** Changed in this view and search. They stay, even if they no longer fit. */
  const [changed, setChanged] = useState<string[]>([]);
  const { openProduct, opening, productForm } = useProductForm(afterEdit);

  /** A whole group stays when one of its products matches the search. */
  const matching = useMemo(
    () =>
      (duplicates?.groups ?? []).filter((group) =>
        group.products.some(
          (product) =>
            changed.includes(product.id) ||
            matches(search, [product.name, product.sku, product.barcode]),
        ),
      ),
    [duplicates, search, changed],
  );
  const groups = matching.filter(
    (group) =>
      view === "ALL" ||
      view === "DIFFERENT" ||
      (view === "KEPT" ? isKept(group) : group.reasons.includes(view)) ||
      group.products.some(({ id }) => changed.includes(id)),
  );
  const different = useMemo(
    () =>
      (duplicates?.different ?? []).filter((pair) =>
        matches(
          search,
          pair.products.flatMap(({ name, sku }) => [name, sku]),
        ),
      ),
    [duplicates, search],
  );
  const groupPages = usePagedRows(groups, 10, `${view}|${search}`);
  const pairPages = usePagedRows(different, 20, search);

  async function run(action: () => Promise<void>, done?: string) {
    setBusy(true);
    try {
      await action();
      if (done) showSuccessToast(done);
      setArchiving(null);
    } catch (error) {
      showErrorFromException(error, ERROR_MESSAGES.UPDATE_FAILED("duplicates"));
    }
    await onReload();
    setBusy(false);
  }

  function afterEdit(productId: string) {
    setChanged((ids) => [...ids, productId]);
    run(() => onEdited(productId));
  }

  /** The products listed together with this one, itself included. */
  function groupOf(productId: string) {
    const group = duplicates?.groups.find(({ products }) =>
      products.some(({ id }) => id === productId),
    );
    return group?.products.map(({ id }) => id) ?? [];
  }

  /** Three or more stay listed until there are two left. */
  async function archive(productId: string) {
    const ids = groupOf(productId);
    if (ids.length > 2) {
      setChanged((before) => [...before, ...ids]);
      await apiClient.keepDuplicatesTogether(ids);
    }
    await apiClient.deleteProduct(productId);
  }

  if (!duplicates) {
    return failed ? (
      <div className="space-y-3">
        <p className="text-muted-foreground">
          Possible duplicates could not be loaded.
        </p>
        <Button variant="outline" onClick={onReload}>
          Try again
        </Button>
      </div>
    ) : (
      <TableLoading label="Looking for duplicates…" />
    );
  }

  const views: Array<[View, string, number]> = [
    ["ALL", "All", matching.length],
    ...REASON_ORDER.map((reason): [View, string, number] => [
      reason,
      REASONS[reason],
      matching.filter((group) => group.reasons.includes(reason)).length,
    ]),
    ["KEPT", "Kept after a change", matching.filter(isKept).length],
    ["DIFFERENT", "Not duplicates", different.length],
  ];

  return (
    <div className="space-y-4" aria-busy={busy}>
      <p className="text-muted-foreground">
        Products that may have been added more than once. Keep one and archive
        the others, or mark them as not duplicates. Latest marks the one that
        was delivered last, with the cost paid then.
      </p>

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <Input
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setChanged([]);
          }}
          placeholder="Product, SKU, or barcode"
          aria-label="Search possible duplicates"
          className="w-full sm:w-72"
        />
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
          {views.map(([key, label, total]) => (
            <Button
              key={key}
              size="sm"
              variant={view === key ? "default" : "outline"}
              aria-pressed={view === key}
              onClick={() => {
                setView(key);
                setChanged([]);
              }}
            >
              {label} {total}
            </Button>
          ))}
        </div>
      </div>

      <Card>
        <CardContent>
          {view === "DIFFERENT" ? (
            <>
              <TableArea {...pairPages.area} busy={busy}>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Products</TableHead>
                      <TableHead>Marked by</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pairPages.pageRows.map((pair) => {
                      const ids = pair.products.map(({ id }) => id);
                      return (
                        <TableRow key={ids.join(" ")}>
                          <TableCell className="whitespace-normal">
                            {pair.products.map((product) => (
                              <div key={product.id}>
                                <span className="font-medium">
                                  {product.name}
                                </span>{" "}
                                <span className="text-xs text-muted-foreground">
                                  {product.sku}
                                </span>
                              </div>
                            ))}
                          </TableCell>
                          <TableCell>{pair.markedByName}</TableCell>
                          <TableCell>{day(pair.markedAt)}</TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                run(
                                  () => apiClient.compareProductsAgain(ids),
                                  "These products are compared again",
                                )
                              }
                            >
                              Compare again
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                    {different.length === 0 ? (
                      <TableRow>
                        <TableCell
                          colSpan={4}
                          className="py-8 text-center text-muted-foreground"
                        >
                          {search.trim()
                            ? "No products match."
                            : "Nothing is marked as not a duplicate."}
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </TableBody>
                </Table>
              </TableArea>
              <TablePager {...pairPages.pager} noun="pairs" />
            </>
          ) : (
            <>
              <TableArea {...groupPages.area} busy={busy}>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Product</TableHead>
                      <TableHead>Barcode</TableHead>
                      <TableHead className="text-right">Cost</TableHead>
                      <TableHead className="text-right">Price</TableHead>
                      <TableHead className="text-right">Stock</TableHead>
                      <TableHead>Last delivery</TableHead>
                      <TableHead>Last sold</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  {groupPages.pageRows.map((group) => {
                    const ids = group.products.map(({ id }) => id);
                    const latest = latestDelivered(group.products);
                    return (
                      <TableBody key={ids.join(" ")}>
                        <TableRow className="bg-muted/50 hover:bg-muted/50">
                          <TableCell colSpan={8}>
                            <div className="flex items-center gap-2">
                              {isKept(group) ? (
                                <Badge variant="outline">
                                  Kept after a change
                                </Badge>
                              ) : null}
                              {group.reasons.map((reason) => (
                                <Badge key={reason} variant="secondary">
                                  {REASONS[reason]}
                                </Badge>
                              ))}
                              <span className="text-xs text-muted-foreground">
                                {ids.length} products
                              </span>
                              {/* Next to the text, in view without scrolling. */}
                              <Button
                                size="sm"
                                variant="outline"
                                className="ml-2"
                                disabled={busy}
                                onClick={() =>
                                  run(
                                    () => apiClient.markProductsDifferent(ids),
                                    "Marked as not duplicates",
                                  )
                                }
                              >
                                Not duplicates
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                        {group.products.map((product) => (
                          <TableRow key={product.id}>
                            <TableCell className="min-w-48 whitespace-normal">
                              <div className="font-medium">
                                {product.name}{" "}
                                {product.status !== "ACTIVE" ? (
                                  <Badge variant="outline">Inactive</Badge>
                                ) : null}
                              </div>
                              <div className="text-xs text-muted-foreground">
                                {[
                                  product.sku,
                                  product.category?.trim(),
                                  product.supplier?.name,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </div>
                            </TableCell>
                            <TableCell>{product.barcode || "—"}</TableCell>
                            <TableCell className="text-right tabular-nums">
                              {Number(product.cost) > 0
                                ? peso(Number(product.cost))
                                : "—"}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {peso(Number(product.price))}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {product.infiniteStock
                                ? "Unlimited"
                                : product.stockQuantity}
                            </TableCell>
                            <TableCell>
                              <LastDelivery
                                delivery={product.lastDelivery}
                                latest={product.id === latest}
                              />
                            </TableCell>
                            <TableCell>
                              {product.lastSoldAt
                                ? day(product.lastSoldAt)
                                : "Never"}
                            </TableCell>
                            <TableCell>
                              <div className="flex justify-end gap-2">
                                {ids.length > 2 ? (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={() =>
                                      run(
                                        () =>
                                          apiClient.markProductsDifferent(
                                            ids,
                                            product.id,
                                          ),
                                        `${product.name} marked as not a duplicate`,
                                      )
                                    }
                                  >
                                    Not a duplicate
                                  </Button>
                                ) : null}
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy || opening !== null}
                                  onClick={() => openProduct(product.id)}
                                >
                                  {opening === product.id ? "Opening…" : "Edit"}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() => setArchiving(product)}
                                >
                                  Archive
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    );
                  })}
                  {groups.length === 0 ? (
                    <TableBody>
                      <TableRow>
                        <TableCell
                          colSpan={8}
                          className="py-8 text-center text-muted-foreground"
                        >
                          {duplicates.groups.length > 0
                            ? "No products match."
                            : "No possible duplicates."}
                        </TableCell>
                      </TableRow>
                    </TableBody>
                  ) : null}
                </Table>
              </TableArea>
              <TablePager {...groupPages.pager} noun="possible duplicates" />
            </>
          )}
        </CardContent>
      </Card>

      {productForm}

      <AlertDialog
        open={!!archiving}
        onOpenChange={(open) => !open && !busy && setArchiving(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {archiving?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              It will disappear from Products and the POS. Past sales and
              deliveries stay, and you can restore it from Archive.
              {archiving &&
              !archiving.infiniteStock &&
              archiving.stockQuantity > 0 ? (
                <span className="mt-2 block font-medium text-foreground">
                  Its {archiving.stockQuantity} in stock will not be added to
                  the product you keep. If they are the same item, count that
                  one in Variance Inventory afterwards.
                </span>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(event) => {
                // Stays open until it is saved.
                event.preventDefault();
                if (!archiving) return;
                run(
                  () => archive(archiving.id),
                  `${archiving.name} archived`,
                );
              }}
            >
              {busy ? "Archiving…" : "Archive"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
