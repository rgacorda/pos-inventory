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
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BarList, Change } from "@/components/reports/figures";
import {
  ReportTable,
  type ReportColumn,
} from "@/components/reports/report-table";
import {
  count,
  percent,
  plural,
  wholePeso,
  type BusinessReport,
  type ProductReport,
  type ReportProduct,
} from "@/lib/reports";

const ALL = "ALL";
const NO_CATEGORY = "No category";
const LOW_MARGIN = 10;

const change = (product: ReportProduct) =>
  product.current.sales - product.previous.sales;
const byProfit = (a: ReportProduct, b: ReportProduct) =>
  (b.current.profit ?? -Infinity) - (a.current.profit ?? -Infinity);

const VIEWS: Record<
  string,
  {
    label: string;
    compares?: boolean;
    show: (product: ReportProduct) => boolean;
    order: (a: ReportProduct, b: ReportProduct) => number;
  }
> = {
  sold: {
    label: "Most profit first",
    show: () => true,
    order: byProfit,
  },
  rising: {
    label: "Sales going up",
    compares: true,
    show: (product) => change(product) > 0,
    order: (a, b) => change(b) - change(a),
  },
  falling: {
    label: "Sales going down",
    compares: true,
    show: (product) => change(product) < 0,
    order: (a, b) => change(a) - change(b),
  },
  thin: {
    label: `Margin under ${LOW_MARGIN}%`,
    show: ({ current }) => current.margin != null && current.margin < LOW_MARGIN,
    order: (a, b) => (a.current.margin ?? 0) - (b.current.margin ?? 0),
  },
  uncosted: {
    label: "Sold with no cost",
    show: ({ current }) => current.uncostedUnits > 0,
    order: (a, b) => b.current.uncostedUnits - a.current.uncostedUnits,
  },
};

/** The fewest products that make 80% of the profit. */
function vitalFew(products: ReportProduct[]): number {
  const profits = products
    .map((product) => product.current.profit ?? 0)
    .filter((profit) => profit > 0)
    .sort((a, b) => b - a);
  const target = profits.reduce((sum, profit) => sum + profit, 0) * 0.8;
  let reached = 0;
  let needed = 0;
  for (const profit of profits) {
    if (reached >= target) break;
    reached += profit;
    needed += 1;
  }
  return needed;
}

export function ProductsTab({
  report,
  stock,
}: {
  report: BusinessReport;
  stock: ProductReport;
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState(ALL);
  const [viewKey, setViewKey] = useState("sold");

  const sold = stock.products.filter(
    ({ current, previous }) =>
      current.units !== 0 ||
      current.sales !== 0 ||
      (stock.comparable && previous.sales !== 0),
  );
  const soldNow = sold.filter((product) => product.current.units > 0);
  const few = vitalFew(soldNow);
  const productSales = sold.reduce(
    (sum, product) => sum + product.current.sales,
    0,
  );

  const categories = new Map<
    string,
    { sales: number; profit: number; costed: number }
  >();
  for (const { category: name, current } of sold) {
    const row = categories.get(name ?? NO_CATEGORY) ?? {
      sales: 0,
      profit: 0,
      costed: 0,
    };
    row.sales += current.sales;
    if (current.profit != null) {
      row.profit += current.profit;
      row.costed += current.sales;
    }
    categories.set(name ?? NO_CATEGORY, row);
  }

  const view =
    VIEWS[viewKey].compares && !stock.comparable ? VIEWS.sold : VIEWS[viewKey];
  const query = search.trim().toLowerCase();
  const rows = sold
    .filter(
      (product) =>
        view.show(product) &&
        (category === ALL || (product.category ?? NO_CATEGORY) === category) &&
        (!query ||
          product.name.toLowerCase().includes(query) ||
          product.sku.toLowerCase().includes(query)),
    )
    .sort(view.order);

  const columns: ReportColumn<ReportProduct>[] = [
    {
      label: "Product",
      sort: (product) => product.name,
      cell: (product) => (
        <div className="max-w-64">
          <p className="truncate font-medium">{product.name}</p>
          <p className="truncate text-xs text-muted-foreground">
            {product.sku}
            {product.category ? ` · ${product.category}` : ""}
          </p>
        </div>
      ),
    },
    {
      label: "Units",
      numeric: true,
      sort: (product) => product.current.units,
      cell: (product) => count(product.current.units),
    },
    {
      label: "Sales",
      numeric: true,
      sort: (product) => product.current.sales,
      cell: (product) => wholePeso(product.current.sales),
    },
    ...(stock.comparable
      ? [
          {
            label: "Change",
            numeric: true,
            sort: change,
            cell: (product: ReportProduct) => (
              <span className="text-xs">
                {product.previous.sales === 0 ? (
                  <Badge variant="outline">New sales</Badge>
                ) : (
                  <Change
                    current={product.current.sales}
                    previous={product.previous.sales}
                  />
                )}
              </span>
            ),
          },
        ]
      : []),
    {
      label: "Gross profit",
      numeric: true,
      sort: (product) => product.current.profit,
      cell: ({ current }) => (
        <span className={(current.profit ?? 0) < 0 ? "text-red-600" : ""}>
          {current.profit == null ? "No cost" : wholePeso(current.profit)}
          {current.profit != null && current.uncostedUnits > 0 ? (
            <span className="block text-xs text-amber-700">
              {plural(current.uncostedUnits, "unit")} with no cost
            </span>
          ) : null}
        </span>
      ),
    },
    {
      label: "Margin",
      numeric: true,
      sort: (product) => product.current.margin,
      cell: ({ current }) => (
        <span className={(current.margin ?? 0) < 0 ? "text-red-600" : ""}>
          {current.margin == null ? "—" : percent(current.margin)}
        </span>
      ),
    },
    {
      label: "In stock",
      numeric: true,
      sort: (product) => product.stock,
      cell: (product) =>
        !product.active ? (
          <Badge variant="outline">Not on sale</Badge>
        ) : product.stock == null ? (
          "Unlimited"
        ) : product.stock <= 0 ? (
          <Badge variant="destructive">Out</Badge>
        ) : (
          count(product.stock)
        ),
    },
  ];

  return (
    <div className="space-y-4">
      {categories.size > 1 ? (
        <Card>
          <CardHeader>
            <CardTitle>Categories</CardTitle>
            <CardDescription>
              Gross profit, and how much of each sale it is
            </CardDescription>
          </CardHeader>
          <CardContent>
            <BarList
              rows={[...categories]
                .sort(([, a], [, b]) => b.profit - a.profit)
                .map(([name, { sales, profit, costed }]) => ({
                  name,
                  value: profit,
                  figure: wholePeso(profit),
                  note: `${costed > 0 ? `${percent((profit / costed) * 100)} of ` : ""}${wholePeso(sales)} in sales`,
                }))}
            />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5">
              <CardTitle>Products</CardTitle>
              <CardDescription>
                {few > 0
                  ? `${count(few)} of the ${plural(soldNow.length, "product")} sold make 80% of your gross profit. Keep those in stock.`
                  : "What each product sold and earned in this period"}
              </CardDescription>
            </div>
            <Button variant="outline" size="sm" asChild>
              <Link href="/pricing">Change prices</Link>
            </Button>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Input
              aria-label="Search products"
              placeholder="Search by name or SKU"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="sm:w-60"
            />
            <Select value={viewKey} onValueChange={setViewKey}>
              <SelectTrigger aria-label="Show" className="w-full sm:w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(VIEWS).map(([key, option]) =>
                  option.compares && !stock.comparable ? null : (
                    <SelectItem key={key} value={key}>
                      {option.label}
                    </SelectItem>
                  ),
                )}
              </SelectContent>
            </Select>
            {categories.size > 1 ? (
              <Select value={category} onValueChange={setCategory}>
                <SelectTrigger aria-label="Category" className="w-full sm:w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All categories</SelectItem>
                  {[...categories.keys()].sort().map((name) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <ReportTable
            key={`${viewKey} ${category} ${query}`}
            rows={rows}
            columns={columns}
            rowKey={(product) => product.id}
            empty={
              sold.length === 0
                ? "Nothing was sold in this period."
                : "No product matches."
            }
          />
          {sold.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              All products add up to {wholePeso(productSales)}. Revenue is{" "}
              {wholePeso(report.current.revenue)}, which also counts manual
              items and takes off order discounts and points.
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
