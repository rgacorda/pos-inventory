"use client";

import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Change } from "@/components/reports/figures";
import {
  axisPeso,
  count,
  dayRange,
  EXPENSE_LABELS,
  percent,
  peso,
  plural,
  shortDay,
  wholePeso,
  type BusinessReport,
  type PeriodTotals,
  type SeriesPoint,
} from "@/lib/reports";
import { cn } from "@/lib/utils";

interface StatementRow {
  label: string;
  pick: (totals: PeriodTotals) => number;
  /** A total stands out. A detail is part of the row above it. */
  kind?: "total" | "detail";
  /** Money going out is shown in brackets. */
  cost?: boolean;
  goodWhen?: "up" | "down" | "neither";
}

function statementRows(report: BusinessReport): StatementRow[] {
  const { current, previous } = report;
  const returned = current.cogs.returnedCost || previous?.cogs.returnedCost;
  const types = new Set([
    ...Object.keys(current.expenses.byType),
    ...Object.keys(previous?.expenses.byType ?? {}),
  ]);
  return [
    { label: "Revenue", pick: (totals) => totals.revenue, kind: "total" },
    {
      label: "Cost of goods sold",
      pick: (totals) => totals.cogs.total,
      cost: true,
      goodWhen: "neither",
    },
    ...(returned
      ? ([
          {
            label: "Sold",
            pick: (totals) => totals.cogs.soldCost,
            kind: "detail",
            cost: true,
            goodWhen: "neither",
          },
          {
            label: "Returned by customers",
            pick: (totals) => totals.cogs.returnedCost,
            kind: "detail",
            goodWhen: "neither",
          },
        ] satisfies StatementRow[])
      : []),
    {
      label: "Gross profit",
      pick: (totals) => totals.grossProfit,
      kind: "total",
    },
    {
      label: "Operating expenses",
      pick: (totals) => totals.expenses.total,
      cost: true,
      goodWhen: "down",
    },
    ...[...types].sort().map(
      (type): StatementRow => ({
        label: EXPENSE_LABELS[type] ?? type,
        pick: (totals) => totals.expenses.byType[type] ?? 0,
        kind: "detail",
        cost: true,
        goodWhen: "down",
      }),
    ),
    { label: "Net profit", pick: (totals) => totals.netProfit, kind: "total" },
  ];
}

export function FinancialsTab({ report }: { report: BusinessReport }) {
  const { current, previous, previousPeriod, period, series } = report;
  const { purchases, cogs } = current;
  const added = purchases.total - cogs.total;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <CardTitle>Profit and loss</CardTitle>
            <CardDescription>
              {dayRange(period.startDay, period.endDay)}
              {previousPeriod
                ? ` against ${dayRange(previousPeriod.startDay, previousPeriod.endDay)}`
                : ""}
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" asChild>
            <Link href="/expenses">Expenses</Link>
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead />
                <TableHead className="text-right">This period</TableHead>
                <TableHead className="text-right">Of revenue</TableHead>
                {previous ? (
                  <>
                    <TableHead className="text-right">Period before</TableHead>
                    <TableHead className="text-right">Change</TableHead>
                  </>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody className="tabular-nums">
              {statementRows(report).map((row) => {
                const amount = row.pick(current);
                const show = (value: number) =>
                  row.cost && value > 0 ? `(${peso(value)})` : peso(value);
                const loss = row.kind === "total" && amount < 0;
                return (
                  <TableRow
                    key={`${row.kind ?? "row"} ${row.label}`}
                    className={cn(
                      row.kind === "total" && "bg-muted/50 font-semibold",
                      row.kind === "detail" &&
                        "border-0 text-xs text-muted-foreground",
                    )}
                  >
                    <TableCell
                      className={row.kind === "detail" ? "py-1 pl-6" : undefined}
                    >
                      {row.label}
                    </TableCell>
                    <TableCell
                      className={cn(
                        "text-right",
                        row.kind === "detail" && "py-1",
                        loss && "text-red-600",
                      )}
                    >
                      {show(amount)}
                    </TableCell>
                    <TableCell
                      className={cn(
                        "text-right",
                        row.kind === "detail" && "py-1",
                      )}
                    >
                      {current.revenue > 0
                        ? percent((amount / current.revenue) * 100)
                        : "—"}
                    </TableCell>
                    {previous ? (
                      <>
                        <TableCell
                          className={cn(
                            "text-right",
                            row.kind === "detail" && "py-1",
                          )}
                        >
                          {show(row.pick(previous))}
                        </TableCell>
                        <TableCell
                          className={cn(
                            "text-right text-xs font-normal",
                            row.kind === "detail" && "py-1",
                          )}
                        >
                          <Change
                            current={amount}
                            previous={row.pick(previous)}
                            goodWhen={row.goodWhen}
                          />
                        </TableCell>
                      </>
                    ) : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <p className="text-xs text-muted-foreground">
            {count(cogs.unitsSold)} units sold
            {cogs.unitsReturned > 0
              ? ` and ${count(cogs.unitsReturned)} returned`
              : ""}
            , each at the cost saved on the day of the sale.
            {cogs.missingCostCount > 0 ? (
              <span className="text-amber-700">
                {" "}
                {count(cogs.missingCostCount)} of{" "}
                {plural(cogs.lineCount, "sold line")} have no cost saved, so
                profit looks higher than it is.
              </span>
            ) : null}
          </p>
        </CardContent>
      </Card>

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <RunningTotals
          title="Paying the bills"
          description={
            current.netProfit >= 0
              ? `Gross profit covered every expense, with ${wholePeso(current.netProfit)} left.`
              : `Gross profit is ${wholePeso(-current.netProfit)} short of the expenses.`
          }
          points={series.points}
          lines={[
            { key: "grossProfit", label: "Gross profit", color: "var(--chart-2)" },
            { key: "expenses", label: "Expenses", color: "var(--chart-1)" },
          ]}
        />
        <RunningTotals
          title="Buying and selling stock"
          description={
            purchases.deliveriesCount === 0
              ? "No deliveries were received in this period."
              : added >= 0
                ? `You received ${wholePeso(added)} more stock than you sold, at cost.`
                : `You sold ${wholePeso(-added)} more stock than you received, at cost.`
          }
          points={series.points}
          lines={[
            { key: "cogs", label: "Stock sold", color: "var(--chart-2)" },
            { key: "purchases", label: "Stock received", color: "var(--chart-1)" },
          ]}
        >
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 border-t pt-3 text-sm">
            <dt className="text-muted-foreground">
              Goods in {plural(purchases.deliveriesCount, "delivery", "deliveries")}
            </dt>
            <dd className="text-right tabular-nums">
              {peso(purchases.goodsValue)}
            </dd>
            {purchases.discount > 0 ? (
              <>
                <dt className="text-muted-foreground">Supplier discounts</dt>
                <dd className="text-right tabular-nums">
                  ({peso(purchases.discount)})
                </dd>
              </>
            ) : null}
            {purchases.returnCredit > 0 ? (
              <>
                <dt className="text-muted-foreground">Credit for returns</dt>
                <dd className="text-right tabular-nums">
                  ({peso(purchases.returnCredit)})
                </dd>
              </>
            ) : null}
            <dt className="font-medium">Paid to suppliers</dt>
            <dd className="text-right font-medium tabular-nums">
              {peso(purchases.total)}
            </dd>
          </dl>
        </RunningTotals>
      </div>
    </div>
  );
}

type Amounts = "grossProfit" | "expenses" | "cogs" | "purchases";

/**
 * Two amounts added up over the period. Rent and deliveries come in lumps, so
 * day by day they only make spikes. Added up, the gap between the lines is the
 * answer.
 */
function RunningTotals({
  title,
  description,
  points,
  lines,
  children,
}: {
  title: string;
  description: string;
  points: SeriesPoint[];
  lines: Array<{ key: Amounts; label: string; color: string }>;
  children?: React.ReactNode;
}) {
  const sums = Object.fromEntries(lines.map((line) => [line.key, 0]));
  const rows = points.map((point) => {
    for (const line of lines) sums[line.key] += point[line.key];
    return { ...sums, to: point.to } as Record<Amounts, number> & {
      to: string;
    };
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
          {lines.map((line) => (
            <span key={line.key} className="flex items-center gap-2">
              <span
                aria-hidden
                className="h-0.5 w-4 rounded-full"
                style={{ background: line.color }}
              />
              {line.label}{" "}
              <span className="font-medium text-foreground tabular-nums">
                {wholePeso(rows.at(-1)?.[line.key] ?? 0)}
              </span>
            </span>
          ))}
        </div>
        <ChartContainer config={{}} className="aspect-auto h-[240px] w-full">
          <LineChart data={rows} margin={{ left: 0, right: 8, top: 8 }}>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="to"
              tickFormatter={shortDay}
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              interval="equidistantPreserveStart"
              minTickGap={24}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={56}
              tickFormatter={axisPeso}
            />
            <ChartTooltip
              content={({ active, payload }) => {
                const row = payload?.[0]?.payload as
                  | (typeof rows)[number]
                  | undefined;
                if (!active || !row) return null;
                return (
                  <div className="grid gap-1.5 rounded-lg border bg-background px-3 py-2 text-xs shadow-xl">
                    <p className="font-medium">
                      {shortDay(points[0].from)} to {shortDay(row.to)}
                    </p>
                    {lines.map((line) => (
                      <div
                        key={line.key}
                        className="flex items-center justify-between gap-6"
                      >
                        <span className="flex items-center gap-2 text-muted-foreground">
                          <span
                            aria-hidden
                            className="h-0.5 w-3 rounded-full"
                            style={{ background: line.color }}
                          />
                          {line.label}
                        </span>
                        <span className="font-medium tabular-nums">
                          {wholePeso(row[line.key])}
                        </span>
                      </div>
                    ))}
                  </div>
                );
              }}
            />
            {lines.map((line) => (
              <Line
                key={line.key}
                dataKey={line.key}
                type="linear"
                stroke={line.color}
                strokeWidth={2}
                dot={rows.length === 1}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ChartContainer>
        {children}
      </CardContent>
    </Card>
  );
}
