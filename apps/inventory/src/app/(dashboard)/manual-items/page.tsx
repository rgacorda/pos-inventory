"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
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
import {
  TableArea,
  TableLoading,
  TablePager,
  usePagedRows,
} from "@/components/table-area";
import { Input } from "@/components/ui/input";
import { apiClient } from "@/lib/api-client";
import { Search, Package } from "lucide-react";

interface ManualItem {
  id: string;
  sku: string;
  name: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  total: number;
  order: {
    id: string;
    orderNumber: string;
    createdAt: string;
    customerName?: string;
    cashierName?: string;
    cashier?: { name?: string } | null;
  };
}

export default function ManualItemsPage() {
  const [manualItems, setManualItems] = useState<ManualItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    loadManualItems();
  }, []);

  const loadManualItems = async () => {
    try {
      setLoading(true);
      const data = await apiClient.getManualItems();
      setManualItems(data);
    } catch (error) {
      console.error("Failed to load manual items:", error);
    } finally {
      setLoading(false);
    }
  };

  // Filter items by search query
  const filteredItems = manualItems.filter((item) => {
    if (!searchQuery) return true;
    const search = searchQuery.toLowerCase();
    return (
      item.name?.toLowerCase().includes(search) ||
      item.order?.orderNumber?.toLowerCase().includes(search) ||
      item.order?.customerName?.toLowerCase().includes(search) ||
      item.order?.cashier?.name?.toLowerCase().includes(search) ||
      item.order?.cashierName?.toLowerCase().includes(search)
    );
  });

  const itemPages = usePagedRows(filteredItems, 20, searchQuery);

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat("en-PH", {
      style: "currency",
      currency: "PHP",
    }).format(amount);
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleString("en-PH", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  // Calculate totals
  const totalRevenue = filteredItems.reduce((sum, item) => sum + Number(item.total), 0);
  const totalQuantity = filteredItems.reduce((sum, item) => sum + item.quantity, 0);

  return (
    <div className="px-4 lg:px-6 space-y-6">
      {/* Manual Items Overview */}
      <Card>
        <CardHeader>
          <CardTitle>Manual Items</CardTitle>
          <CardDescription>
            View all manually added items from POS transactions
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 md:grid-cols-3 mb-6">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Total Manual Items</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{filteredItems.length}</div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Total Quantity</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{totalQuantity}</div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Total Revenue</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{formatCurrency(totalRevenue)}</div>
              </CardContent>
            </Card>
          </div>

          <div className="flex items-center gap-4 mb-4">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                type="search"
                placeholder="Search by item name, order number, customer, or cashier..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-8"
              />
            </div>
          </div>

          <TableArea {...itemPages.area}>
            {loading ? (
              <TableLoading label="Loading manual items..." />
            ) : filteredItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12">
                <Package className="h-12 w-12 text-muted-foreground mb-4" />
                <div className="text-muted-foreground">
                  {searchQuery ? "No manual items found matching your search" : "No manual items added yet"}
                </div>
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Item Name</TableHead>
                    <TableHead>Order Number</TableHead>
                    <TableHead>Customer</TableHead>
                    <TableHead>Cashier</TableHead>
                    <TableHead className="text-right">Quantity</TableHead>
                    <TableHead className="text-right">Unit Price</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead>Date</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {itemPages.pageRows.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="font-medium">{item.name}</TableCell>
                      <TableCell>
                        <Badge variant="outline">{item.order.orderNumber}</Badge>
                      </TableCell>
                      <TableCell>{item.order.customerName || "-"}</TableCell>
                      <TableCell>
                        {item.order.cashier?.name || item.order.cashierName || "-"}
                      </TableCell>
                      <TableCell className="text-right">{item.quantity}</TableCell>
                      <TableCell className="text-right">
                        {formatCurrency(item.unitPrice)}
                      </TableCell>
                      <TableCell className="text-right font-medium">
                        {formatCurrency(item.total)}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatDate(item.order.createdAt)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </TableArea>
          <TablePager {...itemPages.pager} noun="items" />
        </CardContent>
      </Card>
    </div>
  );
}
