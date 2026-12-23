"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { endOfDay, format, startOfDay } from "date-fns";
import type { DateRange } from "react-day-picker";
import { IconCalendar } from "@tabler/icons-react";
import {
  apiClient,
  type InventoryShortage,
  type ShortagePage,
  type ShortageStatus,
} from "@/lib/api-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
  ERROR_MESSAGES,
  showErrorFromException,
  showSuccessToast,
} from "@/lib/toast-utils";

const PAGE_SIZE = 20;
const ALL = "ALL";

const STATUS: Record<
  ShortageStatus,
  { label: string; variant: "destructive" | "default" | "secondary" | "outline" }
> = {
  PENDING: { label: "Pending review", variant: "destructive" },
  ACKNOWLEDGED: { label: "Acknowledged", variant: "default" },
  RESOLVED: { label: "Resolved", variant: "secondary" },
  DISMISSED: { label: "Dismissed", variant: "outline" },
};

const RESOLUTION: Record<string, string> = {
  VERIFIED: "No stock change",
  DEDUCTED: "Deducted from stock",
  COUNTED: "Stock counted",
  SALE_REVERSED: "Sale voided or exchanged",
};

type Action = "acknowledge" | "resolve" | "deduct" | "dismiss" | "note";

const DONE: Record<Action, string> = {
  acknowledge: "Shortage acknowledged",
  resolve: "Shortage resolved",
  deduct: "Shortage resolved and stock deducted",
  dismiss: "Shortage dismissed",
  note: "Note added",
};

function dateTime(value: string) {
  return format(new Date(value), "MMM d, yyyy h:mm a");
}

export function ShortagesPanel({
  isAdmin,
  onChanged,
}: {
  isAdmin: boolean;
  onChanged: () => void;
}) {
  const [result, setResult] = useState<ShortagePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<string>("PENDING");
  const [cashierId, setCashierId] = useState(ALL);
  const [search, setSearch] = useState("");
  const [range, setRange] = useState<DateRange | undefined>();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<InventoryShortage | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const requestSeq = useRef(0);
  /** Stock when the dialog read it, or null when it is not known or tracked. */
  const [stock, setStock] = useState<{
    quantity: number;
    readAt: number;
    /** Server time of that number. Missing on older servers. */
    serverReadAt?: string;
  } | null>(null);
  const [counted, setCounted] = useState("");

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const next = await apiClient.getInventoryShortages({
        page,
        limit: PAGE_SIZE,
        status: status === ALL ? undefined : (status as ShortageStatus),
        cashierId: cashierId === ALL ? undefined : cashierId,
        search: search.trim() || undefined,
        startDate: range?.from
          ? startOfDay(range.from).toISOString()
          : undefined,
        endDate: range?.from
          ? endOfDay(range.to ?? range.from).toISOString()
          : undefined,
      });
      if (seq !== requestSeq.current) return;
      const lastPage = Math.max(1, Math.ceil(next.total / PAGE_SIZE));
      if (page > lastPage) {
        setPage(lastPage);
        return;
      }
      setResult(next);
    } catch (error) {
      if (seq !== requestSeq.current) return;
      showErrorFromException(error, ERROR_MESSAGES.LOAD_FAILED("shortages"));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [page, status, cashierId, search, range]);

  useEffect(() => {
    const timer = setTimeout(load, search.trim() ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, search]);

  const filter = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setPage(1);
  };

  const selectedId = selected?.id;
  const productId = selected?.productId;
  useEffect(() => {
    setStock(null);
    setCounted("");
    if (!isAdmin || !selectedId || !productId) return;
    let cancelled = false;
    const readAt = Date.now();
    apiClient
      .getLiveStock(productId)
      .then(({ stockQuantity, readAt: serverReadAt }) => {
        if (!cancelled) setStock({ quantity: stockQuantity, readAt, serverReadAt });
      })
      // Deleted or unlimited products have no stock to count.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isAdmin, selectedId, productId]);

  const openDetails = (row: InventoryShortage) => {
    setSelected(row);
    setNote("");
  };

  const typedCount = counted.trim();
  const count = /^\d{1,9}$/.test(typedCount) ? Number(typedCount) : null;
  const countError = typedCount !== "" && count == null;
  const openUnits = selected?.openQuantity ?? 0;
  const cannotDeduct = count != null && count < openUnits;

  const run = async (action: Action) => {
    if (!selected) return;
    setBusy(true);
    try {
      const text = note.trim() || undefined;
      const saved =
        action === "acknowledge"
          ? await apiClient.acknowledgeShortage(selected.id, text)
          : action === "dismiss"
            ? await apiClient.dismissShortage(selected.id, text)
            : action === "note"
              ? await apiClient.addShortageNote(selected.id, text ?? "")
              : await apiClient.resolveShortage(
                  selected.id,
                  {
                    deductStock: action === "deduct",
                    note: text,
                    ...(stock && count != null
                      ? {
                          countedQuantity: count,
                          systemQuantity: stock.quantity,
                          stockReadAt: stock.serverReadAt,
                          countedAgoMs: Date.now() - stock.readAt,
                        }
                      : {}),
                  },
                );
      showSuccessToast(DONE[action]);
      setNote("");
      if (action === "note") setSelected(saved);
      else setSelected(null);
      onChanged();
      await load();
    } catch (error) {
      showErrorFromException(error, ERROR_MESSAGES.UPDATE_FAILED("shortage"));
    } finally {
      setBusy(false);
    }
  };

  const rows = result?.data ?? [];
  const total = result?.total ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const isOpen =
    selected?.status === "PENDING" || selected?.status === "ACKNOWLEDGED";

  return (
    <div className="space-y-4" aria-busy={loading}>
      <p className="text-muted-foreground">
        Sales that took more than the recorded stock. The sale went through and
        stock stopped at 0.
      </p>

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <Input
          value={search}
          onChange={(event) => filter(setSearch)(event.target.value)}
          placeholder="Product, SKU, barcode, or order number"
          aria-label="Search shortages"
          className="w-full sm:w-72"
        />
        <Select value={status} onValueChange={filter(setStatus)}>
          <SelectTrigger className="w-full sm:w-44" aria-label="Status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All statuses</SelectItem>
            {Object.entries(STATUS).map(([value, { label }]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={cashierId} onValueChange={filter(setCashierId)}>
          <SelectTrigger className="w-full sm:w-44" aria-label="Cashier">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All cashiers</SelectItem>
            {(result?.cashiers ?? []).map((cashier) => (
              <SelectItem key={cashier.id} value={cashier.id}>
                {cashier.name || "Unknown"}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" className="w-full sm:w-auto justify-start">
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

      <Card>
        <CardHeader>
          <CardTitle>
            {result?.shortageUnits ?? 0} units short on {total}{" "}
            {total === 1 ? "record" : "records"}
          </CardTitle>
          <CardDescription>
            {result?.openUnits ?? 0} units not yet accounted for. Totals follow
            the filters above.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead>Sale</TableHead>
                <TableHead>Location</TableHead>
                <TableHead>Cashier</TableHead>
                <TableHead className="text-right">Sold</TableHead>
                <TableHead className="text-right">Stock before</TableHead>
                <TableHead className="text-right">Deducted</TableHead>
                <TableHead className="text-right">Short</TableHead>
                <TableHead>Status</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <div className="font-medium">{row.productName}</div>
                    <div className="text-xs text-muted-foreground">
                      {[row.sku, row.barcode].filter(Boolean).join(" · ")}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Link
                      href={`/orders?order=${row.orderId}`}
                      className="underline underline-offset-4"
                    >
                      {row.orderNumber}
                    </Link>
                    <div className="text-xs text-muted-foreground">
                      {dateTime(row.soldAt)}
                    </div>
                  </TableCell>
                  <TableCell>
                    {[row.location, row.terminalName]
                      .filter(Boolean)
                      .join(" · ") || "—"}
                  </TableCell>
                  <TableCell>{row.cashierName || "—"}</TableCell>
                  <TableCell className="text-right">{row.quantitySold}</TableCell>
                  <TableCell className="text-right">{row.stockBefore}</TableCell>
                  <TableCell className="text-right">
                    {row.quantityDeducted}
                  </TableCell>
                  <TableCell className="text-right font-semibold text-red-600">
                    {row.shortageQuantity}
                  </TableCell>
                  <TableCell>
                    <Badge variant={STATUS[row.status].variant}>
                      {STATUS[row.status].label}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openDetails(row)}
                    >
                      Review
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={10}
                    className="py-8 text-center text-muted-foreground"
                  >
                    {loading ? "Loading shortages…" : "No shortages found."}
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
        open={!!selected}
        onOpenChange={(open) => !open && !busy && setSelected(null)}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          {selected ? (
            <>
              <DialogHeader>
                <DialogTitle>{selected.productName}</DialogTitle>
                <DialogDescription>
                  Sold {selected.quantitySold} with {selected.stockBefore} in
                  stock, so {selected.shortageQuantity} were short.{" "}
                  {selected.openQuantity} not yet accounted for.
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge variant={STATUS[selected.status].variant}>
                    {STATUS[selected.status].label}
                  </Badge>
                  {selected.resolution ? (
                    <span className="text-muted-foreground">
                      {RESOLUTION[selected.resolution]}
                    </span>
                  ) : null}
                  <Link
                    href={`/orders?order=${selected.orderId}`}
                    className="underline underline-offset-4"
                  >
                    View sale {selected.orderNumber}
                  </Link>
                </div>

                {selected.activity.length > 0 ? (
                  <ul className="space-y-2 border-l pl-3 text-sm">
                    {selected.activity.map((entry, index) => (
                      <li key={index}>
                        <div>{entry.action}</div>
                        {entry.note ? (
                          <div className="whitespace-pre-wrap">{entry.note}</div>
                        ) : null}
                        <div className="text-xs text-muted-foreground">
                          {entry.userName} · {dateTime(entry.at)}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : null}

                <div className="space-y-2">
                  <Label htmlFor="shortage-note">Note</Label>
                  <Textarea
                    id="shortage-note"
                    value={note}
                    maxLength={1000}
                    onChange={(event) => setNote(event.target.value)}
                    placeholder="What caused the difference?"
                  />
                </div>

                {isOpen && stock ? (
                  <div className="space-y-2">
                    <Label htmlFor="shortage-count">Counted stock (optional)</Label>
                    <Input
                      id="shortage-count"
                      type="number"
                      inputMode="numeric"
                      min="0"
                      step="1"
                      className="w-32"
                      value={counted}
                      aria-invalid={countError}
                      aria-describedby="shortage-count-help"
                      onChange={(event) => setCounted(event.target.value)}
                    />
                    <p
                      id="shortage-count-help"
                      className="text-sm text-muted-foreground"
                    >
                      {countError
                        ? "Enter a whole number, 0 or more."
                        : `The system has ${stock.quantity}. Leave this blank if you did not count.`}
                    </p>
                  </div>
                ) : null}

                {isOpen && count != null ? (
                  <ul className="space-y-1 rounded-md border p-3 text-sm">
                    <li>
                      <strong>Resolve</strong> sets stock to{" "}
                      <strong>{count}</strong>. Use it if you counted after this
                      sale. It also covers any other open shortage of this
                      product.
                    </li>
                    {openUnits > 0 ? (
                      <li>
                        {cannotDeduct ? (
                          `You counted fewer than the ${openUnits} to deduct.`
                        ) : (
                          <>
                            <strong>Resolve and deduct {openUnits}</strong> sets
                            stock to <strong>{count - openUnits}</strong>. Use it
                            if you counted before this sale.
                          </>
                        )}
                      </li>
                    ) : null}
                  </ul>
                ) : isOpen && selected.openQuantity > 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Use <strong>Resolve</strong> if stock is already right. Use{" "}
                    <strong>
                      Resolve and deduct {selected.openQuantity}
                    </strong>{" "}
                    if the units came from a delivery entered after this sale.
                  </p>
                ) : null}
              </div>

              <DialogFooter className="flex-wrap">
                <Button
                  variant="outline"
                  disabled={busy || !note.trim()}
                  onClick={() => run("note")}
                >
                  Add note
                </Button>
                {isOpen && isAdmin ? (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => run("dismiss")}
                  >
                    Dismiss
                  </Button>
                ) : null}
                {selected.status === "PENDING" ? (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => run("acknowledge")}
                  >
                    Acknowledge
                  </Button>
                ) : null}
                {isOpen && selected.openQuantity > 0 ? (
                  <Button
                    variant="outline"
                    disabled={busy || countError || cannotDeduct}
                    onClick={() => run("deduct")}
                  >
                    Resolve and deduct {selected.openQuantity}
                  </Button>
                ) : null}
                {isOpen ? (
                  <Button
                    disabled={busy || countError}
                    onClick={() => run("resolve")}
                  >
                    Resolve
                  </Button>
                ) : null}
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
