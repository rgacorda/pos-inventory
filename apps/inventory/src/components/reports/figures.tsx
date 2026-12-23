import type { ReactNode } from "react";
import { IconArrowDownRight, IconArrowUpRight } from "@tabler/icons-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { percent, percentChange, wholePeso } from "@/lib/reports";
import { cn } from "@/lib/utils";

/** A headline number with a line or two of context under it. */
export function Figure({
  label,
  value,
  tone,
  children,
}: {
  label: string;
  value: string;
  tone?: "bad";
  children?: ReactNode;
}) {
  return (
    <Card className="gap-2">
      <CardHeader>
        <CardTitle className="text-sm font-medium">{label}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-1">
        <p className={cn("text-2xl font-bold", tone === "bad" && "text-red-600")}>
          {value}
        </p>
        <div className="space-y-1 text-xs text-muted-foreground">{children}</div>
      </CardContent>
    </Card>
  );
}

/**
 * The change from the period before. A percent of a loss or of nothing means
 * nothing, so those show the amount instead.
 */
export function Change({
  current,
  previous,
  goodWhen = "up",
  suffix = "",
}: {
  current: number;
  previous: number;
  /** Neither, for spending that is not good or bad by itself. */
  goodWhen?: "up" | "down" | "neither";
  suffix?: string;
}) {
  const difference = current - previous;
  const relative = percentChange(current, previous);
  if (Math.abs(difference) < 0.005 || (relative != null && Math.abs(relative) < 0.05)) {
    return <span className="text-muted-foreground">No change{suffix}</span>;
  }
  const up = difference > 0;
  const Icon = up ? IconArrowUpRight : IconArrowDownRight;
  const good = goodWhen === "neither" ? null : up === (goodWhen === "up");
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 align-middle",
        good === true && "text-emerald-700",
        good === false && "text-red-600",
        good == null && "text-muted-foreground",
      )}
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span>
        {up ? "Up" : "Down"}{" "}
        {relative == null
          ? wholePeso(Math.abs(difference))
          : percent(Math.abs(relative))}
        {suffix}
      </span>
    </span>
  );
}

/** Rows of a name, a figure, and a bar sized against the largest one. */
export function BarList({
  rows,
}: {
  rows: Array<{ name: string; value: number; figure: string; note?: string }>;
}) {
  const largest = Math.max(...rows.map((row) => row.value), 1);
  return (
    <ul className="space-y-3">
      {rows.map((row) => (
        <li key={row.name} className="space-y-1.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
            <span className="max-w-full truncate font-medium">{row.name}</span>
            <span className="tabular-nums">
              {row.figure}
              {row.note ? (
                <span className="text-muted-foreground"> · {row.note}</span>
              ) : null}
            </span>
          </div>
          <div className="h-2 rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-chart-2"
              style={{
                width: `${Math.max(0, (row.value / largest) * 100)}%`,
              }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
