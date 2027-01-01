"use client";

import { useMemo, useState, type Dispatch, type SetStateAction } from "react";
import {
  applyMarkup,
  bundleFormats,
  categoryKey,
  grossMargin,
  isBundleFormat,
  marginLevel,
  markupPercent,
  PRICE_FORMAT_GROUPS,
  PRICE_GROUP_LABELS,
  priceFormatGroup,
  priceFormatLabel,
  productPricing,
  roundMoney,
  type BulkPricingRule,
  type FormatPricing,
  type MarginLevel,
  type MarginThresholds,
  type PriceFormat,
  type PriceFormatGroup,
} from "@pos/shared-utils";
import { BulkRuleBadge, BulkRuleMenu } from "@/components/pricing/bulk-rule";
import { MARGIN_LEVELS, MarginBadge, marginText } from "@/components/pricing/margin-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import {
  TableArea,
  TablePager,
} from "@/components/table-area";
import { Textarea } from "@/components/ui/textarea";
import { apiClient, type PricingProduct } from "@/lib/api-client";
import { categoryOptions, peso, signedPeso } from "@/lib/pricing";
import {
  ERROR_MESSAGES,
  showErrorFromException,
  showSuccessToast,
} from "@/lib/toast-utils";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 20;
const ALL = "ALL";
const NONE = "NONE";
const LEVEL_ORDER = Object.keys(MARGIN_LEVELS) as MarginLevel[];
const LOW_LEVELS: MarginLevel[] = ["NEGATIVE", "CRITICAL", "LOW"];

type Sort = "name" | "lowest" | "highest";
/** Prices being typed, by product and format. */
export type PriceDrafts = Record<string, Partial<Record<PriceFormat, string>>>;

interface Edit {
  pricing: FormatPricing;
  newPrice: number;
  newMargin: number | null;
  error: string | null;
}

/** What a typed price would do, or null when it is blank or unchanged. */
function readEdit(pricing: FormatPricing, draft: string | undefined): Edit | null {
  const text = draft?.trim();
  if (!text) return null;
  const typed = Number(text);
  const newPrice = roundMoney(typed);
  if (newPrice === pricing.price && typed === newPrice) return null;
  const error =
    !Number.isFinite(typed) || newPrice <= 0
      ? "Enter a price above 0"
      : typed !== newPrice
        ? "Use at most two decimals"
        : pricing.cost != null && newPrice < pricing.cost
          ? `Below the cost of ${peso(pricing.cost)}`
          : null;
  return { pricing, newPrice, newMargin: grossMargin(newPrice, pricing.cost), error };
}

/**
 * The markup of the price next to it. Typing one works out that price from
 * the cost; what is saved is the price.
 */
function MarkupInput({
  label,
  price,
  cost,
  onPrice,
}: {
  label: string;
  price: number;
  cost: number | null;
  /** The new price, or null to go back to the saved one. */
  onPrice: (price: number | null) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const markup = markupPercent(price, cost);
  return (
    <label className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
      <Input
        type="number"
        inputMode="decimal"
        step="0.01"
        className="h-7 w-20 text-right text-xs tabular-nums md:text-xs"
        aria-label={label}
        title={cost == null ? "Add a cost to use a markup" : undefined}
        disabled={cost == null}
        value={text ?? markup?.toFixed(2) ?? ""}
        onChange={(event) => {
          const typed = event.target.value;
          setText(typed);
          onPrice(
            typed.trim() === "" || cost == null
              ? null
              : applyMarkup(cost, Number(typed)),
          );
        }}
        onBlur={() => setText(null)}
      />
      % markup
    </label>
  );
}

export function PriceTable({
  products,
  loading,
  thresholds,
  lowOnly,
  isAdmin,
  drafts,
  setDrafts,
  onSaved,
  onReload,
}: {
  products: PricingProduct[];
  loading: boolean;
  thresholds: MarginThresholds;
  /** Only products with a negative, critical, or low margin. */
  lowOnly: boolean;
  /** Admins decide which products bulk changes may touch. */
  isAdmin: boolean;
  /** Kept by the page, so changing tabs does not lose them. */
  drafts: PriceDrafts;
  setDrafts: Dispatch<SetStateAction<PriceDrafts>>;
  onSaved: (id: string, prices: Partial<PricingProduct>) => void;
  onReload: () => Promise<void>;
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState(ALL);
  const [supplier, setSupplier] = useState(ALL);
  const [format, setFormat] = useState<PriceFormatGroup | typeof ALL>(ALL);
  const [level, setLevel] = useState<MarginLevel | typeof ALL>(ALL);
  const [sort, setSort] = useState<Sort>(lowOnly ? "lowest" : "name");
  const [page, setPage] = useState(1);
  /** The products whose new prices are about to be saved. */
  const [confirming, setConfirming] = useState<PricingProduct[] | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const categories = useMemo(
    () => categoryOptions(products).filter(([key]) => key),
    [products],
  );

  const suppliers = useMemo(() => {
    const names = new Map<string, string>();
    for (const { supplier: entry } of products) {
      if (entry) names.set(entry.id, entry.name);
    }
    return [...names].sort((a, b) => a[1].localeCompare(b[1]));
  }, [products]);

  /** Everything but the level, so the level counts follow the other filters. */
  const matching = useMemo(() => {
    const terms = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return products.flatMap((product) => {
      if (
        category !== ALL &&
        categoryKey(product.category) !== (category === NONE ? "" : category)
      ) {
        return [];
      }
      if (
        supplier !== ALL &&
        (product.supplier?.id ?? NONE) !== supplier
      ) {
        return [];
      }
      const text =
        `${product.name} ${product.sku} ${product.barcode ?? ""} ${product.category ?? ""}`.toLowerCase();
      if (!terms.every((term) => text.includes(term))) return [];

      const pricing = productPricing(product);
      const shown = pricing.filter(
        (entry) => format === ALL || priceFormatGroup(entry.format) === format,
      );
      if (format !== ALL && shown.length === 0) return [];
      const levels = new Set(
        shown.map((entry) => marginLevel(entry.margin, thresholds)),
      );
      if (lowOnly && !LOW_LEVELS.some((entry) => levels.has(entry))) return [];
      const margins = shown.flatMap((entry) =>
        entry.margin == null ? [] : [entry.margin],
      );
      return [{ product, pricing, levels, margins }];
    });
  }, [products, search, category, supplier, format, thresholds, lowOnly]);

  const counts = useMemo(() => {
    const result = new Map<MarginLevel, number>();
    for (const { levels } of matching) {
      for (const entry of levels) result.set(entry, (result.get(entry) ?? 0) + 1);
    }
    return result;
  }, [matching]);

  const rows = useMemo(() => {
    const filtered =
      level === ALL ? matching : matching.filter(({ levels }) => levels.has(level));
    if (sort === "name") return filtered;
    // Products without a margin always go last.
    return [...filtered].sort((a, b) => {
      if (!a.margins.length || !b.margins.length) {
        return b.margins.length - a.margins.length;
      }
      return sort === "lowest"
        ? Math.min(...a.margins) - Math.min(...b.margins)
        : Math.max(...b.margins) - Math.max(...a.margins);
    });
  }, [matching, level, sort]);

  const lastPage = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const currentPage = Math.min(page, lastPage);
  const visible = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  // The column is only there for a store that bundles.
  const columns = PRICE_FORMAT_GROUPS.filter(
    (key) =>
      key !== "BUNDLE" ||
      products.some((product) => bundleFormats(product).length > 0),
  );

  const editsOf = (product: PricingProduct) => {
    const typed = drafts[product.id];
    if (!typed) return [];
    return productPricing(product).flatMap((entry) => {
      const edit = readEdit(entry, typed[entry.format]);
      return edit ? [edit] : [];
    });
  };
  const unsaved = products.filter((product) => editsOf(product).length > 0);
  const needFixing = unsaved.filter((product) =>
    editsOf(product).some((edit) => edit.error),
  );
  const ready = unsaved.filter((product) => !needFixing.includes(product));

  const filter = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setPage(1);
  };

  const discard = (ids: string[]) =>
    setDrafts((current) => {
      const next = { ...current };
      for (const id of ids) delete next[id];
      return next;
    });

  const askToSave = (chosen: PricingProduct[]) => {
    setNote("");
    setConfirming(chosen);
  };
  const single = confirming?.length === 1 ? confirming[0] : null;
  const edits = (confirming ?? []).flatMap((product) =>
    editsOf(product).map((edit) => ({ ...edit, product })),
  );

  async function save() {
    if (!confirming) return;
    setSaving(true);
    try {
      const reason = note.trim() || undefined;
      const entries = confirming.map((product) => ({
        productId: product.id,
        expectedCost: Number(product.cost) || 0,
        changes: editsOf(product).map(({ pricing, newPrice }) => ({
          format: pricing.format,
          expectedPrice: pricing.price,
          newPrice,
        })),
      }));
      if (single) {
        const { expectedCost, changes } = entries[0];
        onSaved(
          single.id,
          await apiClient.changePrices(single.id, {
            expectedCost,
            changes,
            note: reason,
          }),
        );
      } else {
        const saved = await apiClient.changeAllPrices({
          products: entries,
          note: reason,
        });
        for (const prices of saved) onSaved(prices.id, prices);
      }
      discard(confirming.map((product) => product.id));
      showSuccessToast(
        `New prices saved for ${single ? single.name : `${confirming.length} products`}`,
      );
      setConfirming(null);
    } catch (error) {
      showErrorFromException(error, ERROR_MESSAGES.UPDATE_FAILED("price"));
      // Show the numbers it was refused for. What was typed is kept.
      setConfirming(null);
      await onReload();
    } finally {
      setSaving(false);
    }
  }

  function priceCells(
    product: PricingProduct,
    pricing: FormatPricing[],
    group: PriceFormatGroup,
  ) {
    const entries = pricing.filter(
      (entry) => priceFormatGroup(entry.format) === group,
    );
    if (entries.length === 0) {
      return (
        <TableCell key={group} className="text-center text-muted-foreground">
          —
        </TableCell>
      );
    }
    return (
      <TableCell key={group} className="space-y-3 align-top">
        {entries.map((entry) => priceInputs(product, entry))}
      </TableCell>
    );
  }

  function priceInputs(product: PricingProduct, entry: FormatPricing) {
    const key = entry.format;
    const label = priceFormatLabel(key);
    const draft = drafts[product.id]?.[key];
    const edit = readEdit(entry, draft);
    const setDraft = (value: string | null) =>
      setDrafts((current) => {
        const mine = { ...current[product.id] };
        if (value == null) delete mine[key];
        else mine[key] = value;
        return { ...current, [product.id]: mine };
      });
    return (
      <div key={key}>
        {isBundleFormat(key) ? (
          <div className="mb-1 text-xs font-medium">{label}</div>
        ) : null}
        <div className="flex items-center gap-2">
          <Input
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0.01"
            className="h-8 w-28 text-right tabular-nums"
            aria-label={`${label} price of ${product.name}`}
            aria-invalid={!!edit?.error}
            value={draft ?? entry.price.toFixed(2)}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => {
              if (draft !== undefined && !edit) setDraft(null);
            }}
          />
          <MarginBadge
            margin={edit && edit.newPrice > 0 ? edit.newMargin : entry.margin}
            thresholds={thresholds}
          />
        </div>
        <MarkupInput
          label={`${label} markup percent of ${product.name}`}
          price={edit ? edit.newPrice : entry.price}
          cost={entry.cost}
          onPrice={(price) => setDraft(price == null ? null : price.toFixed(2))}
        />
        <div className="mt-1 text-xs text-muted-foreground">
          {edit?.error ? (
            <span className="text-red-600">{edit.error}</span>
          ) : edit ? (
            `Was ${peso(entry.price)} (${signedPeso(roundMoney(edit.newPrice - entry.price))})`
          ) : key === "UNIT" ? null : (
            `${entry.quantity} pcs${entry.cost == null ? "" : `, cost ${peso(entry.cost)}`}`
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4" aria-busy={loading}>
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <Input
          value={search}
          onChange={(event) => filter(setSearch)(event.target.value)}
          placeholder="Product, SKU, barcode, or category"
          aria-label="Search products"
          className="w-full sm:w-72"
        />
        <Select value={category} onValueChange={filter(setCategory)}>
          <SelectTrigger className="w-full sm:w-44" aria-label="Category">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All categories</SelectItem>
            {categories.map(([key, label]) => (
              <SelectItem key={key} value={key}>
                {label}
              </SelectItem>
            ))}
            <SelectItem value={NONE}>Uncategorized</SelectItem>
          </SelectContent>
        </Select>
        <Select value={supplier} onValueChange={filter(setSupplier)}>
          <SelectTrigger className="w-full sm:w-44" aria-label="Supplier">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All suppliers</SelectItem>
            {suppliers.map(([id, name]) => (
              <SelectItem key={id} value={id}>
                {name}
              </SelectItem>
            ))}
            <SelectItem value={NONE}>No supplier</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={format}
          onValueChange={(value) => filter(setFormat)(value as PriceFormatGroup | typeof ALL)}
        >
          <SelectTrigger className="w-full sm:w-40" aria-label="Selling format">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All formats</SelectItem>
            {PRICE_FORMAT_GROUPS.map((key) => (
              <SelectItem key={key} value={key}>
                {PRICE_GROUP_LABELS[key]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={sort} onValueChange={(value) => filter(setSort)(value as Sort)}>
          <SelectTrigger className="w-full sm:w-44" aria-label="Sort">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="name">Product name</SelectItem>
            <SelectItem value="lowest">Lowest margin</SelectItem>
            <SelectItem value="highest">Highest margin</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Margin level">
        <Button
          size="sm"
          variant={level === ALL ? "default" : "outline"}
          aria-pressed={level === ALL}
          onClick={() => filter(setLevel)(ALL)}
        >
          All {matching.length}
        </Button>
        {LEVEL_ORDER.filter((key) => !lowOnly || LOW_LEVELS.includes(key)).map((key) => (
          <Button
            key={key}
            size="sm"
            variant={level === key ? "default" : "outline"}
            aria-pressed={level === key}
            onClick={() => filter(setLevel)(key)}
          >
            {MARGIN_LEVELS[key].label} {counts.get(key) ?? 0}
          </Button>
        ))}
      </div>

      {unsaved.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-muted/40 px-4 py-2">
          <p className="mr-auto text-sm font-medium" role="status">
            {unsaved.length === 1
              ? `Unsaved prices on ${unsaved[0].name}.`
              : `Unsaved prices on ${unsaved.length} products.`}
            {needFixing.length > 0 ? (
              <span className="text-red-600">
                {" "}
                {needFixing.length} cannot be saved yet.
              </span>
            ) : null}
          </p>
          <Button size="sm" variant="ghost" onClick={() => setDrafts({})}>
            Discard all
          </Button>
          <Button
            size="sm"
            disabled={ready.length === 0}
            onClick={() => askToSave(ready)}
          >
            Save all
          </Button>
        </div>
      ) : null}

      <Card>
        <CardContent>
          <TableArea
            page={currentPage}
            pageCount={lastPage}
            resetKey={`${search}|${level}|${sort}`}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead className="text-right">Unit cost</TableHead>
                  {columns.map((key) => (
                    <TableHead key={key}>
                      {PRICE_GROUP_LABELS[key]} price, margin, and markup
                    </TableHead>
                  ))}
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map(({ product, pricing }) => {
                  const rowEdits = editsOf(product);
                  const cost = Number(product.cost) || 0;
                  return (
                    <TableRow key={product.id}>
                      <TableCell className="align-top">
                        <div className="max-w-64 whitespace-normal font-medium">
                          {product.name}{" "}
                          {product.status !== "ACTIVE" ? (
                            <Badge variant="outline">Inactive</Badge>
                          ) : null}{" "}
                          <BulkRuleBadge rule={product.bulkPricing} />
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {[product.sku, product.category?.trim()]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      </TableCell>
                      <TableCell className="pt-3.5 text-right align-top tabular-nums">
                        {cost > 0 ? peso(cost) : "—"}
                      </TableCell>
                      {columns.map((key) => priceCells(product, pricing, key))}
                      <TableCell className="text-right align-top">
                        <div className="flex justify-end gap-2">
                          {rowEdits.length > 0 ? (
                            <>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => discard([product.id])}
                              >
                                Undo
                              </Button>
                              <Button
                                size="sm"
                                disabled={rowEdits.some((edit) => edit.error)}
                                onClick={() => askToSave([product])}
                              >
                                Save
                              </Button>
                            </>
                          ) : null}
                          {isAdmin ? (
                            <BulkRuleMenu
                              product={product}
                              onChanged={(bulkPricing: BulkPricingRule) =>
                                onSaved(product.id, { bulkPricing })
                              }
                            />
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {visible.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={columns.length + 3}
                      className="py-8 text-center text-muted-foreground"
                    >
                      {loading ? "Loading prices…" : "No products match."}
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </TableArea>
          <TablePager
            page={currentPage}
            pageSize={PAGE_SIZE}
            total={rows.length}
            onPageChange={setPage}
            noun="products"
          />
        </CardContent>
      </Card>

      <Dialog
        open={!!confirming}
        onOpenChange={(open) => !open && !saving && setConfirming(null)}
      >
        <DialogContent
          className={cn(
            "max-h-[90vh] overflow-y-auto",
            single ? "sm:max-w-2xl" : "sm:max-w-4xl",
          )}
        >
          <DialogHeader>
            <DialogTitle>
              Change prices of{" "}
              {single ? single.name : `${confirming?.length ?? 0} products`}?
            </DialogTitle>
            <DialogDescription>
              Registers use the new prices after their next sync. The cost stays
              the same.
            </DialogDescription>
          </DialogHeader>
          {!single && needFixing.length > 0 ? (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
              <p className="font-medium">
                Not included, because the price has to be fixed first:
              </p>
              <ul className="max-h-24 overflow-y-auto">
                {needFixing.map((product) => (
                  <li key={product.id}>
                    {product.name}:{" "}
                    {editsOf(product)
                      .flatMap((edit) =>
                        edit.error
                          ? `${priceFormatLabel(edit.pricing.format)} — ${edit.error}`
                          : [],
                      )
                      .join(", ")}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <TableArea className="max-h-[45dvh] [&_[data-slot=table-header]]:bg-background">
            <Table>
              <TableHeader>
                <TableRow>
                  {single ? null : <TableHead>Product</TableHead>}
                  <TableHead>Format</TableHead>
                  <TableHead className="text-right">Current</TableHead>
                  <TableHead className="text-right">New</TableHead>
                  <TableHead className="text-right">Difference</TableHead>
                  <TableHead className="text-right">Markup</TableHead>
                  <TableHead>Margin</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {edits.map(({ product, pricing, newPrice, newMargin }) => (
                  <TableRow
                    key={`${product.id} ${pricing.format}`}
                    className="tabular-nums"
                  >
                    {single ? null : (
                      <TableCell className="min-w-40 whitespace-normal font-medium">
                        {product.name}
                      </TableCell>
                    )}
                    <TableCell>{priceFormatLabel(pricing.format)}</TableCell>
                    <TableCell className="text-right">{peso(pricing.price)}</TableCell>
                    <TableCell className="text-right font-semibold">
                      {peso(newPrice)}
                    </TableCell>
                    <TableCell className="text-right">
                      {signedPeso(roundMoney(newPrice - pricing.price))}
                    </TableCell>
                    <TableCell className="text-right">
                      {marginText(markupPercent(newPrice, pricing.cost))}
                    </TableCell>
                    <TableCell>
                      <span className="flex items-center gap-1">
                        <MarginBadge margin={pricing.margin} thresholds={thresholds} />
                        <span aria-label="to">→</span>
                        <MarginBadge margin={newMargin} thresholds={thresholds} />
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableArea>
          <div className="space-y-2">
            <Label htmlFor="price-note">Reason (optional)</Label>
            <Textarea
              id="price-note"
              value={note}
              maxLength={1000}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Why are the prices changing?"
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => setConfirming(null)}
            >
              Cancel
            </Button>
            <Button disabled={saving || edits.length === 0} onClick={save}>
              {saving ? "Saving…" : "Change prices"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
