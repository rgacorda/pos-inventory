"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { DEFAULT_MARGIN_THRESHOLDS, type MarginThresholds } from "@pos/shared-utils";
import { BulkAdjustment } from "@/components/pricing/bulk-adjustment";
import { CategoryMargins } from "@/components/pricing/category-margins";
import { MarginThresholdsDialog } from "@/components/pricing/margin-thresholds-dialog";
import { PriceHistoryPanel } from "@/components/pricing/price-history-panel";
import { PriceTable, type PriceDrafts } from "@/components/pricing/price-table";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiClient, type PricingProduct } from "@/lib/api-client";
import { ERROR_MESSAGES, showErrorFromException } from "@/lib/toast-utils";

const SECTIONS = ["prices", "low", "categories", "bulk", "history"] as const;
type Section = (typeof SECTIONS)[number];

export default function PricingPage() {
  const router = useRouter();
  const [role, setRole] = useState<string | null>(null);
  const [section, setSection] = useState<Section>("prices");
  const [products, setProducts] = useState<PricingProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [thresholds, setThresholds] = useState<MarginThresholds>(
    DEFAULT_MARGIN_THRESHOLDS,
  );
  const [drafts, setDrafts] = useState<PriceDrafts>({});
  const [bulkCategory, setBulkCategory] = useState<string | null>(null);
  const [editingLevels, setEditingLevels] = useState(false);

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("section");
    if (SECTIONS.includes(requested as Section)) setSection(requested as Section);
    try {
      const user = JSON.parse(localStorage.getItem("user") || "null");
      if (!user || user.role === "CASHIER") {
        router.replace(user ? "/variance" : "/products");
        return;
      }
      setRole(user.role);
      if (requested === "bulk" && user.role !== "ADMIN") setSection("prices");
    } catch {
      router.replace("/");
    }
  }, [router]);

  const load = useCallback(async () => {
    try {
      const [rows, limits] = await Promise.all([
        apiClient.getPricingProducts(),
        apiClient.getMarginThresholds(),
      ]);
      setProducts(rows);
      setThresholds(limits);
    } catch (error) {
      showErrorFromException(error, ERROR_MESSAGES.LOAD_FAILED("prices"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (role) load();
  }, [role, load]);

  if (!role) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-muted-foreground">Loading...</div>
      </div>
    );
  }

  const isAdmin = role === "ADMIN";
  const open = (next: Section) => {
    setSection(next);
    router.replace(`/pricing?section=${next}`);
  };
  const table = (lowOnly: boolean) => (
    <PriceTable
      products={products}
      loading={loading}
      thresholds={thresholds}
      lowOnly={lowOnly}
      isAdmin={isAdmin}
      drafts={drafts}
      setDrafts={setDrafts}
      onSaved={(id, prices) =>
        setProducts((current) =>
          current.map((product) =>
            product.id === id ? { ...product, ...prices } : product,
          ),
        )
      }
      onReload={load}
    />
  );

  return (
    <div className="px-4 lg:px-6 space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold">Price &amp; Margin</h1>
          <p className="text-muted-foreground mt-1">
            Margin is profit as a share of the selling price. Markup is profit as
            a share of the cost. Selling at ₱100 what cost ₱80 is a 20% margin
            and a 25% markup.
          </p>
        </div>
        {isAdmin ? (
          <Button variant="outline" onClick={() => setEditingLevels(true)}>
            Margin levels
          </Button>
        ) : null}
      </div>

      <Tabs
        value={section}
        onValueChange={(value) => open(value as Section)}
      >
        <div className="overflow-x-auto">
          <TabsList>
            <TabsTrigger value="prices">Product prices</TabsTrigger>
            <TabsTrigger value="low">Low margin</TabsTrigger>
            <TabsTrigger value="categories">Categories</TabsTrigger>
            {isAdmin ? <TabsTrigger value="bulk">Bulk change</TabsTrigger> : null}
            <TabsTrigger value="history">Price history</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="prices" className="pt-4">
          {table(false)}
        </TabsContent>
        <TabsContent value="low" className="pt-4">
          {table(true)}
        </TabsContent>
        <TabsContent value="categories" className="pt-4">
          <CategoryMargins
            products={products}
            loading={loading}
            thresholds={thresholds}
            onAdjust={
              isAdmin
                ? (category) => {
                    setBulkCategory(category);
                    open("bulk");
                  }
                : undefined
            }
          />
        </TabsContent>
        {isAdmin ? (
          <TabsContent value="bulk" className="pt-4">
            <BulkAdjustment
              products={products}
              loading={loading}
              thresholds={thresholds}
              category={bulkCategory}
              onCategoryChange={setBulkCategory}
              onReload={load}
            />
          </TabsContent>
        ) : null}
        <TabsContent value="history" className="pt-4">
          <PriceHistoryPanel
            isAdmin={isAdmin}
            thresholds={thresholds}
            onRestored={load}
          />
        </TabsContent>
      </Tabs>

      {editingLevels ? (
        <MarginThresholdsDialog
          thresholds={thresholds}
          onClose={() => setEditingLevels(false)}
          onSaved={setThresholds}
        />
      ) : null}
    </div>
  );
}
