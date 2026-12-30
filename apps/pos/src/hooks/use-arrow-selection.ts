import { useId, useState } from "react";

/**
 * Which row of a result list Enter will pick. It is `first` until an arrow key
 * or the pointer moves it. The row is remembered by its id, so a product sync
 * that reorders the list does not put another product under the highlight.
 */
export function useArrowSelection<Row extends { id: string }>(
  rows: Row[],
  first = 0,
) {
  const listId = useId();
  const [chosenId, setChosenId] = useState<string | null>(null);

  const chosen = chosenId
    ? rows.findIndex((row) => row.id === chosenId)
    : -1;
  const index = chosen >= 0 ? chosen : Math.min(first, rows.length - 1);
  const rowId = (row: Row) => `${listId}-${row.id}`;

  return {
    listId,
    rowId,
    active: rows[index] as Row | undefined,
    /** True once the cashier has moved to a row, not only been shown the first. */
    moved: chosen >= 0,
    choose: (row: Row) => setChosenId(row.id),
    /** Call when the search changes, so the best match is highlighted again. */
    reset: () => setChosenId(null),
    move: (step: 1 | -1) => {
      const next = rows[Math.max(0, Math.min(index + step, rows.length - 1))];
      if (!next) return;
      setChosenId(next.id);
      document
        .getElementById(rowId(next))
        ?.scrollIntoView({ block: "nearest" });
    },
  };
}
