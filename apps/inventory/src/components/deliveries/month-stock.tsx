"use client";

import { useEffect, useState } from "react";
import { endOfMonth, format, startOfMonth } from "date-fns";
import { Skeleton } from "@/components/ui/skeleton";
import { apiClient } from "@/lib/api-client";
import { peso, plural, type PeriodTotals } from "@/lib/reports";

/** Says whether the month put more stock on the shelves than it took off. */
function balance(received: number, sold: number): string {
  const added = Math.round((received - sold) * 100) / 100;
  if (added > 0) return `You received ${peso(added)} more stock than you sold.`;
  if (added < 0) return `You sold ${peso(-added)} more stock than you received.`;
  return "You received as much stock as you sold.";
}

/**
 * What came in during a month next to what was sold, both at cost. The sold
 * cost is the cost of goods sold on the Reports page, so the two always agree.
 */
export function MonthStock({
  label,
  month,
  received,
  showSold,
}: {
  label: string;
  month: Date;
  received: number;
  showSold: boolean;
}) {
  const [sold, setSold] = useState<PeriodTotals["cogs"] | null>(null);
  const [failed, setFailed] = useState(false);
  const from = format(startOfMonth(month), "yyyy-MM-dd");
  const to = format(endOfMonth(month), "yyyy-MM-dd");

  useEffect(() => {
    if (!showSold) return;
    let ignore = false;
    apiClient.getBusinessReport(from, to).then(
      (report) => {
        if (!ignore) setSold(report.current.cogs);
      },
      () => {
        if (!ignore) setFailed(true);
      },
    );
    return () => {
      ignore = true;
    };
  }, [showSold, from, to]);

  return (
    <section aria-label={label} className="rounded-lg border px-4 py-3">
      <p className="text-sm text-muted-foreground">
        {label} · {format(month, "MMMM yyyy")}
      </p>
      <dl className="mt-2 flex flex-wrap gap-x-8 gap-y-2">
        <div>
          <dt className="text-xs text-muted-foreground">Received</dt>
          <dd className="text-2xl font-semibold tabular-nums">
            {peso(received)}
          </dd>
        </div>
        {showSold ? (
          <div>
            <dt className="text-xs text-muted-foreground">Sold, at cost</dt>
            <dd className="text-2xl font-semibold tabular-nums">
              {sold ? (
                peso(sold.total)
              ) : failed ? (
                "—"
              ) : (
                <Skeleton className="h-8 w-32" />
              )}
            </dd>
          </div>
        ) : null}
      </dl>
      {showSold ? (
        <p className="mt-2 min-h-5 text-sm text-muted-foreground">
          {sold
            ? balance(received, sold.total)
            : failed
              ? "Could not load what was sold. Reload the page to try again."
              : null}
        </p>
      ) : null}
      {sold && sold.missingCostCount > 0 ? (
        <p className="text-xs text-amber-700">
          {plural(sold.missingCostCount, "sold line")} had no cost saved, so the
          sold amount is lower than it should be.
        </p>
      ) : null}
    </section>
  );
}
