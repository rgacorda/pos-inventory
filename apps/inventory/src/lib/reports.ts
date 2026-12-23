import { format, parseISO } from "date-fns";

export interface PeriodTotals {
  revenue: number;
  orders: number;
  averageOrder: number;
  discount: number;
  cogs: {
    total: number;
    soldCost: number;
    returnedCost: number;
    unitsSold: number;
    unitsReturned: number;
    missingCostCount: number;
    lineCount: number;
  };
  purchases: {
    total: number;
    goodsValue: number;
    discount: number;
    returnCredit: number;
    deliveriesCount: number;
  };
  expenses: { total: number; byType: Record<string, number> };
  grossProfit: number;
  netProfit: number;
  grossMargin: number;
  netMargin: number;
}

export type TrendMetric = "revenue" | "grossProfit" | "orders";

export interface SeriesPoint {
  from: string;
  to: string;
  revenue: number;
  orders: number;
  cogs: number;
  purchases: number;
  expenses: number;
  grossProfit: number;
  partial: boolean;
  average: Record<TrendMetric, number> | null;
  previousAverage: Record<TrendMetric, number> | null;
}

export interface BusinessReport {
  period: {
    startDate: string;
    endDate: string;
    startDay: string;
    endDay: string;
    days: number;
  };
  previousPeriod: { startDay: string; endDay: string } | null;
  today: string;
  current: PeriodTotals;
  previous: PeriodTotals | null;
  series: { bucket: "day" | "week"; averageDays: number; points: SeriesPoint[] };
  inventory: {
    netValue: number;
    onHandCount: number;
    missingCostCount: number;
    archivedValue: number;
    archivedCount: number;
    unlimitedCount: number;
  };
}

export interface ProductSales {
  units: number;
  sales: number;
  profit: number | null;
  margin: number | null;
  uncostedUnits: number;
}

export interface ReportProduct {
  id: string;
  name: string;
  sku: string;
  category: string | null;
  supplier: string | null;
  active: boolean;
  stock: number | null;
  cost: number | null;
  price: number;
  incoming: number;
  current: ProductSales;
  previous: ProductSales;
  dailyRate: number;
  daysLeft: number | null;
  createdDay: string | null;
  lastSoldDay: string | null;
  lastReceivedDay: string | null;
}

export interface ProductReport {
  today: string;
  comparable: boolean;
  rateDays: number;
  products: ReportProduct[];
}

export interface Handler {
  id: string | null;
  name: string;
  orders: number;
  revenue: number;
  discount: number;
  units: number;
  voids: number;
  voidAmount: number;
}

export interface ActivityReport {
  period: { startDate: string; endDate: string };
  /** How many of each weekday the period has, Monday first. */
  weekdayCounts: number[];
  hours: Array<{
    weekday: number;
    hour: number;
    orders: number;
    revenue: number;
  }>;
  cashiers: Handler[];
  registers: Handler[];
}

export type ReportTab =
  | "overview"
  | "products"
  | "stock"
  | "financials"
  | "activity";

const PESO = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
});
const WHOLE_PESO = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
  maximumFractionDigits: 0,
});
const NUMBER = new Intl.NumberFormat("en-PH", { maximumFractionDigits: 1 });

/** With centavos, for statements that have to add up. */
export function peso(amount: number): string {
  return PESO.format(amount);
}

/** Without centavos, for figures that are read at a glance. */
export function wholePeso(amount: number): string {
  return WHOLE_PESO.format(Math.round(amount) || 0);
}

export function axisPeso(amount: number): string {
  const abs = Math.abs(amount);
  const sign = amount < 0 ? "-" : "";
  if (abs >= 1_000_000) return `${sign}₱${NUMBER.format(abs / 1_000_000)}M`;
  if (abs >= 1_000) return `${sign}₱${NUMBER.format(abs / 1_000)}K`;
  return `${sign}₱${NUMBER.format(abs)}`;
}

export function count(amount: number): string {
  return NUMBER.format(amount);
}

export function plural(
  amount: number,
  one: string,
  many = `${one}s`,
): string {
  return `${count(amount)} ${amount === 1 ? one : many}`;
}

export function percent(value: number): string {
  return `${value.toFixed(1)}%`;
}

export function shortDay(day: string): string {
  return format(parseISO(day), "MMM d");
}

export function dayRange(from: string, to: string): string {
  if (from === to) return format(parseISO(from), "MMM d, yyyy");
  const sameMonth = from.slice(0, 7) === to.slice(0, 7);
  return `${shortDay(from)} – ${format(parseISO(to), sameMonth ? "d" : "MMM d")}`;
}

/** Percent change, or null when it would be meaningless. */
export function percentChange(current: number, previous: number): number | null {
  if (!(previous > 0)) return null;
  return ((current - previous) / previous) * 100;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

export interface ReorderLine extends ReportProduct {
  daysLeft: number;
  order: number;
  orderCost: number;
}

/**
 * Selling products whose stock ends before `coverDays`, soonest first, with
 * the units that would make it last. Units already on the way are taken off.
 */
export function reorderLines(
  products: ReportProduct[],
  coverDays: number,
): ReorderLine[] {
  return products
    .flatMap((product) => {
      const { active, stock, daysLeft, dailyRate, incoming, cost } = product;
      if (!active || stock == null || daysLeft == null) return [];
      if (daysLeft >= coverDays) return [];
      const order = Math.max(
        0,
        Math.ceil(dailyRate * coverDays - Math.max(0, stock) - incoming),
      );
      return [{ ...product, daysLeft, order, orderCost: order * (cost ?? 0) }];
    })
    .sort(
      (a, b) =>
        a.daysLeft - b.daysLeft ||
        b.dailyRate * b.price - a.dailyRate * a.price,
    );
}

/** Stock is called unsold after this many days. */
export const UNSOLD_DAYS = 30;

export interface UnsoldLine extends ReportProduct {
  value: number;
}

/**
 * Stock that has not sold for a month, most money first. A product that was
 * delivered or added in that time has not had its chance yet.
 */
export function unsoldLines(
  products: ReportProduct[],
  today: string,
): UnsoldLine[] {
  return products
    .filter(
      (product) =>
        product.active &&
        (product.stock ?? 0) > 0 &&
        [product.lastSoldDay, product.lastReceivedDay, product.createdDay].every(
          (day) => !day || daysBetween(day, today) >= UNSOLD_DAYS,
        ),
    )
    .map((product) => ({
      ...product,
      value: (product.stock ?? 0) * (product.cost ?? 0),
    }))
    .sort((a, b) => b.value - a.value);
}

export const EXPENSE_LABELS: Record<string, string> = {
  ELECTRICITY: "Electricity",
  INTERNET: "Internet",
  WATER: "Water",
  WAGES: "Wages",
  RENT: "Rent",
  OTHER: "Other",
};

type Cell = string | number | null;

/** Quotes a value, and stops a spreadsheet from running a name as a formula. */
function csvCell(value: Cell): string {
  if (value == null) return "";
  if (typeof value === "number") return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

/** Amounts are plain numbers, so a spreadsheet can add them up. */
export function reportCsv(report: BusinessReport, stock: ProductReport): string {
  const { current, previous, series } = report;
  const profitRow = (
    label: string,
    pick: (totals: PeriodTotals) => number,
  ): Cell[] => [label, pick(current), previous ? pick(previous) : null];
  const types = new Set([
    ...Object.keys(current.expenses.byType),
    ...Object.keys(previous?.expenses.byType ?? {}),
  ]);
  const rows: Cell[][] = [
    ["Period", report.period.startDay, report.period.endDay],
    [
      "Previous period",
      report.previousPeriod?.startDay ?? "No sales yet",
      report.previousPeriod?.endDay ?? null,
    ],
    [],
    ["Profit and loss", "This period", "Previous period"],
    profitRow("Orders", (totals) => totals.orders),
    profitRow("Revenue", (totals) => totals.revenue),
    profitRow("Cost of goods sold", (totals) => totals.cogs.total),
    profitRow("Gross profit", (totals) => totals.grossProfit),
    ...[...types].map((type) =>
      profitRow(
        `Expense: ${EXPENSE_LABELS[type] ?? type}`,
        (totals) => totals.expenses.byType[type] ?? 0,
      ),
    ),
    profitRow("Net profit", (totals) => totals.netProfit),
    profitRow("Deliveries received", (totals) => totals.purchases.total),
    [],
    [
      series.bucket === "week" ? "Week from" : "Day",
      "To",
      "Revenue",
      "Gross profit",
      "Orders",
      "Deliveries received",
      "Expenses",
      `${series.averageDays}-day average revenue`,
      `${series.averageDays}-day average gross profit`,
    ],
    ...series.points.map((point): Cell[] => [
      point.from,
      point.to,
      point.revenue,
      point.grossProfit,
      point.orders,
      point.purchases,
      point.expenses,
      point.average?.revenue ?? null,
      point.average?.grossProfit ?? null,
    ]),
    [],
    [
      "Product",
      "SKU",
      "Category",
      "Supplier",
      "Units sold",
      "Sales",
      "Gross profit",
      "Margin %",
      "Previous sales",
      "In stock",
      "Sells per day",
      "Days left",
      "Last sold",
    ],
    ...stock.products.map((product): Cell[] => [
      product.name,
      product.sku,
      product.category,
      product.supplier,
      product.current.units,
      product.current.sales,
      product.current.profit,
      product.current.margin,
      stock.comparable ? product.previous.sales : null,
      product.stock,
      product.dailyRate,
      product.daysLeft,
      product.lastSoldDay,
    ]),
  ];
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}
