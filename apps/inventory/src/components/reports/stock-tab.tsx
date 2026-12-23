"use client";

import { useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Figure } from "@/components/reports/figures";
import {
  ReportTable,
  type ReportColumn,
} from "@/components/reports/report-table";
import {
  count,
  dayRange,
  plural,
  reorderLines,
  unsoldLines,
  UNSOLD_DAYS,
  wholePeso,
  type BusinessReport,
  type ProductReport,
  type ReorderLine,
  type UnsoldLine,
} from "@/lib/reports";

const ALL = "ALL";
const NO_SUPPLIER = "No supplier";
const COVER_DAYS = [7, 14, 30];

function ProductName({ name, note }: { name: string; note: string }) {
  return (
    <div className="max-w-64">
      <p className="truncate font-medium">{name}</p>
      <p className="truncate text-xs text-muted-foreground">{note}</p>
    </div>
  );
}

function DaysLeft({ line }: { line: ReorderLine }) {
  if ((line.stock ?? 0) <= 0) return <Badge variant="destructive">Out</Badge>;
  if (line.daysLeft < 1) return <Badge variant="destructive">Today</Badge>;
  const days = plural(Math.floor(line.daysLeft), "day");
  return line.daysLeft < 3 ? <Badge variant="destructive">{days}</Badge> : days;
}

/** Stock as it is now, whatever dates are chosen on the page. */
export function StockTab({
  report,
  stock,
}: {
  report: BusinessReport;
  stock: ProductReport;
}) {
  const [cover, setCover] = useState(14);
  const [supplier, setSupplier] = useState(ALL);
  const { inventory } = report;

  const lines = reorderLines(stock.products, cover);
  const suppliers = [
    ...new Set(lines.map((line) => line.supplier ?? NO_SUPPLIER)),
  ].sort();
  // A shorter cover can leave the chosen supplier with nothing to order.
  const chosen = suppliers.includes(supplier) ? supplier : ALL;
  const shown = lines.filter(
    (line) => chosen === ALL || (line.supplier ?? NO_SUPPLIER) === chosen,
  );
  const orderCost = shown.reduce((sum, line) => sum + line.orderCost, 0);

  const out = lines.filter((line) => (line.stock ?? 0) <= 0);
  const missed = out.reduce(
    (sum, line) => sum + line.dailyRate * line.price,
    0,
  );
  const unsold = unsoldLines(stock.products, stock.today);
  const stuck = unsold.reduce((sum, line) => sum + line.value, 0);
  const usedPerDay = stock.products.reduce(
    (sum, product) =>
      product.active && product.stock != null
        ? sum + product.dailyRate * (product.cost ?? 0)
        : sum,
    0,
  );

  const reorderColumns: ReportColumn<ReorderLine>[] = [
    {
      label: "Product",
      sort: (line) => line.name,
      cell: (line) => (
        <ProductName name={line.name} note={line.supplier ?? NO_SUPPLIER} />
      ),
    },
    {
      label: "In stock",
      numeric: true,
      sort: (line) => line.stock,
      cell: (line) => count(line.stock ?? 0),
    },
    {
      label: "Sells per day",
      numeric: true,
      sort: (line) => line.dailyRate,
      cell: (line) => count(line.dailyRate),
    },
    {
      label: "Lasts",
      numeric: true,
      sort: (line) => line.daysLeft,
      cell: (line) => <DaysLeft line={line} />,
    },
    {
      label: "On the way",
      numeric: true,
      sort: (line) => line.incoming,
      cell: (line) => (line.incoming > 0 ? count(line.incoming) : "—"),
    },
    {
      label: "Order",
      numeric: true,
      sort: (line) => line.order,
      cell: (line) =>
        line.order > 0 ? (
          <span className="font-semibold">{count(line.order)}</span>
        ) : (
          "Enough coming"
        ),
    },
    {
      label: "Cost",
      numeric: true,
      sort: (line) => line.orderCost,
      cell: (line) =>
        line.order === 0
          ? "—"
          : line.cost
            ? wholePeso(line.orderCost)
            : "No cost",
    },
  ];

  const unsoldColumns: ReportColumn<UnsoldLine>[] = [
    {
      label: "Product",
      sort: (line) => line.name,
      cell: (line) => <ProductName name={line.name} note={line.sku} />,
    },
    {
      label: "In stock",
      numeric: true,
      sort: (line) => line.stock,
      cell: (line) => count(line.stock ?? 0),
    },
    {
      label: "Paid for it",
      numeric: true,
      sort: (line) => line.value,
      cell: (line) => (line.cost ? wholePeso(line.value) : "No cost"),
    },
    {
      label: "Last sold",
      numeric: true,
      sort: (line) => line.lastSoldDay,
      cell: (line) =>
        line.lastSoldDay
          ? dayRange(line.lastSoldDay, line.lastSoldDay)
          : "Never",
    },
  ];

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Your shelves right now. Selling speed comes from the last{" "}
        {stock.rateDays} days, whichever dates are chosen above.
      </p>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Figure label="Stock value" value={wholePeso(inventory.netValue)}>
          <p>What {plural(inventory.onHandCount, "product")} on hand cost you</p>
          {inventory.missingCostCount > 0 ? (
            <p className="text-amber-700">
              {plural(inventory.missingCostCount, "product")} with no cost not
              counted
            </p>
          ) : null}
        </Figure>
        <Figure
          label="Stock lasts"
          value={
            usedPerDay > 0
              ? plural(Math.round(inventory.netValue / usedPerDay), "day")
              : "—"
          }
        >
          <p>
            {usedPerDay > 0
              ? `You sell about ${wholePeso(usedPerDay)} of it a day, at cost`
              : "Needs a day of sales to work out"}
          </p>
        </Figure>
        <Figure
          label="Sold out"
          value={plural(out.length, "product")}
          tone={out.length > 0 ? "bad" : undefined}
        >
          <p>
            {out.length > 0
              ? `They usually bring in about ${wholePeso(missed)} a day`
              : "Everything that sells is on the shelf"}
          </p>
        </Figure>
        <Figure label="Not selling" value={wholePeso(stuck)}>
          <p>
            {plural(unsold.length, "product")} with no sale in {UNSOLD_DAYS}{" "}
            days
          </p>
        </Figure>
      </div>

      <Card>
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5">
              <CardTitle>Order soon</CardTitle>
              <CardDescription>
                {shown.length > 0
                  ? `${plural(shown.length, "product")} will run out within ${cover} days. Stocking up for ${cover} days costs about ${wholePeso(orderCost)}.`
                  : `Everything that sells will last ${cover} days.`}
              </CardDescription>
            </div>
            <Button variant="outline" size="sm" asChild>
              <Link href="/deliveries/new">New delivery</Link>
            </Button>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Select
              value={String(cover)}
              onValueChange={(value) => setCover(Number(value))}
            >
              <SelectTrigger aria-label="Stock up for" className="w-full sm:w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {COVER_DAYS.map((days) => (
                  <SelectItem key={days} value={String(days)}>
                    Stock up for {days} days
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {suppliers.length > 1 ? (
              <Select value={chosen} onValueChange={setSupplier}>
                <SelectTrigger aria-label="Supplier" className="w-full sm:w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All suppliers</SelectItem>
                  {suppliers.map((name) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>
        </CardHeader>
        <CardContent>
          <ReportTable
            key={`${cover} ${chosen}`}
            rows={shown}
            columns={reorderColumns}
            rowKey={(line) => line.id}
            empty="Nothing to order."
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Not selling</CardTitle>
          <CardDescription>
            On the shelf with no sale or delivery in {UNSOLD_DAYS} days. A lower
            price or a return to the supplier frees the money.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <ReportTable
            rows={unsold}
            columns={unsoldColumns}
            rowKey={(line) => line.id}
            empty="Everything on the shelf sold in the last month."
          />
          {inventory.archivedCount > 0 || inventory.unlimitedCount > 0 ? (
            <p className="text-xs text-muted-foreground">
              Stock value leaves out{" "}
              {[
                inventory.archivedCount > 0
                  ? `${plural(inventory.archivedCount, "archived product")} (${wholePeso(inventory.archivedValue)})`
                  : null,
                inventory.unlimitedCount > 0
                  ? plural(inventory.unlimitedCount, "unlimited product")
                  : null,
              ]
                .filter(Boolean)
                .join(" and ")}
              .
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
