"use client";

import {
  IconAlertTriangle,
  IconChevronRight,
  IconCircleCheck,
  IconInfoCircle,
} from "@tabler/icons-react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Change, Figure } from "@/components/reports/figures";
import { TrendChart } from "@/components/reports/trend-chart";
import {
  count,
  dayRange,
  percent,
  plural,
  reorderLines,
  unsoldLines,
  UNSOLD_DAYS,
  wholePeso,
  type BusinessReport,
  type ProductReport,
  type ReportProduct,
  type ReportTab,
} from "@/lib/reports";

interface Notice {
  level: "urgent" | "info";
  title: string;
  detail: string;
  tab: ReportTab;
}

/** The first few names, and how many more there are. */
function names(products: ReportProduct[]): string {
  const more = products.length - 3;
  const shown = products.slice(0, 3).map((product) => product.name);
  return more > 0 ? `${shown.join(", ")}, and ${more} more` : shown.join(", ");
}

/** What the owner should look at, most urgent first. */
function noticesFor(report: BusinessReport, stock: ProductReport): Notice[] {
  const { current, previous } = report;
  const notices: Notice[] = [];
  const running = reorderLines(stock.products, 3);
  const out = running.filter((product) => (product.stock ?? 0) <= 0);
  const soon = running.filter((product) => (product.stock ?? 0) > 0);
  if (out.length > 0) {
    const missed = out.reduce(
      (sum, product) => sum + product.dailyRate * product.price,
      0,
    );
    notices.push({
      level: "urgent",
      title: `${plural(out.length, "product")} that customers buy ${out.length === 1 ? "is" : "are"} out of stock`,
      detail: `Usually about ${wholePeso(missed)} in sales a day: ${names(out)}`,
      tab: "stock",
    });
  }
  if (soon.length > 0) {
    notices.push({
      level: "urgent",
      title: `${plural(soon.length, "product")} will run out within 3 days`,
      detail: names(soon),
      tab: "stock",
    });
  }

  const losing = stock.products
    .filter((product) => (product.current.profit ?? 0) < -0.005)
    .sort((a, b) => (a.current.profit ?? 0) - (b.current.profit ?? 0));
  if (losing.length > 0) {
    const lost = losing.reduce(
      (sum, product) => sum - (product.current.profit ?? 0),
      0,
    );
    notices.push({
      level: "urgent",
      title: `${plural(losing.length, "product")} sold at a loss`,
      detail: `${wholePeso(lost)} below cost: ${names(losing)}`,
      tab: "products",
    });
  }

  const marginDrop = previous ? previous.grossMargin - current.grossMargin : 0;
  if (previous && previous.revenue > 0 && current.revenue > 0 && marginDrop >= 1) {
    notices.push({
      level: "urgent",
      title: "You keep less from each sale",
      detail: `Gross margin went from ${percent(previous.grossMargin)} to ${percent(current.grossMargin)}`,
      tab: "financials",
    });
  }

  if (current.cogs.missingCostCount > 0) {
    notices.push({
      level: "info",
      title: "Profit looks higher than it is",
      detail: `${count(current.cogs.missingCostCount)} of ${plural(current.cogs.lineCount, "sold line")} have no cost saved, so they count as pure profit`,
      tab: "products",
    });
  }

  const unsold = unsoldLines(stock.products, stock.today);
  const stuck = unsold.reduce((sum, product) => sum + product.value, 0);
  if (stuck > 0) {
    notices.push({
      level: "info",
      title: `${wholePeso(stuck)} is sitting in stock that does not sell`,
      detail: `${plural(unsold.length, "product")} with no sale in ${UNSOLD_DAYS} days: ${names(unsold)}`,
      tab: "stock",
    });
  }
  return notices;
}

export function OverviewTab({
  report,
  stock,
  onOpen,
}: {
  report: BusinessReport;
  stock: ProductReport;
  onOpen: (tab: ReportTab) => void;
}) {
  const { current, previous, previousPeriod } = report;
  const notices = noticesFor(report, stock);
  const movers = stock.comparable
    ? stock.products
        .map((product) => ({
          product,
          change: product.current.sales - product.previous.sales,
        }))
        .filter((mover) => Math.abs(mover.change) >= 1)
        .sort((a, b) => b.change - a.change)
    : [];
  const rising = movers.filter((mover) => mover.change > 0).slice(0, 4);
  const falling = movers
    .filter((mover) => mover.change < 0)
    .slice(-4)
    .reverse();

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Figure label="Revenue" value={wholePeso(current.revenue)}>
          {previous ? (
            <>
              <Change current={current.revenue} previous={previous.revenue} />
              <p>{wholePeso(current.revenue / report.period.days)} a day</p>
            </>
          ) : null}
        </Figure>
        <Figure
          label="Gross profit"
          value={wholePeso(current.grossProfit)}
          tone={current.grossProfit < 0 ? "bad" : undefined}
        >
          {previous ? (
            <Change
              current={current.grossProfit}
              previous={previous.grossProfit}
            />
          ) : null}
          <p>{percent(current.grossMargin)} of revenue</p>
        </Figure>
        <Figure
          label="Net profit"
          value={wholePeso(current.netProfit)}
          tone={current.netProfit < 0 ? "bad" : undefined}
        >
          {previous ? (
            <Change current={current.netProfit} previous={previous.netProfit} />
          ) : null}
          <p>
            After {wholePeso(current.expenses.total)} in operating expenses
          </p>
        </Figure>
        <Figure label="Orders" value={count(current.orders)}>
          {previous ? (
            <Change current={current.orders} previous={previous.orders} />
          ) : null}
          <p>{wholePeso(current.averageOrder)} per order</p>
        </Figure>
      </div>
      <p className="text-xs text-muted-foreground">
        {previousPeriod
          ? `Changes are against the ${report.period.days} days before: ${dayRange(previousPeriod.startDay, previousPeriod.endDay)}${report.period.endDay === report.today ? ", up to the same time of day" : ""}.`
          : "There is nothing to compare with yet, because the shop was not selling for the whole period before this one."}
      </p>

      <TrendChart report={report} />

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Needs attention</CardTitle>
          </CardHeader>
          <CardContent>
            {notices.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <IconCircleCheck className="size-4 text-emerald-700" />
                Stock, prices, and margins look fine.
              </p>
            ) : (
              <ul className="-my-1 divide-y">
                {notices.map((notice) => {
                  const Icon =
                    notice.level === "urgent"
                      ? IconAlertTriangle
                      : IconInfoCircle;
                  return (
                    <li key={notice.title}>
                      <button
                        type="button"
                        onClick={() => onOpen(notice.tab)}
                        className="flex w-full items-start gap-3 rounded-md px-2 py-3 text-left hover:bg-muted/50"
                      >
                        <Icon
                          aria-label={
                            notice.level === "urgent" ? "Urgent" : "Note"
                          }
                          className={`mt-0.5 size-4 shrink-0 ${notice.level === "urgent" ? "text-red-600" : "text-muted-foreground"}`}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium">
                            {notice.title}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {notice.detail}
                          </span>
                        </span>
                        <IconChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>What moved your sales</CardTitle>
            <CardDescription>
              Products that gained or lost the most against the period before
            </CardDescription>
          </CardHeader>
          <CardContent>
            {rising.length + falling.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {stock.comparable
                  ? "No product changed."
                  : "This fills in once there is an earlier period to compare with."}
              </p>
            ) : (
              <div className="grid gap-6 sm:grid-cols-2">
                <Movers title="Up" movers={rising} />
                <Movers title="Down" movers={falling} />
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function Movers({
  title,
  movers,
}: {
  title: string;
  movers: Array<{ product: ReportProduct; change: number }>;
}) {
  return (
    <div className="min-w-0 space-y-3">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {movers.length === 0 ? (
        <p className="text-sm text-muted-foreground">None</p>
      ) : (
        movers.map(({ product, change }) => (
          <div key={product.id} className="flex justify-between gap-3 text-sm">
            <span className="min-w-0">
              <span className="block truncate font-medium">{product.name}</span>
              <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
                <span>{wholePeso(product.current.sales)} now</span>
                {product.active && product.stock != null && product.stock <= 0 ? (
                  <Badge variant="destructive">Out of stock</Badge>
                ) : null}
              </span>
            </span>
            <span
              className={`shrink-0 tabular-nums ${change > 0 ? "text-emerald-700" : "text-red-600"}`}
            >
              {change > 0 ? "+" : "−"}
              {wholePeso(Math.abs(change))}
            </span>
          </div>
        ))
      )}
    </div>
  );
}
