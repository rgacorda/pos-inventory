import { marginLevel, type MarginLevel, type MarginThresholds } from "@pos/shared-utils";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export const MARGIN_LEVELS: Record<MarginLevel, { label: string; className: string }> = {
  NEGATIVE: {
    label: "Losing money",
    className: "bg-red-600 text-white",
  },
  CRITICAL: {
    label: "Critical",
    className: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200",
  },
  LOW: {
    label: "Low",
    className: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  },
  ACCEPTABLE: {
    label: "Acceptable",
    className: "bg-secondary text-secondary-foreground",
  },
  GOOD: {
    label: "Good",
    className: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200",
  },
  NO_COST: {
    label: "No cost",
    className: "border-border bg-transparent text-muted-foreground",
  },
};

export function marginText(margin: number | null) {
  return margin == null ? "—" : `${margin.toFixed(2)}%`;
}

/** A gross margin, coloured by level. The level is also in the tooltip. */
export function MarginBadge({
  margin,
  thresholds,
}: {
  margin: number | null;
  thresholds: MarginThresholds;
}) {
  const level = MARGIN_LEVELS[marginLevel(margin, thresholds)];
  return (
    <Badge className={cn("tabular-nums", level.className)} title={level.label}>
      {margin == null ? level.label : marginText(margin)}
    </Badge>
  );
}
