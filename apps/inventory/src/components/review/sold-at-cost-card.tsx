"use client";

import { useMemo, useState } from "react";
import { PRICE_FORMAT_LABELS, productPricing } from "@pos/shared-utils";
import type { CatalogProductPrice } from "@/components/below-cost-lines";
import { OrderDetailsDialog } from "@/components/order-details";
import { ProductEditDialog } from "@/components/product-edit-dialog";
import { TableArea, TablePager, usePagedRows } from "@/components/table-area";
import { Button } from "@/components/ui/button";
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
import { peso } from "@/lib/reports";

const PAGE_SIZE = 10;

export interface AtCostProduct {
  productId: string;
  name: string;
  sku: string;
  quantity: number;
  orders: number;
  unitCost: number;
  collected: number;
  lastOrderId: string;
  lastOrderNumber: string;
}

/** What the product sells for now, and whether that still earns nothing. */
function PriceNow({
  product,
  ready,
}: {
  product?: CatalogProductPrice;
  ready: boolean;
}) {
  if (!ready) return <span className="text-muted-foreground">…</span>;
  if (!product) return <span className="text-muted-foreground">Archived</span>;
  const pricing = productPricing(product);
  const noMarkup = pricing.filter(
    ({ profit }) => profit != null && profit <= 0,
  );
  if (noMarkup.length === 0) {
    const unit = pricing.find(({ format }) => format === "UNIT");
    return (
      <>
        <div>{unit ? peso(unit.price) : "—"}</div>
        <div className="text-xs text-muted-foreground">
          {unit?.profit != null ? "Has a markup now" : "No cost saved"}
        </div>
      </>
    );
  }
  return noMarkup.map(({ format, price, profit }) => (
    <div key={format}>
      <div>{peso(price)}</div>
      <div className="text-xs font-medium text-red-600">
        {PRICE_FORMAT_LABELS[format]} still {profit === 0 ? "at" : "below"} cost
      </div>
    </div>
  ));
}

/** Products whose selling price was the same as their cost when they were sold. */
export function SoldAtCostCard({
  rows,
  products,
  productsReady,
  onUpdated,
}: {
  rows: AtCostProduct[];
  products: CatalogProductPrice[];
  productsReady: boolean;
  onUpdated: (product: CatalogProductPrice) => void;
}) {
  const [editing, setEditing] = useState<CatalogProductPrice | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const page = usePagedRows(rows, PAGE_SIZE);
  const byId = useMemo(
    () => new Map(products.map((product) => [product.id, product])),
    [products],
  );
  const collected = rows.reduce((sum, row) => sum + row.collected, 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sold without markup</CardTitle>
        <CardDescription>
          {rows.length === 0
            ? "No product was sold at its cost in this period."
            : `${rows.length} ${rows.length === 1 ? "product was" : "products were"} sold at cost in this period. These sales collected ${peso(collected)}, which only covered the cost. Open a product to add a markup.`}
        </CardDescription>
      </CardHeader>
      {rows.length > 0 ? (
        <CardContent>
          <TableArea {...page.area}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead className="text-right">Qty sold</TableHead>
                  <TableHead className="text-right">Sold at cost</TableHead>
                  <TableHead className="text-right">Collected</TableHead>
                  <TableHead className="text-right">Price now</TableHead>
                  <TableHead>Last sale</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.pageRows.map((row) => {
                  const product = byId.get(row.productId);
                  const name = product?.name || row.name;
                  const sku = product?.sku || row.sku;
                  return (
                    <TableRow key={row.productId}>
                      <TableCell className="min-w-[180px] whitespace-normal">
                        {product ? (
                          <Button
                            variant="link"
                            className="h-auto whitespace-normal p-0 text-left underline"
                            onClick={() => setEditing(product)}
                          >
                            {name}
                          </Button>
                        ) : (
                          <div className="font-medium">{name}</div>
                        )}
                        {sku ? (
                          <div className="text-xs text-muted-foreground">{sku}</div>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <div>{row.quantity.toLocaleString("en-PH")}</div>
                        <div className="text-xs text-muted-foreground">
                          in {row.orders} {row.orders === 1 ? "sale" : "sales"}
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {peso(row.unitCost)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {peso(row.collected)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <PriceNow product={product} ready={productsReady} />
                      </TableCell>
                      <TableCell>
                        <Button
                          variant="link"
                          className="h-auto p-0 underline"
                          onClick={() => setViewing(row.lastOrderId)}
                        >
                          {row.lastOrderNumber}
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableArea>
          <TablePager {...page.pager} />
        </CardContent>
      ) : null}
      <ProductEditDialog
        product={editing as Record<string, unknown> | null}
        open={editing != null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        onSaved={(saved) => onUpdated(saved as unknown as CatalogProductPrice)}
      />
      {viewing ? (
        <OrderDetailsDialog orderId={viewing} onClose={() => setViewing(null)} />
      ) : null}
    </Card>
  );
}
