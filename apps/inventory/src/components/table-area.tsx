"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  IconChevronLeft,
  IconChevronRight,
  IconChevronsLeft,
  IconChevronsRight,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** How many page numbers are offered at once. */
const PAGE_NUMBERS = 5;

/**
 * One page of rows that are already loaded. A new `resetKey` (the search,
 * filters, and sorting) goes back to the first page in the same render, and a
 * page that no longer exists falls back to the last one that does.
 */
export function usePagedRows<Row>(
  rows: Row[],
  pageSize: number,
  resetKey = "",
) {
  const [asked, setAsked] = useState({ page: 1, resetKey });
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(
    asked.resetKey === resetKey ? asked.page : 1,
    pageCount,
  );
  return {
    pageRows: rows.slice((page - 1) * pageSize, page * pageSize),
    area: { page, pageCount, resetKey },
    pager: {
      page,
      pageSize,
      total: rows.length,
      onPageChange: (next: number) => setAsked({ page: next, resetKey }),
    },
  };
}

/**
 * The frame around a table. It scrolls in both directions by itself, so the
 * header stays in view and the sideways scrollbar is never below the last row.
 * Turning the page starts at the top, and a short last page keeps the height of
 * the others, so the page buttons stay under the pointer.
 */
export function TableArea({
  children,
  page = 1,
  pageCount = 1,
  resetKey = "",
  busy = false,
  className,
}: {
  children: ReactNode;
  /** The page the rows belong to, not one that is still loading. */
  page?: number;
  pageCount?: number;
  /** Search, filters, and sorting. A change scrolls back to the top. */
  resetKey?: string;
  /** Rows are being read again. The old ones stay, dimmed if it takes long. */
  busy?: boolean;
  className?: string;
}) {
  const areaRef = useRef<HTMLDivElement>(null);
  const shown = useRef({ page, resetKey });
  const fullHeight = useRef(0);

  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const last = page >= pageCount;
    area.style.minHeight =
      last && pageCount > 1 && fullHeight.current
        ? `${fullHeight.current}px`
        : "";
    if (!last) fullHeight.current = area.offsetHeight;

    const before = shown.current;
    shown.current = { page, resetKey };
    if (before.page === page && before.resetKey === resetKey) return;
    area.scrollTop = 0;
    // Not on a new search, where it would flicker with every letter.
    if (
      before.resetKey === resetKey &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      area.animate([{ opacity: 0.4 }, { opacity: 1 }], {
        duration: 180,
        easing: "ease-out",
      });
    }
  }, [page, pageCount, resetKey]);

  return (
    <div
      ref={areaRef}
      data-slot="table-area"
      aria-busy={busy}
      className={cn(
        "relative max-h-[70dvh] overflow-auto overscroll-x-contain transition-opacity duration-200 [scrollbar-width:thin]",
        "[&_[data-slot=table-container]]:overflow-visible",
        "[&_[data-slot=table-header]]:sticky [&_[data-slot=table-header]]:top-0 [&_[data-slot=table-header]]:z-10 [&_[data-slot=table-header]]:bg-card",
        // A border would scroll away from a header that stays.
        "[&_[data-slot=table-head]]:shadow-[inset_0_-1px_0_var(--border)]",
        busy && "opacity-60 delay-200",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Rows to come, in place of a line of text that the table then pushes away. */
export function TableLoading({ label }: { label: string }) {
  return (
    <div
      role="status"
      className="animate-in fade-in fill-mode-backwards space-y-3 py-3 delay-150 duration-300"
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: 8 }, (_, row) => (
        <Skeleton
          key={row}
          className="h-9 w-full"
          style={{ opacity: 1 - row * 0.11 }}
        />
      ))}
    </div>
  );
}

/** Page buttons. Nothing is shown when everything fits on one page. */
export function TablePager({
  page,
  pageSize,
  total,
  onPageChange,
  noun = "results",
  showTotal = false,
  className,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  noun?: string;
  /** Show how many there are, also on a single page. */
  showTotal?: boolean;
  className?: string;
}) {
  const last = Math.max(1, Math.ceil(total / pageSize));
  if (total === 0 || (last === 1 && !showTotal)) return null;

  const first = Math.max(
    1,
    Math.min(page - Math.floor(PAGE_NUMBERS / 2), last - PAGE_NUMBERS + 1),
  );
  const numbers = Array.from(
    { length: Math.min(PAGE_NUMBERS, last) },
    (_, index) => first + index,
  );
  // A phone has room for the three numbers nearest to this page.
  const near = Math.max(1, Math.min(page - 1, last - 2));
  const step = (label: string, to: number, icon: ReactNode) => (
    <Button
      variant="outline"
      size="icon"
      className="size-8"
      aria-label={label}
      title={label}
      disabled={to < 1 || to > last || to === page}
      onClick={() => onPageChange(to)}
    >
      {icon}
    </Button>
  );

  return (
    <div
      className={cn(
        "flex flex-col gap-3 pt-4 sm:flex-row sm:items-center sm:justify-between",
        className,
      )}
    >
      <p
        className="text-sm text-muted-foreground tabular-nums"
        aria-live="polite"
      >
        {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of{" "}
        {total} {noun}
      </p>
      {last > 1 ? (
        <nav aria-label="Pages" className="flex items-center gap-1">
          {step("First page", 1, <IconChevronsLeft />)}
          {step("Previous page", page - 1, <IconChevronLeft />)}
          {numbers.map((number) => (
            <Button
              key={number}
              variant={number === page ? "default" : "ghost"}
              size="sm"
              // As wide as three digits, so the arrows do not move.
              className={cn(
                "min-w-9 px-1.5 tabular-nums",
                (number < near || number > near + 2) && "max-sm:hidden",
              )}
              aria-label={`Page ${number}`}
              aria-current={number === page ? "page" : undefined}
              onClick={() => onPageChange(number)}
            >
              {number}
            </Button>
          ))}
          {step("Next page", page + 1, <IconChevronRight />)}
          {step("Last page", last, <IconChevronsRight />)}
        </nav>
      ) : null}
    </div>
  );
}
