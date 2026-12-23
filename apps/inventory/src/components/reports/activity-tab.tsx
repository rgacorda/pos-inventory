"use client";

import { useState } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { BarList } from "@/components/reports/figures";
import {
  ReportTable,
  type ReportColumn,
} from "@/components/reports/report-table";
import {
  count,
  percent,
  plural,
  wholePeso,
  type ActivityReport,
  type Handler,
} from "@/lib/reports";

const WEEKDAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

const PAYMENT_LABELS: Record<string, string> = {
  CASH: "Cash",
  CARD: "Card",
  DIGITAL_WALLET: "E-Wallet",
  STORE_CREDIT: "Store credit",
};

function hourName(hour: number): string {
  return `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`;
}

const HANDLER_COLUMNS: ReportColumn<Handler>[] = [
  {
    label: "Name",
    sort: (row) => row.name,
    cell: (row) => <span className="font-medium">{row.name}</span>,
  },
  {
    label: "Orders",
    numeric: true,
    sort: (row) => row.orders,
    cell: (row) => count(row.orders),
  },
  {
    label: "Sales",
    numeric: true,
    sort: (row) => row.revenue,
    cell: (row) => wholePeso(row.revenue),
  },
  {
    label: "Per order",
    numeric: true,
    sort: (row) => (row.orders > 0 ? row.revenue / row.orders : null),
    cell: (row) =>
      row.orders > 0 ? wholePeso(row.revenue / row.orders) : "—",
  },
  {
    label: "Items per order",
    numeric: true,
    sort: (row) => (row.orders > 0 ? row.units / row.orders : null),
    cell: (row) => (row.orders > 0 ? count(row.units / row.orders) : "—"),
  },
  {
    label: "Discounts given",
    numeric: true,
    sort: (row) => row.discount,
    cell: (row) => wholePeso(row.discount),
  },
  {
    label: "Voided orders",
    numeric: true,
    sort: (row) => row.voids / (row.orders + row.voids),
    cell: (row) => (
      <>
        {count(row.voids)}
        {row.voids > 0 ? (
          <span className="block text-xs text-muted-foreground">
            {percent((row.voids / (row.orders + row.voids)) * 100)} ·{" "}
            {wholePeso(row.voidAmount)}
          </span>
        ) : null}
      </>
    ),
  },
];

export function ActivityTab({
  activity,
  payments,
}: {
  activity: ActivityReport;
  payments: Array<{ method: string; amount: number }>;
}) {
  const [by, setBy] = useState<"cashiers" | "registers">("cashiers");
  const paid = payments.reduce((sum, payment) => sum + payment.amount, 0);

  return (
    <div className="space-y-4">
      <BusyHours activity={activity} />

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1.5">
            <CardTitle>Staff and registers</CardTitle>
            <CardDescription>
              Sales depend on the shift. Compare the size of each order, and
              look into discounts or voids that are far above the others.
            </CardDescription>
          </div>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            aria-label="Group by"
            value={by}
            onValueChange={(value) => value && setBy(value as typeof by)}
          >
            <ToggleGroupItem value="cashiers" className="px-3">
              Cashiers
            </ToggleGroupItem>
            <ToggleGroupItem value="registers" className="px-3">
              Registers
            </ToggleGroupItem>
          </ToggleGroup>
        </CardHeader>
        <CardContent>
          <ReportTable
            key={by}
            rows={activity[by]}
            columns={HANDLER_COLUMNS}
            rowKey={(row) => `${row.id} ${row.name}`}
            empty="No orders in this period."
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>How customers pay</CardTitle>
        </CardHeader>
        <CardContent>
          {paid > 0 ? (
            <BarList
              rows={payments.map(({ method, amount }) => ({
                name: PAYMENT_LABELS[method] ?? method,
                value: amount,
                figure: wholePeso(amount),
                note: percent((amount / paid) * 100),
              }))}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              No payments in this period.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/** Average orders for each hour of each weekday, darker when busier. */
function BusyHours({ activity }: { activity: ActivityReport }) {
  const slots = activity.hours
    .map((slot) => ({
      ...slot,
      average: slot.orders / Math.max(1, activity.weekdayCounts[slot.weekday]),
    }))
    .sort((a, b) => b.average - a.average);
  const [busiest] = slots;
  if (!busiest) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Busy hours</CardTitle>
          <CardDescription>No orders in this period.</CardDescription>
        </CardHeader>
      </Card>
    );
  }
  const open = Math.min(...slots.map((slot) => slot.hour));
  const close = Math.max(...slots.map((slot) => slot.hour));
  const hours = Array.from({ length: close - open + 1 }, (_, i) => open + i);
  const at = new Map(
    slots.map((slot) => [`${slot.weekday} ${slot.hour}`, slot]),
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Busy hours</CardTitle>
        <CardDescription>
          Orders in a usual hour. The busiest is {WEEKDAYS[busiest.weekday]} at{" "}
          {hourName(busiest.hour)}, with about{" "}
          {plural(Math.round(busiest.average * 10) / 10, "order")}.
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full min-w-[640px] border-separate border-spacing-0.5 text-center text-xs tabular-nums">
          <thead className="text-muted-foreground">
            <tr>
              <th />
              {hours.map((hour) => (
                <th key={hour} scope="col" className="pb-1 font-normal">
                  {hourName(hour)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {WEEKDAYS.map((weekday, index) => (
              <tr key={weekday}>
                <th
                  scope="row"
                  className="pr-2 text-left font-normal text-muted-foreground"
                >
                  {weekday}
                </th>
                {hours.map((hour) => {
                  const slot = at.get(`${index} ${hour}`);
                  const share = (slot?.average ?? 0) / busiest.average;
                  return (
                    <td
                      key={hour}
                      className="h-8 rounded-sm bg-muted/50"
                      title={`${weekday} ${hourName(hour)}: ${plural(slot?.orders ?? 0, "order")} in total, ${wholePeso(slot?.revenue ?? 0)}`}
                      style={
                        slot
                          ? {
                              background: `color-mix(in oklab, var(--chart-2) ${Math.round(8 + share * 62)}%, var(--card))`,
                            }
                          : undefined
                      }
                    >
                      {slot ? count(slot.average) : ""}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}
