"use client";

import { useMemo, useState } from "react";
import {
  adjustmentError,
  adjustmentLabel,
  adjustPrice,
  categoryKey,
  isLargeIncrease,
  LARGE_INCREASE_PERCENT,
  PRICE_FORMAT_LABELS,
  PRICE_FORMATS,
  productPricing,
  roundMoney,
  simpleAverageMargin,
  type AdjustedPrice,
  type AdjustmentType,
  type FormatPricing,
  type MarginThresholds,
  type PriceAdjustment,
  type PriceFormat,
} from "@pos/shared-utils";
import { BulkRuleBadge } from "@/components/pricing/bulk-rule";
import { MarginBadge, marginText } from "@/components/pricing/margin-badge";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
import { Textarea } from "@/components/ui/textarea";
import { apiClient, type PricingProduct } from "@/lib/api-client";
import { categoryOptions, matchesSearch, peso, signedPeso } from "@/lib/pricing";
import {
  ERROR_MESSAGES,
  showErrorFromException,
  showSuccessToast,
} from "@/lib/toast-utils";
import { newRequestId } from "@/lib/utils";

const PAGE_SIZE = 20;
/** Radix needs a value, and "" is what products without a category have. */
const NO_CATEGORY = "NO_CATEGORY";

const METHODS: Record<string, { label: string; type: AdjustmentType; sign: 1 | -1 }> = {
  PERCENT_UP: { label: "Increase by percent", type: "PERCENT", sign: 1 },
  PERCENT_DOWN: { label: "Decrease by percent", type: "PERCENT", sign: -1 },
  AMOUNT_UP: { label: "Increase by amount", type: "AMOUNT", sign: 1 },
  AMOUNT_DOWN: { label: "Decrease by amount", type: "AMOUNT", sign: -1 },
  MARKUP: { label: "Set a percent markup", type: "MARKUP", sign: 1 },
  TARGET: { label: "Reach a target margin", type: "TARGET_MARGIN", sign: 1 },
};

const VIEWS = {
  ALL: "All",
  CHANGING: "Changing",
  WARNING: "Needs a look",
  KEPT: "Staying the same",
} as const;
type View = keyof typeof VIEWS;

interface Line {
  current: FormatPricing;
  next: AdjustedPrice | null;
  /** Price and margin once this is applied. */
  price: number;
  margin: number | null;
  changes: boolean;
  large: boolean;
  belowMinimum: boolean;
}

interface Row {
  product: PricingProduct;
  selected: boolean;
  lines: Line[];
  changes: boolean;
  warning: boolean;
}

export function BulkAdjustment({
  products,
  loading,
  thresholds,
  category,
  onCategoryChange,
  onReload,
}: {
  products: PricingProduct[];
  loading: boolean;
  thresholds: MarginThresholds;
  /** Category key, or null when none is chosen yet. */
  category: string | null;
  onCategoryChange: (category: string) => void;
  onReload: () => Promise<void>;
}) {
  const [method, setMethod] = useState("PERCENT_UP");
  const [value, setValue] = useState("");
  const [formats, setFormats] = useState<PriceFormat[]>([...PRICE_FORMATS]);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [minimum, setMinimum] = useState(String(thresholds.low));
  const [unselected, setUnselected] = useState<Set<string>>(new Set());
  const [overridden, setOverridden] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [view, setView] = useState<View>("ALL");
  const [page, setPage] = useState(1);
  const [overriding, setOverriding] = useState<PricingProduct | null>(null);
  /** The id of this confirmation, so sending it twice applies it once. */
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  /** The connection failed, so the prices may or may not be saved. */
  const [unanswered, setUnanswered] = useState(false);

  const categories = useMemo(() => categoryOptions(products), [products]);
  const { type, sign } = METHODS[method];
  const size = Number(value);
  const typed = value.trim() !== "";
  const error = !typed
    ? null
    : size > 0
      ? adjustmentError({ type, value: size * sign })
      : "Enter a value above 0";
  const adjustment: PriceAdjustment | null = useMemo(
    () => (typed && !error ? { type, value: size * sign } : null),
    [typed, error, type, size, sign],
  );
  const minimumMargin = Number(minimum) || 0;

  const rows = useMemo<Row[]>(() => {
    if (category == null) return [];
    return products.flatMap((product) => {
      if (categoryKey(product.category) !== category) return [];
      if (!includeInactive && product.status !== "ACTIVE") return [];
      const prices = productPricing(product).filter((entry) =>
        formats.includes(entry.format),
      );
      if (prices.length === 0) return [];
      const selected =
        product.bulkPricing === "INCLUDED"
          ? !unselected.has(product.id)
          : product.bulkPricing === "EXCLUDED" && overridden.has(product.id);
      const lines = prices.map((current): Line => {
        const next = adjustment ? adjustPrice(current, adjustment) : null;
        const changes = selected && next?.outcome === "CHANGE";
        const price = changes ? next.price : current.price;
        const margin = changes ? next.margin : current.margin;
        return {
          current,
          next,
          price,
          margin,
          changes,
          large: changes && isLargeIncrease(current.price, price),
          belowMinimum: margin != null && margin < minimumMargin,
        };
      });
      return [
        {
          product,
          selected,
          lines,
          changes: lines.some((line) => line.changes),
          warning:
            selected &&
            adjustment != null &&
            lines.some(
              (line) =>
                line.large ||
                line.belowMinimum ||
                line.next?.outcome === "BELOW_COST" ||
                line.next?.outcome === "INVALID" ||
                line.next?.outcome === "NO_COST",
            ),
        },
      ];
    });
  }, [
    products,
    category,
    includeInactive,
    formats,
    unselected,
    overridden,
    adjustment,
    minimumMargin,
  ]);

  const totals = useMemo(() => {
    const changing = rows.filter((row) => row.changes);
    const lines = changing.flatMap((row) => row.lines.filter((line) => line.changes));
    const count = (test: (line: Line) => boolean) =>
      rows.filter((row) => row.selected && row.lines.some(test)).length;
    return {
      products: changing.length,
      prices: lines.length,
      difference: roundMoney(
        lines.reduce((sum, line) => sum + line.price - line.current.price, 0),
      ),
      before: simpleAverageMargin(
        changing.map((row) => row.lines.map((line) => line.current.margin)),
      ),
      after: simpleAverageMargin(
        changing.map((row) => row.lines.map((line) => line.margin)),
      ),
      large: count((line) => line.large),
      belowMinimum: count((line) => line.belowMinimum),
      refused: count(
        ({ next }) => next?.outcome === "BELOW_COST" || next?.outcome === "INVALID",
      ),
      lowered: count((line) => line.changes && line.price < line.current.price),
      noCost: count(({ next }) => next?.outcome === "NO_COST"),
      protected: rows.filter((row) => row.product.bulkPricing === "PROTECTED").length,
      excluded: rows.filter(
        (row) => row.product.bulkPricing === "EXCLUDED" && !row.selected,
      ).length,
      unselected: rows.filter(
        (row) => row.product.bulkPricing === "INCLUDED" && !row.selected,
      ).length,
      overridden: rows.filter(
        (row) => row.product.bulkPricing === "EXCLUDED" && row.changes,
      ).length,
    };
  }, [rows]);

  const inView: Record<View, (row: Row) => boolean> = {
    ALL: () => true,
    CHANGING: (row) => row.changes,
    WARNING: (row) => row.warning,
    KEPT: (row) => !row.changes,
  };
  const found = rows.filter((row) => matchesSearch(row.product, search.trim()));
  const shown = found.filter(inView[view]);
  const lastPage = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const currentPage = Math.min(page, lastPage);
  const visible = shown.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const eligible = rows.filter((row) => row.product.bulkPricing === "INCLUDED");
  const allSelected = eligible.length > 0 && eligible.every((row) => row.selected);
  const label = categories.find(([key]) => key === category)?.[1] ?? "";
  const warnings = [
    type === "MARKUP" && totals.lowered > 0
      ? `${totals.lowered} ${totals.lowered === 1 ? "product goes" : "products go"} down in price`
      : null,
    totals.large > 0
      ? `${totals.large} ${totals.large === 1 ? "product goes" : "products go"} up by more than ${LARGE_INCREASE_PERCENT}%`
      : null,
    totals.belowMinimum > 0
      ? `${totals.belowMinimum} ${totals.belowMinimum === 1 ? "product stays" : "products stay"} below your ${minimumMargin}% minimum margin`
      : null,
    totals.refused > 0
      ? `${totals.refused} ${totals.refused === 1 ? "product keeps" : "products keep"} a price because the new one would be below cost`
      : null,
    totals.noCost > 0
      ? `${totals.noCost} ${totals.noCost === 1 ? "product has" : "products have"} no cost, so a price cannot be worked out`
      : null,
  ].filter((text): text is string => text != null);

  const toggle = (set: typeof setUnselected, id: string, add: boolean) =>
    set((current) => {
      const next = new Set(current);
      if (add) next.add(id);
      else next.delete(id);
      return next;
    });

  function select(product: PricingProduct, on: boolean) {
    if (product.bulkPricing === "INCLUDED") toggle(setUnselected, product.id, !on);
    else if (on) setOverriding(product);
    else toggle(setOverridden, product.id, false);
  }

  async function apply() {
    if (!adjustment || category == null || !confirmId) return;
    setSaving(true);
    try {
      const result = await apiClient.applyPriceAdjustment({
        id: confirmId,
        category: category === "" ? "" : label,
        ...adjustment,
        formats,
        products: rows
          .filter((row) => row.changes)
          .map((row) => ({
            productId: row.product.id,
            overrideExclusion:
              row.product.bulkPricing === "EXCLUDED" ? true : undefined,
            prices: row.lines
              .filter((line) => line.changes)
              .map((line) => ({
                format: line.current.format,
                expectedPrice: line.current.price,
                expectedCost: line.current.cost,
                newPrice: line.price,
              })),
          })),
        note: note.trim() || undefined,
      });
      showSuccessToast(
        `Changed ${result.priceCount} prices on ${result.productCount} products`,
      );
      setNote("");
      await finish();
    } catch (cause) {
      const status = (cause as { response?: { status?: number } })?.response?.status;
      if (status && status < 500) {
        showErrorFromException(cause, ERROR_MESSAGES.UPDATE_FAILED("prices"));
        setConfirmId(null);
        // Show the prices that made the server refuse.
        await onReload();
      } else {
        // Keep the same confirmation open: sending it again applies it once.
        setUnanswered(true);
      }
    } finally {
      setSaving(false);
    }
  }

  /**
   * Clears the value once prices were, or may have been, changed. Leaving it
   * would offer the same increase again on top of the new prices.
   */
  async function finish() {
    setConfirmId(null);
    setUnanswered(false);
    setValue("");
    setOverridden(new Set());
    await onReload();
  }

  function cancel() {
    if (saving) return;
    if (unanswered) finish();
    else setConfirmId(null);
  }

  function status(row: Row) {
    if (row.product.bulkPricing !== "INCLUDED" && !row.selected) {
      return <BulkRuleBadge rule={row.product.bulkPricing} />;
    }
    if (!row.selected) return <Badge variant="outline">Not selected</Badge>;
    if (row.changes) {
      return row.product.bulkPricing === "EXCLUDED" ? (
        <Badge variant="secondary">Exclusion overridden</Badge>
      ) : (
        <Badge variant="secondary">Included</Badge>
      );
    }
    return adjustment ? <Badge variant="outline">No change</Badge> : null;
  }

  function lineNote({ next, large, belowMinimum }: Line, selected: boolean) {
    if (!selected || !next) return null;
    if (next.outcome === "BELOW_COST") return `${peso(next.price)} is below cost`;
    if (next.outcome === "INVALID") return `${peso(next.price)} is not a valid price`;
    if (next.outcome === "NO_COST") return "No cost";
    return (
      [
        large ? "Large increase" : null,
        belowMinimum ? "Below minimum margin" : null,
      ]
        .filter(Boolean)
        .join(", ") || null
    );
  }

  return (
    <div className="space-y-4" aria-busy={loading || saving}>
      <Card>
        <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-2">
            <Label htmlFor="bulk-category">Category</Label>
            <Select
              value={category == null ? "" : category || NO_CATEGORY}
              onValueChange={(next) => {
                onCategoryChange(next === NO_CATEGORY ? "" : next);
                setUnselected(new Set());
                setOverridden(new Set());
                setPage(1);
              }}
            >
              <SelectTrigger id="bulk-category" className="w-full">
                <SelectValue placeholder="Choose a category" />
              </SelectTrigger>
              <SelectContent>
                {categories.map(([key, text]) => (
                  <SelectItem key={key} value={key || NO_CATEGORY}>
                    {text}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="bulk-method">Change</Label>
            <Select value={method} onValueChange={setMethod}>
              <SelectTrigger id="bulk-method" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(METHODS).map(([key, entry]) => (
                  <SelectItem key={key} value={key}>
                    {entry.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="bulk-value">
              {type === "AMOUNT"
                ? "Amount (₱)"
                : type === "PERCENT"
                  ? "Percent (%)"
                  : type === "MARKUP"
                    ? "Markup on cost (%)"
                    : "Target margin (%)"}
            </Label>
            <Input
              id="bulk-value"
              type="number"
              inputMode="decimal"
              min="0.01"
              step="0.01"
              value={value}
              aria-invalid={!!error}
              onChange={(event) => setValue(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="bulk-minimum">Warn below margin (%)</Label>
            <Input
              id="bulk-minimum"
              type="number"
              inputMode="decimal"
              min="0"
              max="99"
              step="0.01"
              value={minimum}
              onChange={(event) => setMinimum(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 sm:col-span-2 lg:col-span-4">
            <span className="text-sm font-medium">Prices to change</span>
            {PRICE_FORMATS.map((key) => (
              <Label key={key} className="font-normal">
                <Checkbox
                  checked={formats.includes(key)}
                  onCheckedChange={(on) =>
                    setFormats(
                      PRICE_FORMATS.filter((entry) =>
                        entry === key ? on === true : formats.includes(entry),
                      ),
                    )
                  }
                />
                {PRICE_FORMAT_LABELS[key]}
              </Label>
            ))}
            <Label className="font-normal sm:ml-auto">
              <Checkbox
                checked={includeInactive}
                onCheckedChange={(on) => setIncludeInactive(on === true)}
              />
              Include inactive products
            </Label>
          </div>
          <p className="text-sm text-muted-foreground sm:col-span-2 lg:col-span-4">
            {error ? (
              <span className="text-red-600">{error}</span>
            ) : type === "AMOUNT" ? (
              "The same amount is applied to each chosen price. ₱5 on a pack is ₱5 for the whole pack."
            ) : type === "MARKUP" ? (
              "Sets each price to its cost plus this percent. Prices that are higher now will go down."
            ) : type === "TARGET_MARGIN" ? (
              "Only raises prices that are under the target, based on the cost of each unit, pack, or half-pack."
            ) : (
              "Costs never change, and nothing is saved until you confirm."
            )}
          </p>
        </CardContent>
      </Card>

      {category == null ? (
        <p className="py-8 text-center text-muted-foreground">
          {loading ? "Loading products…" : "Choose a category to see its products."}
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              ["Products changing", `${totals.products} of ${rows.length}`],
              ["Prices changing", String(totals.prices)],
              [
                "Average margin",
                totals.products
                  ? `${marginText(totals.before)} → ${marginText(totals.after)}`
                  : "—",
              ],
              [
                "Total price difference",
                totals.products ? signedPeso(totals.difference) : "—",
              ],
            ].map(([term, text]) => (
              <div key={term} className="rounded-lg border p-3">
                <dt className="text-sm text-muted-foreground">{term}</dt>
                <dd className="text-lg font-semibold tabular-nums">{text}</dd>
              </div>
            ))}
          </dl>

          {adjustment && warnings.length > 0 ? (
            <div
              role="status"
              className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
            >
              <ul className="list-disc pl-5">
                {warnings.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <Input
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
              placeholder="Product, SKU, or barcode"
              aria-label="Search products"
              className="w-full sm:w-64"
            />
            <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
              {(Object.keys(VIEWS) as View[]).map((key) => (
                <Button
                  key={key}
                  size="sm"
                  variant={view === key ? "default" : "outline"}
                  aria-pressed={view === key}
                  onClick={() => {
                    setView(key);
                    setPage(1);
                  }}
                >
                  {VIEWS[key]} {found.filter(inView[key]).length}
                </Button>
              ))}
            </div>
            <Button
              className="sm:ml-auto"
              disabled={!adjustment || totals.products === 0 || loading}
              onClick={() => {
                setChecked(false);
                setConfirmId(newRequestId());
              }}
            >
              Review and confirm
            </Button>
          </div>

          <Card>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8">
                      <Checkbox
                        aria-label="Select all eligible products"
                        title="Select all eligible products"
                        disabled={eligible.length === 0}
                        checked={
                          allSelected
                            ? true
                            : eligible.some((row) => row.selected)
                              ? "indeterminate"
                              : false
                        }
                        onCheckedChange={() =>
                          setUnselected(
                            allSelected
                              ? new Set(eligible.map((row) => row.product.id))
                              : new Set(),
                          )
                        }
                      />
                    </TableHead>
                    <TableHead>Product</TableHead>
                    <TableHead>Format</TableHead>
                    <TableHead className="text-right">Current price</TableHead>
                    <TableHead className="text-right">New price</TableHead>
                    <TableHead>Old margin</TableHead>
                    <TableHead>New margin</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                {visible.map((row) => (
                  <TableBody key={row.product.id} className="border-b last:border-0">
                    {row.lines.map((line, index) => {
                      const text = lineNote(line, row.selected);
                      return (
                        <TableRow
                          key={line.current.format}
                          className="border-0 *:align-top"
                        >
                          {index === 0 ? (
                            <>
                              <TableCell rowSpan={row.lines.length}>
                                <Checkbox
                                  className="mt-0.5"
                                  aria-label={`Change ${row.product.name}`}
                                  checked={row.selected}
                                  disabled={row.product.bulkPricing === "PROTECTED"}
                                  onCheckedChange={(on) =>
                                    select(row.product, on === true)
                                  }
                                />
                              </TableCell>
                              <TableCell rowSpan={row.lines.length}>
                                <div className="max-w-64 whitespace-normal font-medium">
                                  {row.product.name}
                                </div>
                                <div className="text-xs text-muted-foreground">
                                  {row.product.sku}
                                </div>
                              </TableCell>
                            </>
                          ) : null}
                          <TableCell>{PRICE_FORMAT_LABELS[line.current.format]}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {peso(line.current.price)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            <span className={line.changes ? "font-semibold" : undefined}>
                              {peso(line.price)}
                            </span>
                            {text ? (
                              <div className="text-xs text-amber-700 dark:text-amber-300">
                                {text}
                              </div>
                            ) : null}
                          </TableCell>
                          <TableCell>
                            <MarginBadge
                              margin={line.current.margin}
                              thresholds={thresholds}
                            />
                          </TableCell>
                          <TableCell>
                            <MarginBadge margin={line.margin} thresholds={thresholds} />
                          </TableCell>
                          {index === 0 ? (
                            <TableCell rowSpan={row.lines.length}>{status(row)}</TableCell>
                          ) : null}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                ))}
                {visible.length === 0 ? (
                  <TableBody>
                    <TableRow>
                      <TableCell
                        colSpan={8}
                        className="py-8 text-center text-muted-foreground"
                      >
                        {loading ? "Loading products…" : "No products match."}
                      </TableCell>
                    </TableRow>
                  </TableBody>
                ) : null}
              </Table>
              {lastPage > 1 ? (
                <div className="flex items-center justify-between pt-3">
                  <p className="text-sm text-muted-foreground">
                    Page {currentPage} of {lastPage}
                  </p>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={currentPage <= 1}
                      onClick={() => setPage(currentPage - 1)}
                    >
                      Previous
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={currentPage >= lastPage}
                      onClick={() => setPage(currentPage + 1)}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </>
      )}

      <AlertDialog
        open={!!overriding}
        onOpenChange={(open) => !open && setOverriding(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Change {overriding?.name} anyway?</AlertDialogTitle>
            <AlertDialogDescription>
              It is excluded from bulk changes. It will be part of this one only,
              and the price history will show that you overrode the exclusion.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it excluded</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (overriding) toggle(setOverridden, overriding.id, true);
              }}
            >
              Include it this time
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={!!confirmId}
        onOpenChange={(open) => !open && cancel()}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              Change {totals.prices} {totals.prices === 1 ? "price" : "prices"} in{" "}
              {label}?
            </DialogTitle>
            <DialogDescription>
              Registers use the new prices after their next sync. Costs stay the
              same.
            </DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Adjustment</dt>
            <dd className="font-medium">
              {adjustment ? adjustmentLabel(adjustment) : ""} (
              {formats
                .map((key) => PRICE_FORMAT_LABELS[key].toLowerCase())
                .join(", ")}
              )
            </dd>
            <dt className="text-muted-foreground">Products</dt>
            <dd>{totals.products}</dd>
            <dt className="text-muted-foreground">Average margin</dt>
            <dd>
              {marginText(totals.before)} → {marginText(totals.after)}
            </dd>
            <dt className="text-muted-foreground">Price difference</dt>
            <dd>{signedPeso(totals.difference)} in total</dd>
            <dt className="text-muted-foreground">Left alone</dt>
            <dd>
              {totals.protected} protected, {totals.excluded} excluded,{" "}
              {totals.unselected} not selected
            </dd>
            {totals.overridden > 0 ? (
              <>
                <dt className="text-muted-foreground">Overridden</dt>
                <dd>
                  {totals.overridden} excluded{" "}
                  {totals.overridden === 1 ? "product" : "products"} will change
                </dd>
              </>
            ) : null}
          </dl>
          {warnings.length > 0 ? (
            <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
              <ul className="list-disc pl-5">
                {warnings.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
              <Label>
                <Checkbox
                  checked={checked}
                  onCheckedChange={(on) => setChecked(on === true)}
                />
                I checked these products
              </Label>
            </div>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor="bulk-note">Reason (optional)</Label>
            <Textarea
              id="bulk-note"
              value={note}
              maxLength={1000}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Why are the prices changing?"
            />
          </div>
          {unanswered ? (
            <p role="alert" className="text-sm text-red-600">
              The server did not answer, so the prices may already be changed.
              Try again to finish. They will not be changed twice.
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={saving}
              onClick={cancel}
            >
              {unanswered ? "Close and check prices" : "Cancel"}
            </Button>
            <Button
              disabled={saving || (warnings.length > 0 && !checked)}
              onClick={apply}
            >
              {saving
                ? "Saving…"
                : unanswered
                  ? "Try again"
                  : `Change ${totals.prices} ${totals.prices === 1 ? "price" : "prices"}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
