"use client";

import { useState } from "react";
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
} from "recharts";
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
import { TableArea } from "@/components/table-area";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  axisPeso,
  count,
  dayRange,
  percent,
  percentChange,
  shortDay,
  wholePeso,
  type BusinessReport,
  type SeriesPoint,
  type TrendMetric,
} from "@/lib/reports";

const METRICS: Record<TrendMetric, string> = {
  revenue: "Revenue",
  grossProfit: "Gross profit",
  orders: "Orders",
};

const BAR = "color-mix(in oklab, var(--chart-2) 38%, var(--card))";
const PARTIAL_BAR = "color-mix(in oklab, var(--chart-2) 16%, var(--card))";
const AVERAGE = "var(--chart-2)";
const PREVIOUS = "color-mix(in oklab, var(--muted-foreground) 70%, var(--card))";

function LegendKey({
  color,
  line = false,
  children,
}: {
  color: string;
  line?: boolean;
  children: React.ReactNode;
}) {
  return (
    <span className="flex items-center gap-2">
      <span
        aria-hidden
        className={line ? "h-0.5 w-4 rounded-full" : "size-2.5 rounded-[2px]"}
        style={{ background: color }}
      />
      {children}
    </span>
  );
}

/**
 * Each day or week, the moving average that shows where it is heading, and the
 * same average one period earlier.
 */
export function TrendChart({ report }: { report: BusinessReport }) {
  const [metric, setMetric] = useState<TrendMetric>("revenue");
  const [asTable, setAsTable] = useState(false);
  const { series, today } = report;
  const weekly = series.bucket === "week";
  const averageName = weekly ? "4-week average" : "7-day average";
  const amount = (value: number) =>
    metric === "orders" ? count(value) : wholePeso(value);
  const rows = series.points.map((point) => ({
    point,
    value: point[metric],
    average: point.average?.[metric] ?? null,
    // Without a full earlier period, only a stub of its line could be drawn.
    previousAverage: report.previousPeriod
      ? (point.previousAverage?.[metric] ?? null)
      : null,
  }));
  const latest = rows.findLast((row) => row.average != null);
  const change =
    latest?.average != null && latest.previousAverage != null
      ? percentChange(latest.average, latest.previousAverage)
      : null;
  const hasPrevious = rows.some((row) => row.previousAverage != null);
  const includesToday = report.period.endDay === today;

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1.5">
          <CardTitle>Sales trend</CardTitle>
          <CardDescription>
            {latest?.average != null ? (
              <>
                Averaging{" "}
                <span className="font-medium text-foreground">
                  {amount(latest.average)}
                  {metric === "orders" ? " orders" : ""} a{" "}
                  {weekly ? "week" : "day"}
                </span>
                {change == null
                  ? ""
                  : Math.abs(change) < 0.5
                    ? ", level with one period earlier"
                    : `, ${percent(Math.abs(change))} ${change > 0 ? "higher" : "lower"} than one period earlier`}
                .
                {includesToday
                  ? " Today joins the average when the day is over."
                  : ""}
              </>
            ) : (
              `The ${averageName} appears after ${series.averageDays} days of sales.`
            )}
          </CardDescription>
        </div>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          aria-label="Figure to show"
          value={metric}
          onValueChange={(value) => value && setMetric(value as TrendMetric)}
        >
          {(Object.keys(METRICS) as TrendMetric[]).map((key) => (
            <ToggleGroupItem key={key} value={key} className="px-3">
              {METRICS[key]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground">
          <LegendKey color={BAR}>{weekly ? "Each week" : "Each day"}</LegendKey>
          <LegendKey color={AVERAGE} line>
            {averageName}
          </LegendKey>
          {hasPrevious ? (
            <LegendKey color={PREVIOUS} line>
              {averageName}, one period earlier
            </LegendKey>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto h-7 text-xs"
            aria-pressed={asTable}
            onClick={() => setAsTable((shown) => !shown)}
          >
            {asTable ? "Show chart" : "Show table"}
          </Button>
        </div>
        {asTable ? (
          <TableArea className="max-h-[320px]">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{weekly ? "Week" : "Day"}</TableHead>
                  <TableHead className="text-right">
                    {METRICS[metric]}
                  </TableHead>
                  <TableHead className="text-right">{averageName}</TableHead>
                  <TableHead className="text-right">
                    One period earlier
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="tabular-nums">
                {rows.map((row) => (
                  <TableRow key={row.point.to}>
                    <TableCell>
                      {dayRange(row.point.from, row.point.to)}
                    </TableCell>
                    <TableCell className="text-right">
                      {amount(row.value)}
                    </TableCell>
                    <TableCell className="text-right">
                      {row.average == null ? "—" : amount(row.average)}
                    </TableCell>
                    <TableCell className="text-right">
                      {row.previousAverage == null
                        ? "—"
                        : amount(row.previousAverage)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableArea>
        ) : (
          <ChartContainer config={{}} className="aspect-auto h-[320px] w-full">
            <ComposedChart data={rows} margin={{ left: 0, right: 8, top: 8 }}>
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="point.to"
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
                tickFormatter={(value: number) =>
                  metric === "orders" ? count(value) : axisPeso(value)
                }
              />
              <ChartTooltip
                content={({ active, payload }) => {
                  const row = payload?.[0]?.payload as
                    | (typeof rows)[number]
                    | undefined;
                  if (!active || !row) return null;
                  return (
                    <TrendTooltip
                      point={row.point}
                      today={today}
                      lines={[
                        [METRICS[metric], BAR, row.value],
                        [averageName, AVERAGE, row.average],
                        ["One period earlier", PREVIOUS, row.previousAverage],
                      ]}
                      amount={amount}
                    />
                  );
                }}
              />
              <Bar
                dataKey="value"
                maxBarSize={24}
                radius={[4, 4, 0, 0]}
                isAnimationActive={false}
              >
                {rows.map((row) => (
                  <Cell
                    key={row.point.to}
                    fill={row.point.partial ? PARTIAL_BAR : BAR}
                  />
                ))}
              </Bar>
              <Line
                dataKey="previousAverage"
                type="monotone"
                stroke={PREVIOUS}
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
              <Line
                dataKey="average"
                type="monotone"
                stroke={AVERAGE}
                strokeWidth={2.5}
                dot={false}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}

function TrendTooltip({
  point,
  today,
  lines,
  amount,
}: {
  point: SeriesPoint;
  today: string;
  lines: Array<[label: string, color: string, value: number | null]>;
  amount: (value: number) => string;
}) {
  return (
    <div className="grid gap-1.5 rounded-lg border bg-background px-3 py-2 text-xs shadow-xl">
      <p className="font-medium">
        {dayRange(point.from, point.to)}
        {point.to === today ? " (so far)" : ""}
      </p>
      {lines.map(([label, color, value]) =>
        value == null ? null : (
          <div key={label} className="flex items-center justify-between gap-6">
            <span className="flex items-center gap-2 text-muted-foreground">
              <span
                aria-hidden
                className="h-0.5 w-3 rounded-full"
                style={{ background: color }}
              />
              {label}
            </span>
            <span className="font-medium tabular-nums">{amount(value)}</span>
          </div>
        ),
      )}
    </div>
  );
}
