"use client";

import { useEffect, useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import {
  calculatePriceBreakdown,
  formatPriceBreakdownLabel,
} from "@pos/shared-utils";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiClient } from "@/lib/api-client";
import { ERROR_MESSAGES, showErrorFromException } from "@/lib/toast-utils";

export function getOrderDate(order: { completedAt?: string; createdAt?: string }) {
  return new Date(order.completedAt || order.createdAt || Date.now());
}

export function formatPaymentMethod(method?: string) {
  if (!method) return "";
  return method
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatPeso(value: unknown) {
  return `₱${Number(value || 0).toFixed(2)}`;
}

function formatUnitCost(value: unknown) {
  if (value == null || value === "") return "—";
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return formatPeso(amount);
}

function orderQuantityLabel(item: {
  quantity?: number | string;
  packPrice?: number | string | null;
  packQuantity?: number | string | null;
  halfPackPrice?: number | string | null;
  halfPackQuantity?: number | string | null;
}) {
  const packPrice = Number(item.packPrice) || 0;
  const packQuantity = Number(item.packQuantity) || 0;
  const halfPackPrice = Number(item.halfPackPrice) || 0;
  const halfPackQuantity = Number(item.halfPackQuantity) || 0;
  const hasPack = packPrice > 0 && packQuantity > 0;
  const hasHalf = halfPackPrice > 0 && halfPackQuantity > 0;
  if (!hasPack && !hasHalf) return "";

  return formatPriceBreakdownLabel(
    calculatePriceBreakdown(
      Number(item.quantity) || 0,
      0,
      hasPack ? packPrice : undefined,
      hasPack ? packQuantity : undefined,
      hasHalf ? halfPackPrice : undefined,
      hasHalf ? halfPackQuantity : undefined,
    ),
  );
}

function QuantityCell({ item }: { item: Parameters<typeof orderQuantityLabel>[0] }) {
  const label = orderQuantityLabel(item);
  return (
    <TableCell className="text-right">
      <div>{item.quantity}</div>
      {label ? (
        <div className="text-xs font-medium text-green-700">{label}</div>
      ) : null}
    </TableCell>
  );
}

/** Everything recorded on one order. */
export function OrderDetails({
  order,
  onOpenOrder,
}: {
  order: any;
  onOpenOrder: (orderId: string) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div>
          <p className="text-sm text-muted-foreground">Order Number</p>
          <p className="font-medium font-mono text-sm">
            {order.orderNumber || "N/A"}
          </p>
        </div>
        <div>
          <p className="text-sm text-muted-foreground">Status</p>
          <Badge
            className={
              order.status === "COMPLETED"
                ? "mt-1 bg-green-600 hover:bg-green-700"
                : order.status === "SYNCED"
                  ? "mt-1 bg-blue-600 hover:bg-blue-700"
                  : order.status === "EXCHANGE"
                    ? "mt-1 bg-orange-500 hover:bg-orange-600"
                    : order.status === "VOID"
                      ? "mt-1 bg-red-600 hover:bg-red-700"
                      : order.status === "PENDING"
                        ? "mt-1 bg-yellow-600 hover:bg-yellow-700"
                        : "mt-1 bg-gray-600 hover:bg-gray-700"
            }
          >
            {order.status === "VOID"
              ? "✗ VOIDED"
              : order.status === "EXCHANGE"
                ? "⇄ EXCHANGE"
                : order.status}
          </Badge>
        </div>
        <div>
          <p className="text-sm text-muted-foreground">Terminal</p>
          <p className="font-medium">
            {order.terminal?.name || "N/A"}
          </p>
        </div>
        <div>
          <p className="text-sm text-muted-foreground">Cashier</p>
          <p className="font-medium">
            {order.cashier?.name ||
              order.cashierName ||
              "N/A"}
          </p>
        </div>
        <div>
          <p className="text-sm text-muted-foreground">Date & Time</p>
          <p className="font-medium">
            {getOrderDate(order).toLocaleString()}
          </p>
        </div>
      </div>

      {/* Exchange Info Section */}
      {order.exchangeRef && (
        <div className="rounded-lg border border-orange-200 bg-orange-50 px-4 py-3 flex items-start gap-3">
          <ArrowLeftRight className="h-4 w-4 text-orange-600 mt-0.5 flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-orange-800">
              Exchange of order{" "}
              <strong>{order.exchangeRef}</strong>
            </p>
            {order.originalOrderId && (
              <button
                className="mt-1 text-xs text-orange-700 underline hover:text-orange-900"
                onClick={() => onOpenOrder(order.originalOrderId)}
              >
                View original order →
              </button>
            )}
          </div>
        </div>
      )}

      {order.exchangedAt && (
        <div className="rounded-lg border border-orange-200 bg-orange-50 px-4 py-3 flex items-start gap-3">
          <ArrowLeftRight className="h-4 w-4 text-orange-600 mt-0.5 flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-orange-800">
              This order was exchanged on{" "}
              <strong>
                {new Date(order.exchangedAt).toLocaleString()}
              </strong>
            </p>
            {order.exchangeChild && (
              <>
                <p className="mt-1 text-xs text-orange-700">
                  To void this sale, void its exchange first.
                </p>
                <button
                  className="mt-1 text-xs text-orange-700 underline hover:text-orange-900"
                  onClick={() => onOpenOrder(order.exchangeChild.id)}
                >
                  View exchange order →
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Customer Details Section */}
      {(order.customerName || order.customerAddress) && (
        <div className="border-t pt-4">
          <h4 className="font-semibold mb-3">Customer Details</h4>
          <div className="grid grid-cols-2 gap-4">
            {order.customerName && (
              <div>
                <p className="text-sm text-muted-foreground">Name</p>
                <p className="font-medium">{order.customerName}</p>
              </div>
            )}
            {order.customerAddress && (
              <div>
                <p className="text-sm text-muted-foreground">Address</p>
                <p className="font-medium">{order.customerAddress}</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Payment Information Section */}
      {order.payments && order.payments.length > 0 && (
        <div className="border-t pt-4">
          <h4 className="font-semibold mb-3">Payment Information</h4>
          <div className="space-y-3">
            {order.payments.map((payment: any, idx: number) => (
              <div key={idx} className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-sm text-muted-foreground">Method</p>
                  <p className="font-medium capitalize">
                    {payment.method.replace(/_/g, ' ').toLowerCase()}
                  </p>
                </div>
                {payment.reference && (
                  <div>
                    <p className="text-sm text-muted-foreground">Reference</p>
                    <p className="font-medium">{payment.reference}</p>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div>
        {(() => {
          const returnedItems = order.returnedItems?.length
            ? order.returnedItems
            : (order.exchangeChild?.returnedItems ?? []);
          if (!returnedItems.length) return null;
          return (
            <div className="mb-6">
              <h4 className="font-semibold mb-3 text-orange-800">
                Returned Items
              </h4>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead className="text-right">Quantity</TableHead>
                    <TableHead className="text-right">Unit Price</TableHead>
                    <TableHead className="text-right">Unit Cost</TableHead>
                    <TableHead className="text-right">Subtotal</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {returnedItems.map((item: any, index: number) => (
                    <TableRow key={`returned-${item.productId}-${index}`}>
                      <TableCell>
                        <div>
                          <p className="font-medium">
                            {item.name || "Returned item"}
                          </p>
                          {item.sku && (
                            <p className="text-xs text-muted-foreground">
                              SKU: {item.sku}
                            </p>
                          )}
                        </div>
                      </TableCell>
                      <QuantityCell item={item} />
                      <TableCell className="text-right">
                        {formatPeso(item.unitPrice)}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatUnitCost(item.unitCost)}
                      </TableCell>
                      <TableCell className="text-right font-medium">
                        {formatPeso(
                          item.total ??
                            Number(item.quantity || 0) *
                              Number(item.unitPrice || 0),
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          );
        })()}
        <h4 className="font-semibold mb-3">
          {order.exchangeRef ? "Replacement Items" : "Order Items"}
        </h4>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Product</TableHead>
              <TableHead className="text-right">Quantity</TableHead>
              <TableHead className="text-right">Unit Price</TableHead>
              <TableHead className="text-right">Unit Cost</TableHead>
              <TableHead className="text-right">Subtotal</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {order.items?.map((item: any, index: number) => (
              <TableRow key={index}>
                <TableCell>
                  <div>
                    <p className="font-medium">
                      {item.product?.name || item.name || "Unknown Item"}
                    </p>
                    {(item.product?.sku || item.sku) && (
                      <p className="text-xs text-muted-foreground">
                        SKU: {item.product?.sku || item.sku}
                      </p>
                    )}
                  </div>
                </TableCell>
                <QuantityCell item={item} />
                <TableCell className="text-right">
                  {formatPeso(item.unitPrice)}
                </TableCell>
                <TableCell className="text-right">
                  {formatUnitCost(item.unitCost)}
                </TableCell>
                <TableCell className="text-right font-medium">
                  {formatPeso(
                    Number(item.quantity || 0) *
                      Number(item.unitPrice || 0),
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <div className="border-t pt-4 space-y-2">
        <div className="flex justify-between text-sm">
          <span className="text-muted-foreground">Subtotal:</span>
          <span className="font-medium">
            ₱{Number(order.subtotal || 0).toFixed(2)}
          </span>
        </div>
        <div className="flex justify-between text-sm">
          <span className="text-muted-foreground">Tax:</span>
          <span className="font-medium">
            ₱{Number(order.taxAmount || 0).toFixed(2)}
          </span>
        </div>
        {Number(order.discountAmount) > 0 && (
          <div className="flex justify-between text-sm">
            <span className="text-muted-foreground">
              {order.pointsRedeemed > 0
                ? `Discount (${order.pointsRedeemed} points used):`
                : order.exchangeRef
                  ? "Exchange credit:"
                  : "Discount:"}
            </span>
            <span className="font-medium">
              −{formatPeso(order.discountAmount)}
            </span>
          </div>
        )}
        <div className="flex justify-between text-lg font-semibold border-t pt-2">
          <span>Total:</span>
          <span>
            ₱{Number(order.totalAmount || 0).toFixed(2)}
          </span>
        </div>
      </div>
    </div>
  );
}

/** Shows an order on top of the current page. */
export function OrderDetailsDialog({
  orderId,
  onClose,
}: {
  orderId: string;
  onClose: () => void;
}) {
  const [shownId, setShownId] = useState(orderId);
  const [order, setOrder] = useState<any>(null);

  useEffect(() => {
    let cancelled = false;
    setOrder(null);
    apiClient
      .getOrder(shownId)
      .then((full) => {
        if (!cancelled) setOrder(full);
      })
      .catch((error) => {
        if (cancelled) return;
        showErrorFromException(error, ERROR_MESSAGES.LOAD_FAILED("order"));
        onClose();
      });
    return () => {
      cancelled = true;
    };
    // onClose is a new function on every render of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownId]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="!max-w-5xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Order Details</DialogTitle>
          <DialogDescription>
            Complete order information and items
          </DialogDescription>
        </DialogHeader>
        {order ? (
          <OrderDetails order={order} onOpenOrder={setShownId} />
        ) : (
          <div className="flex items-center justify-center py-12 text-muted-foreground">
            Loading order...
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
