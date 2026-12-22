"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { endOfDay, format, startOfDay } from "date-fns";
import type { DateRange } from "react-day-picker";
import { IconCalendar } from "@tabler/icons-react";
import {
  grossMargin,
  PRICE_FORMAT_LABELS,
  PRICE_FORMATS,
  type MarginThresholds,
  type PriceFormat,
} from "@pos/shared-utils";
import { MarginBadge } from "@/components/pricing/margin-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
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
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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
import {
  apiClient,
  type PriceChange,
  type PriceChangeMethod,
} from "@/lib/api-client";
import {
  ERROR_MESSAGES,
  showErrorFromException,
  showSuccessToast,
} from "@/lib/toast-utils";

const PAGE_SIZE = 20;
const ALL = "ALL";

const METHODS: Record<PriceChangeMethod, string> = {
  MANUAL: "Price & Margin",
  PRODUCT_FORM: "Product form",
  DELIVERY: "Delivery",
  RESTORE: "Restored",
  BULK: "Bulk change",
};

const peso = (value: number | null) =>
  value == null
    ? "—"
    : `₱${value.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function PriceHistoryPanel({
  isAdmin,
  thresholds,
  onRestored,
}: {
  isAdmin: boolean;
  thresholds: MarginThresholds;
  onRestored: () => void;
}) {
  const [rows, setRows] = useState<PriceChange[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [method, setMethod] = useState<string>(ALL);
  const [priceFormat, setPriceFormat] = useState<string>(ALL);
  const [range, setRange] = useState<DateRange | undefined>();
  const [batch, setBatch] = useState<{ id: string; label: string } | null>(null);
  const [page, setPage] = useState(1);
  const [restoring, setRestoring] = useState<PriceChange | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const next = await apiClient.getPriceHistory({
        page,
        limit: PAGE_SIZE,
        batchId: batch?.id,
        method: method === ALL ? undefined : (method as PriceChangeMethod),
        format: priceFormat === ALL ? undefined : (priceFormat as PriceFormat),
        search: search.trim() || undefined,
        startDate: range?.from ? startOfDay(range.from).toISOString() : undefined,
        endDate: range?.from
          ? endOfDay(range.to ?? range.from).toISOString()
          : undefined,
      });
      if (seq !== requestSeq.current) return;
      setRows(next.data);
      setTotal(next.total);
    } catch (error) {
      if (seq !== requestSeq.current) return;
      showErrorFromException(error, ERROR_MESSAGES.LOAD_FAILED("price history"));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [page, method, priceFormat, search, range, batch]);

  useEffect(() => {
    const timer = setTimeout(load, search.trim() ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, search]);

  const filter = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setPage(1);
  };

  async function restore() {
    if (!restoring || restoring.currentPrice == null) return;
    setBusy(true);
    try {
      await apiClient.restorePrice(restoring.id, {
        expectedPrice: restoring.currentPrice,
        note: note.trim() || undefined,
      });
      showSuccessToast(`Price restored for ${restoring.productName}`);
      onRestored();
    } catch (error) {
      showErrorFromException(error, ERROR_MESSAGES.UPDATE_FAILED("price"));
    } finally {
      setRestoring(null);
      setBusy(false);
      await load();
    }
  }

  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4" aria-busy={loading}>
      <p className="text-muted-foreground">
        Every selling price that changed, from this page, the product form, a
        delivery, or a bulk change. Entries are never edited or removed.
      </p>

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <Input
          value={search}
          onChange={(event) => filter(setSearch)(event.target.value)}
          placeholder="Product, SKU, category, or person"
          aria-label="Search price history"
          className="w-full sm:w-72"
        />
        <Select value={method} onValueChange={filter(setMethod)}>
          <SelectTrigger className="w-full sm:w-44" aria-label="Changed from">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Changed anywhere</SelectItem>
            {Object.entries(METHODS).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={priceFormat} onValueChange={filter(setPriceFormat)}>
          <SelectTrigger className="w-full sm:w-40" aria-label="Selling format">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All formats</SelectItem>
            {PRICE_FORMATS.map((key) => (
              <SelectItem key={key} value={key}>
                {PRICE_FORMAT_LABELS[key]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" className="w-full justify-start sm:w-auto">
              <IconCalendar className="mr-2 h-4 w-4" />
              {range?.from
                ? `${format(range.from, "MMM d, yyyy")} – ${format(range.to ?? range.from, "MMM d, yyyy")}`
                : "All dates"}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0">
            <Calendar mode="range" selected={range} onSelect={filter(setRange)} />
          </PopoverContent>
        </Popover>
        {range ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => filter(setRange)(undefined)}
          >
            Clear dates
          </Button>
        ) : null}
      </div>

      {batch ? (
        <p className="text-sm font-medium">
          Only prices changed by: {batch.label}.{" "}
          <Button
            variant="link"
            className="h-auto p-0"
            onClick={() => filter(setBatch)(null)}
          >
            Show all changes
          </Button>
        </p>
      ) : null}

      <Card>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Product</TableHead>
                <TableHead>Format</TableHead>
                <TableHead className="text-right">Old price</TableHead>
                <TableHead className="text-right">New price</TableHead>
                <TableHead>Margin</TableHead>
                <TableHead>Changed by</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    {format(new Date(row.createdAt), "MMM d, yyyy h:mm a")}
                  </TableCell>
                  <TableCell>
                    <div className="max-w-64 whitespace-normal font-medium">
                      {row.productName}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {[row.sku, row.category].filter(Boolean).join(" · ")}
                    </div>
                  </TableCell>
                  <TableCell>
                    {PRICE_FORMAT_LABELS[row.format]}
                    {row.format !== "UNIT" ? (
                      <div className="text-xs text-muted-foreground">
                        {row.newQuantity || row.previousQuantity} pcs
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {peso(row.previousPrice)}
                  </TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">
                    {peso(row.newPrice)}
                  </TableCell>
                  <TableCell>
                    <span className="flex items-center gap-1">
                      {row.previousPrice != null ? (
                        <MarginBadge
                          margin={row.previousMargin}
                          thresholds={thresholds}
                        />
                      ) : null}
                      <span aria-label="to">→</span>
                      {row.newPrice != null ? (
                        <MarginBadge margin={row.newMargin} thresholds={thresholds} />
                      ) : (
                        "Removed"
                      )}
                    </span>
                  </TableCell>
                  <TableCell>
                    <div>{row.changedByName}</div>
                    <Badge variant="outline">{METHODS[row.method]}</Badge>
                    {row.adjustment ? (
                      <div className="text-xs">
                        <Button
                          variant="link"
                          className="h-auto p-0 text-xs"
                          title="Show every price changed at once"
                          onClick={() =>
                            filter(setBatch)({
                              id: row.batchId,
                              label: `${row.adjustment!.label}, ${row.adjustment!.category ?? "Uncategorized"}`,
                            })
                          }
                        >
                          {row.adjustment.label} ({row.adjustment.priceCount})
                        </Button>
                        {row.adjustment.overridden ? (
                          <div className="text-muted-foreground">
                            Exclusion overridden
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {row.note ? (
                      <div className="max-w-64 whitespace-pre-wrap text-xs text-muted-foreground">
                        {row.note}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right">
                    {isAdmin && row.restorable ? (
                      <Button
                        variant="outline"
                        size="sm"
                        title={`Restore ${peso(row.previousPrice)}`}
                        onClick={() => {
                          setNote("");
                          setRestoring(row);
                        }}
                      >
                        Restore
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={8}
                    className="py-8 text-center text-muted-foreground"
                  >
                    {loading
                      ? "Loading price history…"
                      : "No price changes found. Changes are recorded from now on."}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
          {lastPage > 1 ? (
            <div className="flex items-center justify-between pt-3">
              <p className="text-sm text-muted-foreground">
                Page {page} of {lastPage}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setPage(page - 1)}
                >
                  Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= lastPage}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Dialog
        open={!!restoring}
        onOpenChange={(open) => !open && !busy && setRestoring(null)}
      >
        <DialogContent className="sm:max-w-md">
          {restoring ? (
            <>
              <DialogHeader>
                <DialogTitle>Restore {restoring.productName}?</DialogTitle>
                <DialogDescription>
                  The {PRICE_FORMAT_LABELS[restoring.format].toLowerCase()} price
                  goes from {peso(restoring.currentPrice)} to{" "}
                  {peso(restoring.previousPrice)}. This is added to the history as
                  a new change.
                </DialogDescription>
              </DialogHeader>
              <div className="flex items-center gap-2 text-sm">
                Margin at today&apos;s cost
                <MarginBadge
                  margin={grossMargin(
                    restoring.previousPrice ?? 0,
                    restoring.currentCost,
                  )}
                  thresholds={thresholds}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="restore-note">Reason (optional)</Label>
                <Textarea
                  id="restore-note"
                  value={note}
                  maxLength={1000}
                  onChange={(event) => setNote(event.target.value)}
                />
              </div>
              <DialogFooter>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => setRestoring(null)}
                >
                  Cancel
                </Button>
                <Button disabled={busy} onClick={restore}>
                  {busy ? "Restoring…" : "Restore price"}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
