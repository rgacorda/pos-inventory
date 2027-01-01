"use client";

import { useEffect, useMemo, useState } from "react";
import {
  categoryKey,
  PRICE_FORMAT_GROUPS,
  PRICE_GROUP_LABELS,
  priceFormatGroup,
  productPricing,
  summarizeMargins,
  type MarginThresholds,
  type PriceFormatGroup,
  type ProductSales,
} from "@pos/shared-utils";
import { MarginBadge } from "@/components/pricing/margin-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
import { TableArea } from "@/components/table-area";
import { apiClient, type PricingProduct } from "@/lib/api-client";
import { categoryOptions, peso } from "@/lib/pricing";
import { ERROR_MESSAGES, showErrorFromException } from "@/lib/toast-utils";

const ALL = "ALL";
const PERIODS = [30, 90, 365];

export function CategoryMargins({
  products,
  loading,
  thresholds,
  onAdjust,
}: {
  products: PricingProduct[];
  loading: boolean;
  thresholds: MarginThresholds;
  /** Only for people who may change prices in bulk. */
  onAdjust?: (category: string) => void;
}) {
  const [format, setFormat] = useState<PriceFormatGroup | typeof ALL>(ALL);
  const [activeOnly, setActiveOnly] = useState(true);
  const [days, setDays] = useState(30);
  const [sales, setSales] = useState<Map<string, ProductSales> | null>(null);

  useEffect(() => {
    let current = true;
    apiClient
      .getProductSales(days)
      .then((rows) => {
        if (current) setSales(new Map(rows.map((row) => [row.productId, row])));
      })
      .catch((error) => {
        if (current) showErrorFromException(error, ERROR_MESSAGES.LOAD_FAILED("sales"));
      });
    return () => {
      current = false;
    };
  }, [days]);

  const rows = useMemo(() => {
    const groups = new Map<
      string,
      Array<{ product: PricingProduct; prices: ReturnType<typeof productPricing> }>
    >();
    for (const product of products) {
      if (activeOnly && product.status !== "ACTIVE") continue;
      const prices = productPricing(product).filter(
        (entry) => format === ALL || priceFormatGroup(entry.format) === format,
      );
      if (format !== ALL && prices.length === 0) continue;
      const key = categoryKey(product.category);
      const group = groups.get(key);
      if (group) group.push({ product, prices });
      else groups.set(key, [{ product, prices }]);
    }
    return categoryOptions(products).flatMap(([key, label]) => {
      const group = groups.get(key);
      return group
        ? [
            {
              key,
              label,
              summary: summarizeMargins(group, sales ?? new Map(), thresholds),
            },
          ]
        : [];
    });
  }, [products, activeOnly, format, sales, thresholds]);

  const extreme = (entry: { product: PricingProduct; margin: number } | null) =>
    entry ? (
      <div className="flex flex-col items-start gap-1">
        <MarginBadge margin={entry.margin} thresholds={thresholds} />
        <span className="max-w-44 whitespace-normal text-xs text-muted-foreground">
          {entry.product.name}
        </span>
      </div>
    ) : (
      "—"
    );

  return (
    <div className="space-y-4" aria-busy={loading || !sales}>
      <p className="max-w-3xl text-muted-foreground">
        The simple average counts every product the same. The weighted average is
        the profit you really made on sales, so products that sell more count
        more.
      </p>
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <Select
          value={format}
          onValueChange={(value) => setFormat(value as PriceFormatGroup | typeof ALL)}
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
        <Select value={String(days)} 
          onValueChange={(value) => {
            setSales(null);
            setDays(Number(value));
          }}
        >
          <SelectTrigger className="w-full sm:w-52" aria-label="Sales period">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PERIODS.map((period) => (
              <SelectItem key={period} value={String(period)}>
                Sales of the last {period} days
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Label className="font-normal">
          <Checkbox
            checked={activeOnly}
            onCheckedChange={(checked) => setActiveOnly(checked === true)}
          />
          Active products only
        </Label>
      </div>

      <Card>
        <CardContent>
          <TableArea>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Category</TableHead>
                  <TableHead className="text-right">Low margin</TableHead>
                  <TableHead className="text-right">Below cost</TableHead>
                  <TableHead>Simple average</TableHead>
                  <TableHead>Weighted average</TableHead>
                  <TableHead className="text-right">Gross profit</TableHead>
                  <TableHead>Lowest</TableHead>
                  <TableHead>Highest</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ key, label, summary }) => {
                  const sold = summary.revenue + summary.uncostedRevenue;
                  return (
                    <TableRow key={key} className="*:align-top">
                      <TableCell>
                        <div className="max-w-52 whitespace-normal font-medium">
                          {label}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {summary.productCount}{" "}
                          {summary.productCount === 1 ? "product" : "products"}
                          {summary.noCostCount
                            ? `, ${summary.noCostCount} without a cost`
                            : ""}
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {summary.lowCount}
                      </TableCell>
                      <TableCell
                        className={
                          summary.negativeCount
                            ? "text-right font-semibold text-red-600 tabular-nums"
                            : "text-right tabular-nums"
                        }
                      >
                        {summary.negativeCount}
                      </TableCell>
                      <TableCell>
                        <MarginBadge
                          margin={summary.simpleAverage}
                          thresholds={thresholds}
                        />
                      </TableCell>
                      <TableCell>
                        {summary.weightedAverage == null ? (
                          <span className="text-muted-foreground">
                            {!sales ? "…" : sold > 0 ? "No cost on sales" : "No sales"}
                          </span>
                        ) : (
                          <MarginBadge
                            margin={summary.weightedAverage}
                            thresholds={thresholds}
                          />
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {summary.revenue > 0 ? peso(summary.grossProfit) : "—"}
                        {summary.revenue > 0 ? (
                          <div className="text-xs text-muted-foreground">
                            on {peso(summary.revenue)}
                          </div>
                        ) : null}
                        {summary.uncostedRevenue > 0 ? (
                          <div className="text-xs text-amber-700 dark:text-amber-300">
                            {peso(summary.uncostedRevenue)} sold without a cost
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell>{extreme(summary.lowest)}</TableCell>
                      <TableCell>{extreme(summary.highest)}</TableCell>
                      <TableCell className="text-right">
                        {onAdjust ? (
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={`Adjust prices of ${label}`}
                            onClick={() => onAdjust(key)}
                          >
                            Adjust
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
                {rows.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={9}
                      className="py-8 text-center text-muted-foreground"
                    >
                      {loading ? "Loading categories…" : "No products match."}
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </TableArea>
        </CardContent>
      </Card>
      {format !== ALL ? (
        <p className="text-sm text-muted-foreground">
          Sales do not record whether an item was sold as a unit or a pack, so
          the weighted average and gross profit always cover all formats.
        </p>
      ) : null}
    </div>
  );
}
