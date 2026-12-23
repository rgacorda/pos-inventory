"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { IconDownload } from "@tabler/icons-react";
import { ActivityTab } from "@/components/reports/activity-tab";
import { FinancialsTab } from "@/components/reports/financials-tab";
import { OverviewTab } from "@/components/reports/overview-tab";
import { ProductsTab } from "@/components/reports/products-tab";
import {
  defaultRange,
  ReportRangePicker,
  type ReportRange,
} from "@/components/reports/report-range";
import { StockTab } from "@/components/reports/stock-tab";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiClient } from "@/lib/api-client";
import {
  reportCsv,
  type ActivityReport,
  type BusinessReport,
  type ProductReport,
  type ReportTab,
} from "@/lib/reports";
import {
  ERROR_MESSAGES,
  showErrorFromException,
  showSuccessToast,
  SUCCESS_MESSAGES,
} from "@/lib/toast-utils";
import { cn } from "@/lib/utils";

const TABS: Record<ReportTab, string> = {
  overview: "Overview",
  products: "Products",
  stock: "Stock",
  financials: "Financials",
  activity: "Hours & staff",
};

interface ActivityData {
  range: ReportRange;
  activity: ActivityReport;
  payments: Array<{ method: string; amount: number }>;
}

function tabFromLocation(): ReportTab {
  const requested = new URLSearchParams(window.location.search).get("tab");
  return requested && requested in TABS ? (requested as ReportTab) : "overview";
}

export default function ReportsPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<ReportTab>("overview");
  const [range, setRange] = useState<ReportRange>(defaultRange);
  const [data, setData] = useState<{
    report: BusinessReport;
    stock: ProductReport;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [activity, setActivity] = useState<ActivityData | null>(null);
  const [activityFailed, setActivityFailed] = useState(false);
  const requestSeq = useRef(0);
  const activitySeq = useRef(0);

  useEffect(() => {
    try {
      const user = JSON.parse(localStorage.getItem("user") || "null");
      if (user?.role === "MANAGER") {
        router.push("/products");
        return;
      }
    } catch {
      // A corrupt session should not blank the page.
    }
    setTab(tabFromLocation());
    setReady(true);
  }, [router]);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const [report, stock] = await Promise.all([
        apiClient.getBusinessReport(range.from, range.to),
        apiClient.getProductReport(range.from, range.to),
      ]);
      if (seq !== requestSeq.current) return;
      setData({ report, stock });
      setFailed(false);
    } catch (error) {
      if (seq !== requestSeq.current) return;
      // Figures for the dates chosen before would look like the new ones.
      setData(null);
      setFailed(true);
      showErrorFromException(error, ERROR_MESSAGES.LOAD_FAILED("reports"));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [range]);

  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);

  // Only read when its tab is open.
  const loadActivity = useCallback(async () => {
    const seq = ++activitySeq.current;
    setActivityFailed(false);
    try {
      const report = await apiClient.getActivityReport(range.from, range.to);
      const payments = await apiClient.getPaymentMethodStats(
        report.period.startDate,
        report.period.endDate,
      );
      if (seq !== activitySeq.current) return;
      setActivity({ range, activity: report, payments });
    } catch (error) {
      if (seq !== activitySeq.current) return;
      setActivity(null);
      setActivityFailed(true);
      showErrorFromException(error, ERROR_MESSAGES.LOAD_FAILED("reports"));
    }
  }, [range]);

  const activityStale = activity?.range !== range;
  useEffect(() => {
    if (ready && tab === "activity" && activityStale) void loadActivity();
  }, [ready, tab, activityStale, loadActivity]);

  const openTab = (next: ReportTab) => {
    setTab(next);
    window.history.replaceState(null, "", `/reports?tab=${next}`);
    window.scrollTo({ top: 0 });
  };

  const exportCsv = () => {
    if (!data) return;
    try {
      // The mark at the start makes Excel read ñ and other letters correctly.
      const blob = new Blob(["\uFEFF", reportCsv(data.report, data.stock)], {
        type: "text/csv;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const { startDay, endDay } = data.report.period;
      link.href = url;
      link.download = `report-${startDay}-to-${endDay}.csv`;
      link.click();
      URL.revokeObjectURL(url);
      showSuccessToast(SUCCESS_MESSAGES.EXPORTED("Report"));
    } catch (error) {
      showErrorFromException(error, ERROR_MESSAGES.EXPORT_FAILED("report"));
    }
  };

  const updating =
    loading || (tab === "activity" && activityStale && !activityFailed);

  return (
    <div className="space-y-5 px-4 lg:px-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">Reports</h1>
          <p className="mt-1 text-muted-foreground">
            Sales, products, stock, and profit in one place
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={exportCsv}
          disabled={!data || loading}
        >
          <IconDownload />
          Export CSV
        </Button>
      </div>

      {/* Not on the server, whose clock can be on another day. */}
      {ready ? (
        <ReportRangePicker value={range} onChange={setRange} />
      ) : (
        <Skeleton className="h-8 w-full max-w-3xl" />
      )}

      <Tabs
        value={tab}
        onValueChange={(value) => openTab(value as ReportTab)}
        className="gap-4"
      >
        <div className="overflow-x-auto">
          <TabsList>
            {(Object.keys(TABS) as ReportTab[]).map((key) => (
              <TabsTrigger key={key} value={key} className="px-3">
                {TABS[key]}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        {data ? (
          <div
            aria-busy={updating}
            className={cn("transition-opacity", updating && "opacity-60")}
          >
            <TabsContent value="overview">
              <OverviewTab {...data} onOpen={openTab} />
            </TabsContent>
            <TabsContent value="products">
              <ProductsTab {...data} />
            </TabsContent>
            <TabsContent value="stock">
              <StockTab {...data} />
            </TabsContent>
            <TabsContent value="financials">
              <FinancialsTab report={data.report} />
            </TabsContent>
            <TabsContent value="activity">
              {activity ? (
                <ActivityTab
                  activity={activity.activity}
                  payments={activity.payments}
                />
              ) : activityFailed ? (
                <LoadFailed onRetry={() => void loadActivity()} />
              ) : (
                <Skeleton className="h-96" />
              )}
            </TabsContent>
          </div>
        ) : failed && !loading ? (
          <LoadFailed onRetry={() => void load()} />
        ) : (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {Array.from({ length: 4 }, (_, index) => (
                <Skeleton key={index} className="h-32" />
              ))}
            </div>
            <Skeleton className="h-96" />
          </div>
        )}
      </Tabs>
    </div>
  );
}

function LoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Couldn&apos;t load the reports</CardTitle>
        <CardDescription>
          Check the connection to the server, then try again.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button onClick={onRetry}>Try again</Button>
      </CardContent>
    </Card>
  );
}
