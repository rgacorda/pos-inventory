"use client";

import {
  endOfMonth,
  format,
  min,
  parseISO,
  startOfMonth,
  subDays,
  subMonths,
} from "date-fns";
import { IconCalendar } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

/** Calendar days as YYYY-MM-DD, read by the server in the shop's time zone. */
export interface ReportRange {
  from: string;
  to: string;
}

const day = (date: Date) => format(date, "yyyy-MM-dd");
const lastDays = (days: number) => (): ReportRange => ({
  from: day(subDays(new Date(), days - 1)),
  to: day(new Date()),
});

/** Whole weeks, so each period has the same number of weekends. */
const PRESETS: Array<{ label: string; range: () => ReportRange }> = [
  { label: "7 days", range: lastDays(7) },
  { label: "4 weeks", range: lastDays(28) },
  { label: "13 weeks", range: lastDays(91) },
  {
    label: "This month",
    range: () => ({ from: day(startOfMonth(new Date())), to: day(new Date()) }),
  },
  {
    label: "Last month",
    range: () => {
      const month = subMonths(new Date(), 1);
      return { from: day(startOfMonth(month)), to: day(endOfMonth(month)) };
    },
  },
  { label: "1 year", range: lastDays(364) },
];

export const defaultRange = PRESETS[1].range;

export function ReportRangePicker({
  value,
  onChange,
}: {
  value: ReportRange;
  onChange: (range: ReportRange) => void;
}) {
  const active = PRESETS.find((preset) => {
    const range = preset.range();
    return range.from === value.from && range.to === value.to;
  });

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="max-w-full overflow-x-auto">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          aria-label="Period"
          value={active?.label ?? ""}
          onValueChange={(label) => {
            const preset = PRESETS.find((option) => option.label === label);
            if (preset) onChange(preset.range());
          }}
        >
          {PRESETS.map((preset) => (
            <ToggleGroupItem
              key={preset.label}
              value={preset.label}
              className="px-3"
            >
              {preset.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm">
            <IconCalendar />
            {format(parseISO(value.from), "MMM d, yyyy")} –{" "}
            {format(parseISO(value.to), "MMM d, yyyy")}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="range"
            defaultMonth={parseISO(value.from)}
            selected={{ from: parseISO(value.from), to: parseISO(value.to) }}
            disabled={{ after: new Date() }}
            onSelect={(range) => {
              if (!range?.from) return;
              onChange({
                from: day(range.from),
                to: day(min([range.to ?? range.from, new Date()])),
              });
            }}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}
