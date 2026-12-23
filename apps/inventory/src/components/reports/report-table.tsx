"use client";

import { useState, type ReactNode } from "react";
import { IconArrowDown, IconArrowUp } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 25;

export interface ReportColumn<Row> {
  label: string;
  /** Numbers are right-aligned and sort from the highest first. */
  numeric?: boolean;
  /** Rows with null go last in either direction. */
  sort?: (row: Row) => number | string | null;
  cell: (row: Row) => ReactNode;
}

/** A table that sorts by its headers and shows a page at a time. */
export function ReportTable<Row>({
  rows,
  columns,
  rowKey,
  empty,
}: {
  /** In the order to show until a header is clicked. */
  rows: Row[];
  columns: ReportColumn<Row>[];
  rowKey: (row: Row) => string;
  empty: string;
}) {
  const [sort, setSort] = useState<{ label: string; down: boolean } | null>(
    null,
  );
  const [page, setPage] = useState(0);

  const sortBy = columns.find((column) => column.label === sort?.label)?.sort;
  const sorted = sortBy
    ? [...rows].sort((a, b) => {
        const left = sortBy(a);
        const right = sortBy(b);
        if (left == null || right == null) {
          return Number(left == null) - Number(right == null);
        }
        const order =
          typeof left === "string"
            ? left.localeCompare(String(right))
            : left - Number(right);
        return sort?.down ? -order : order;
      })
    : rows;
  const lastPage = Math.max(0, Math.ceil(sorted.length / PAGE_SIZE) - 1);
  const shown = Math.min(page, lastPage);

  if (rows.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">{empty}</p>
    );
  }

  return (
    <div className="space-y-3">
      <Table>
        <TableHeader>
          <TableRow>
            {columns.map((column) => {
              const sorting = sort?.label === column.label;
              const Arrow = sort?.down ? IconArrowDown : IconArrowUp;
              return (
                <TableHead
                  key={column.label}
                  className={column.numeric ? "text-right" : undefined}
                  aria-sort={
                    sorting
                      ? sort?.down
                        ? "descending"
                        : "ascending"
                      : undefined
                  }
                >
                  {column.sort ? (
                    <button
                      type="button"
                      className={cn(
                        "inline-flex items-center gap-1 rounded-sm hover:underline focus-visible:outline-2",
                        column.numeric && "flex-row-reverse",
                      )}
                      onClick={() => {
                        setPage(0);
                        setSort({
                          label: column.label,
                          down: sorting ? !sort?.down : !!column.numeric,
                        });
                      }}
                    >
                      {column.label}
                      {sorting ? <Arrow className="size-3.5" /> : null}
                    </button>
                  ) : (
                    column.label
                  )}
                </TableHead>
              );
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted
            .slice(shown * PAGE_SIZE, (shown + 1) * PAGE_SIZE)
            .map((row) => (
              <TableRow key={rowKey(row)}>
                {columns.map((column) => (
                  <TableCell
                    key={column.label}
                    className={
                      column.numeric ? "text-right tabular-nums" : undefined
                    }
                  >
                    {column.cell(row)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
        </TableBody>
      </Table>
      {lastPage > 0 ? (
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>
            {shown * PAGE_SIZE + 1}–
            {Math.min((shown + 1) * PAGE_SIZE, sorted.length)} of{" "}
            {sorted.length}
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={shown === 0}
              onClick={() => setPage(shown - 1)}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={shown === lastPage}
              onClick={() => setPage(shown + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
