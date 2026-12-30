import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { loadAtCostProducts, loadProfitGaps } from '../orders/dashboard-stats';
import { ProductEntity } from '../../entities/product.entity';
import { SALE_STATUS_SQL } from '../../common/sale-status';
import { storedTime } from '../../common/stored-time';
import {
  exchangedAtNaiveSql,
  FROZEN_RETURN_UNIT_COST_SQL,
} from '../../common/sale-cost';
import {
  businessCalendarDay,
  businessTimeZone,
  parseRange,
  reportWindow,
  shiftDays,
  type ReportWindow,
} from './financials.range';
import {
  AVERAGE_LOOKBACK_DAYS,
  buildSeries,
  type DayActivity,
} from './financials.series';
import { dailySalesRate, RATE_DAYS } from './sales-rate';

export interface DeliveredGoods {
  total: number;
  goodsValue: number;
  discount: number;
  returnCredit: number;
  deliveriesCount: number;
}

export interface InventoryValue {
  /** On-hand cost plus negative-stock cost (a negative number). */
  netValue: number;
  onHandValue: number;
  /** Sum of quantity × cost for products below zero. Zero or negative. */
  negativeValue: number;
  onHandCount: number;
  negativeCount: number;
  /** Sum of quantities below zero. Zero or negative. */
  negativeUnits: number;
  /** Tracked products with quantity and no unit cost. They add nothing. */
  missingCostCount: number;
  /** Non-zero stock still sitting on archived products, excluded above. */
  archivedValue: number;
  archivedCount: number;
  /** Unlimited-stock products have no quantity to value. */
  unlimitedCount: number;
}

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
    /** Sold lines with no saved cost. They make profit look too high. */
    missingCostCount: number;
    lineCount: number;
  };
  purchases: DeliveredGoods;
  expenses: { total: number; byType: Record<string, number> };
  grossProfit: number;
  netProfit: number;
  grossMargin: number;
  netMargin: number;
}

export interface ProductSales {
  units: number;
  /** Line totals less the value of returned units. */
  sales: number;
  /** Null when no unit sold had a saved cost, so the profit is not known. */
  profit: number | null;
  margin: number | null;
  /** Units sold with no saved cost. */
  uncostedUnits: number;
}

export interface ProductReportRow {
  id: string;
  name: string;
  sku: string;
  category: string | null;
  supplier: string | null;
  /** False when archived or taken off sale, so it needs no restocking. */
  active: boolean;
  /** Null for unlimited products, which have no quantity. */
  stock: number | null;
  cost: number | null;
  price: number;
  /** Units on deliveries that have not been received yet. */
  incoming: number;
  current: ProductSales;
  previous: ProductSales;
  dailyRate: number;
  daysLeft: number | null;
  createdDay: string | null;
  lastSoldDay: string | null;
  lastReceivedDay: string | null;
}

type Row = Record<string, unknown>;

const SOLD_AT = 'COALESCE(o."completedAt", o."createdAt")';
/** Manual lines have no product behind them, so no cost and no stock. */
const PRODUCT_LINE = `COALESCE(i."productId", '') <> '' AND i."productId" NOT LIKE 'manual-%'`;
const RETURNED_QUANTITY = `CASE
    WHEN elem->>'quantity' ~ '^-?[0-9]+(\\.[0-9]+)?$'
    THEN (elem->>'quantity')::numeric
    ELSE 0
  END`;
const RETURNED_LINES = `
  FROM "orders" o
  CROSS JOIN LATERAL jsonb_array_elements(
    COALESCE(o."returnedItems", '[]'::jsonb)
  ) AS elem
  WHERE o."organizationId" = $3
    AND o."exchangedAt" IS NOT NULL
    AND o."status"::text <> 'VOID'
    AND COALESCE(elem->>'productId', '') <> ''
    AND elem->>'productId' NOT LIKE 'manual-%'`;
/** What the customer was charged for a returned unit on the original sale. */
const RETURNED_UNIT_PRICE = `COALESCE(
    (
      SELECT SUM(item."total") / NULLIF(SUM(item."quantity"), 0)
      FROM "order_items" item
      WHERE item."orderId" = o."id"
        AND item."productId" = elem->>'productId'
    ),
    0
  )`;

@Injectable()
export class FinancialsService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @InjectRepository(ProductEntity)
    private readonly productRepository: Repository<ProductEntity>,
  ) {}

  /**
   * Sales, profit, and spending for a period, the period before it, and the
   * daily figures behind both. Every number comes from one pass over each
   * table, so the totals, the chart, and the comparison always agree.
   */
  async getReport(organizationId: string, startDate: string, endDate: string) {
    const window = reportWindow(parseRange(startDate, endDate));
    const params = this.windowParams(organizationId, window);

    const [firstSale, sales, sold, returned, deliveries, expenses, inventory] =
      await Promise.all([
        this.firstSaleDay(organizationId),
        this.query(
          `
          SELECT ${this.dayAndPeriod(SOLD_AT)},
                 SUM(o."totalAmount") AS revenue,
                 SUM(o."discountAmount") AS discount,
                 COUNT(*) AS orders
          FROM "orders" o
          WHERE o."organizationId" = $3
            AND o."status"::text IN (${SALE_STATUS_SQL})
            AND ${SOLD_AT} BETWEEN $4 AND $6
          GROUP BY 1, 2
          `,
          params,
        ),
        // The cost saved on each sale line. A later change to the product cost
        // does not rewrite it. A stored zero is a real cost, not a missing one.
        this.query(
          `
          SELECT ${this.dayAndPeriod(SOLD_AT)},
                 SUM(i."quantity" * COALESCE(i."unitCost", 0)) AS cost,
                 SUM(i."quantity") AS units,
                 SUM(CASE WHEN i."unitCost" IS NULL THEN 1 ELSE 0 END) AS missing,
                 COUNT(*) AS lines
          FROM "order_items" i
          INNER JOIN "orders" o ON o."id" = i."orderId"
          WHERE o."organizationId" = $3
            AND o."status"::text IN (${SALE_STATUS_SQL})
            AND ${SOLD_AT} BETWEEN $4 AND $6
            AND ${PRODUCT_LINE}
          GROUP BY 1, 2
          `,
          params,
        ),
        // Returned units lower the cost on the day they came back.
        this.query(
          `
          SELECT ${this.dayAndPeriod(exchangedAtNaiveSql('$1'))},
                 SUM(${RETURNED_QUANTITY} * ${FROZEN_RETURN_UNIT_COST_SQL}) AS cost,
                 SUM(${RETURNED_QUANTITY}) AS units
          ${RETURNED_LINES}
            AND ${exchangedAtNaiveSql('$1')} BETWEEN $4 AND $6
          GROUP BY 1, 2
          `,
          params,
        ),
        // totalCost is what was paid after discounts and return credits.
        this.query(
          `
          SELECT ${this.dayAndPeriod('d."deliveryDate"')},
                 SUM(COALESCE(d."totalCost", 0)) AS total,
                 SUM(COALESCE(d."discountAmount", 0)) AS discount,
                 SUM(COALESCE(d."returnCreditAmount", 0)) AS "returnCredit",
                 COUNT(*) AS deliveries
          FROM "inventory_deliveries" d
          WHERE d."organizationId" = $3
            AND d."deletedAt" IS NULL
            AND d."status" = 'RECEIVED'
            AND d."deliveryDate" BETWEEN $4 AND $6
          GROUP BY 1, 2
          `,
          params,
        ),
        this.query(
          `
          SELECT ${this.dayAndPeriod('e."expenseDate"')},
                 e."type" AS type,
                 SUM(e."amount") AS amount
          FROM "expenses" e
          WHERE e."organizationId" = $3
            AND e."expenseDate" BETWEEN $4 AND $6
          GROUP BY 1, 2, 3
          `,
          params,
        ),
        this.inventoryValueQuery(organizationId),
      ]);

    const rows = { sales, sold, returned, deliveries, expenses };
    const today = businessCalendarDay().date;
    const start = businessCalendarDay(window.start).date;
    const previousStart = businessCalendarDay(window.previousStart).date;
    const comparable = firstSale != null && firstSale <= previousStart;

    return {
      period: {
        startDate: window.start.toISOString(),
        endDate: window.end.toISOString(),
        startDay: start,
        endDay: businessCalendarDay(window.end).date,
        days: window.days,
      },
      /** Null when the shop was not selling yet for all of that time. */
      previousPeriod: comparable
        ? {
            startDay: previousStart,
            endDay: businessCalendarDay(window.previousEnd).date,
          }
        : null,
      today,
      current: this.totals('current', rows),
      previous: comparable ? this.totals('previous', rows) : null,
      series: buildSeries({
        start,
        days: window.days,
        today,
        firstSaleDay: firstSale,
        activity: this.dailyActivity(rows),
      }),
      inventory: this.readInventoryValue(inventory),
    };
  }

  /** What each product sold and earned, and how long its stock will last. */
  async getProducts(
    organizationId: string,
    startDate: string,
    endDate: string,
  ) {
    const window = reportWindow(parseRange(startDate, endDate));
    const timeZone = businessTimeZone();
    const today = businessCalendarDay().date;
    const todayStart = new Date(parseRange(today, today, timeZone).startDate);
    const params = [
      ...this.windowParams(organizationId, window),
      storedTime(shiftDays(todayStart, -RATE_DAYS, timeZone).toISOString()),
      storedTime(todayStart.toISOString()),
    ];
    const during = (at: string, from: string, to: string) =>
      `FILTER (WHERE ${at} BETWEEN ${from} AND ${to})`;
    const recent = (at: string) => `FILTER (WHERE ${at} >= $9 AND ${at} < $10)`;
    const day = (at: string) =>
      `TO_CHAR((${at} AT TIME ZONE $1) AT TIME ZONE $2, 'YYYY-MM-DD')`;
    const returnedAt = exchangedAtNaiveSql('$1');
    const soldIn = (name: string, from: string, to: string) => `
      SUM(i."quantity") ${during(SOLD_AT, from, to)} AS "${name}Units",
      SUM(i."total") ${during(SOLD_AT, from, to)} AS "${name}Sales",
      SUM(i."quantity" * i."unitCost") ${during(SOLD_AT, from, to)} AS "${name}Cost",
      SUM(CASE WHEN i."unitCost" IS NULL THEN i."quantity" ELSE 0 END)
        ${during(SOLD_AT, from, to)} AS "${name}Uncosted"`;
    const returnedIn = (name: string, from: string, to: string) => `
      SUM(quantity) ${during('at', from, to)} AS "${name}Units",
      SUM(quantity * price) ${during('at', from, to)} AS "${name}Sales",
      SUM(quantity * cost) ${during('at', from, to)} AS "${name}Cost"`;

    const [first, rows] = await Promise.all([
      this.firstSaleDay(organizationId),
      this.query(
        `
        WITH sold AS (
          SELECT i."productId" AS id,
                 ${soldIn('current', '$5', '$6')},
                 ${soldIn('previous', '$7', '$8')},
                 SUM(i."quantity") ${recent(SOLD_AT)} AS "recentUnits",
                 MAX(${SOLD_AT}) AS "lastSold"
          FROM "order_items" i
          INNER JOIN "orders" o ON o."id" = i."orderId"
          WHERE o."organizationId" = $3
            AND o."status"::text IN (${SALE_STATUS_SQL})
            AND ${SOLD_AT} >= LEAST($4::timestamp, $9::timestamp)
            AND ${PRODUCT_LINE}
          GROUP BY 1
        ), returned AS (
          SELECT id,
                 ${returnedIn('current', '$5', '$6')},
                 ${returnedIn('previous', '$7', '$8')},
                 SUM(quantity) ${recent('at')} AS "recentUnits"
          FROM (
            SELECT elem->>'productId' AS id,
                   ${returnedAt} AS at,
                   ${RETURNED_QUANTITY} AS quantity,
                   ${RETURNED_UNIT_PRICE} AS price,
                   ${FROZEN_RETURN_UNIT_COST_SQL} AS cost
            ${RETURNED_LINES}
          ) line
          WHERE at >= LEAST($4::timestamp, $9::timestamp)
          GROUP BY 1
        ), delivered AS (
          SELECT line->>'productId' AS id,
                 MAX(d."deliveryDate") FILTER (WHERE d."status" = 'RECEIVED') AS "lastReceived",
                 SUM((line->>'quantity')::numeric) FILTER (WHERE d."status" = 'PENDING') AS incoming
          FROM "inventory_deliveries" d
          CROSS JOIN LATERAL jsonb_array_elements(
            COALESCE(d."items", '[]'::jsonb)
          ) AS line
          WHERE d."organizationId" = $3
            AND d."deletedAt" IS NULL
          GROUP BY 1
        )
        SELECT p."id" AS id, p."name" AS name, p."sku" AS sku,
               NULLIF(TRIM(p."category"), '') AS category,
               s."name" AS supplier,
               (p."deletedAt" IS NULL AND p."status"::text = 'ACTIVE') AS active,
               p."infiniteStock" AS unlimited,
               p."stockQuantity" AS stock,
               p."cost" AS cost, p."price" AS price,
               ${day('p."createdAt"')} AS "createdDay",
               ${day('sold."lastSold"')} AS "lastSoldDay",
               ${day('delivered."lastReceived"')} AS "lastReceivedDay",
               delivered.incoming AS incoming,
               ${['current', 'previous']
                 .flatMap((name) => [
                   `COALESCE(sold."${name}Units", 0) - COALESCE(returned."${name}Units", 0) AS "${name}Units"`,
                   `COALESCE(sold."${name}Sales", 0) - COALESCE(returned."${name}Sales", 0) AS "${name}Sales"`,
                   `COALESCE(sold."${name}Cost", 0) - COALESCE(returned."${name}Cost", 0) AS "${name}Cost"`,
                   `COALESCE(sold."${name}Uncosted", 0) AS "${name}Uncosted"`,
                   `COALESCE(sold."${name}Units", 0) AS "${name}Sold"`,
                 ])
                 .join(', ')},
               COALESCE(sold."recentUnits", 0) - COALESCE(returned."recentUnits", 0) AS "recentUnits"
        FROM "products" p
        LEFT JOIN sold ON sold.id = p."id"::text
        LEFT JOIN returned ON returned.id = p."id"::text
        LEFT JOIN delivered ON delivered.id = p."id"::text
        LEFT JOIN "suppliers" s ON s."id" = p."supplierId"
        WHERE p."organizationId" = $3
          AND (
            p."deletedAt" IS NULL
            OR sold."currentUnits" IS NOT NULL
            OR sold."previousUnits" IS NOT NULL
          )
        ORDER BY p."name"
        `,
        params,
      ),
    ]);

    const lastSold = await this.olderSaleDays(
      organizationId,
      rows.filter((row) => row.lastSoldDay == null).map((row) => row.id),
    );
    const previousStart = businessCalendarDay(window.previousStart).date;
    return {
      today,
      comparable: first != null && first <= previousStart,
      rateDays: RATE_DAYS,
      products: rows.map((row) =>
        this.readProduct(
          { ...row, lastSoldDay: row.lastSoldDay ?? lastSold.get(row.id) },
          today,
        ),
      ),
    };
  }

  /**
   * Last sale of products that did not sell in the days already read. Reading
   * every sale ever made for all products is what would make this page slow.
   */
  private async olderSaleDays(
    organizationId: string,
    productIds: unknown[],
  ): Promise<Map<unknown, unknown>> {
    if (productIds.length === 0) return new Map();
    const rows = await this.query(
      `
      SELECT i."productId" AS id,
             TO_CHAR((MAX(${SOLD_AT}) AT TIME ZONE $1) AT TIME ZONE $2, 'YYYY-MM-DD') AS day
      FROM "order_items" i
      INNER JOIN "orders" o ON o."id" = i."orderId"
      WHERE o."organizationId" = $3
        AND o."status"::text IN (${SALE_STATUS_SQL})
        AND i."productId" = ANY($4::text[])
      GROUP BY 1
      `,
      [
        this.storedTimeZone(),
        businessTimeZone(),
        organizationId,
        productIds.map(String),
      ],
    );
    return new Map(rows.map((row) => [row.id, row.day]));
  }

  /** When customers come in, and what each cashier and register handled. */
  async getActivity(
    organizationId: string,
    startDate: string,
    endDate: string,
  ) {
    const window = reportWindow(parseRange(startDate, endDate));
    const local = `(${SOLD_AT} AT TIME ZONE $4) AT TIME ZONE $5`;
    const params = [
      organizationId,
      storedTime(window.start.toISOString()),
      storedTime(window.end.toISOString()),
    ];
    const sale = `o."status"::text IN (${SALE_STATUS_SQL})`;
    const handledBy = (id: string, name: string, join: string) =>
      this.query(
        `
        SELECT ${id} AS id, ${name} AS name,
               COUNT(*) FILTER (WHERE ${sale}) AS orders,
               SUM(o."totalAmount") FILTER (WHERE ${sale}) AS revenue,
               SUM(o."discountAmount") FILTER (WHERE ${sale}) AS discount,
               SUM(basket.units) FILTER (WHERE ${sale}) AS units,
               COUNT(*) FILTER (WHERE o."status"::text = 'VOID') AS voids,
               SUM(o."totalAmount") FILTER (WHERE o."status"::text = 'VOID') AS "voidAmount"
        FROM "orders" o
        ${join}
        LEFT JOIN LATERAL (
          SELECT SUM(i."quantity") AS units
          FROM "order_items" i
          WHERE i."orderId" = o."id"
        ) basket ON true
        WHERE o."organizationId" = $1
          AND ${SOLD_AT} BETWEEN $2 AND $3
          AND (${sale} OR o."status"::text = 'VOID')
        GROUP BY 1, 2
        ORDER BY 4 DESC NULLS LAST
        `,
        params,
      );

    const [hours, cashiers, registers] = await Promise.all([
      this.query(
        `
        SELECT EXTRACT(ISODOW FROM ${local}) AS weekday,
               EXTRACT(HOUR FROM ${local}) AS hour,
               COUNT(*) AS orders,
               SUM(o."totalAmount") AS revenue
        FROM "orders" o
        WHERE o."organizationId" = $1
          AND ${sale}
          AND ${SOLD_AT} BETWEEN $2 AND $3
        GROUP BY 1, 2
        `,
        [...params, this.storedTimeZone(), businessTimeZone()],
      ),
      handledBy(
        'o."cashierId"::text',
        `COALESCE(u."name", NULLIF(o."cashierName", ''), 'Unknown')`,
        'LEFT JOIN "users" u ON u."id"::text = o."cashierId"::text',
      ),
      handledBy(
        'o."terminalId"::text',
        `COALESCE(t."name", 'Unknown')`,
        'LEFT JOIN "terminals" t ON t."id"::text = o."terminalId"::text',
      ),
    ]);

    // Monday first. A period of ten days has two of some weekdays.
    const weekdayCounts = Array.from({ length: 7 }, () => 0);
    for (let offset = 0; offset < window.days; offset += 1) {
      const { date } = businessCalendarDay(window.start, offset);
      weekdayCounts[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7] += 1;
    }

    const readHandler = (row: Row) => ({
      id: row.id == null ? null : String(row.id),
      name: String(row.name),
      orders: this.count(row.orders),
      revenue: this.money(row.revenue),
      discount: this.money(row.discount),
      units: this.count(row.units),
      voids: this.count(row.voids),
      voidAmount: this.money(row.voidAmount),
    });
    return {
      period: {
        startDate: window.start.toISOString(),
        endDate: window.end.toISOString(),
      },
      weekdayCounts,
      hours: hours.map((row) => ({
        weekday: this.count(row.weekday) - 1,
        hour: this.count(row.hour),
        orders: this.count(row.orders),
        revenue: this.money(row.revenue),
      })),
      cashiers: cashiers.map(readHandler),
      registers: registers.map(readHandler),
    };
  }

  /**
   * Sale lines and orders that collected less than their cost, and products
   * that were sold at their cost.
   */
  async getProblems(
    organizationId: string,
    startDate: string,
    endDate: string,
  ) {
    const user = { organizationId };
    const scope = {
      kind: 'range' as const,
      ...parseRange(startDate, endDate),
    };
    const [gaps, atCost] = await Promise.all([
      loadProfitGaps(this.dataSource, user, scope),
      loadAtCostProducts(this.dataSource, user, scope),
    ]);
    return { ...gaps, atCost };
  }

  /**
   * PostgreSQL expects a hundred returned items on every order, so it spends up
   * to a second compiling a report that takes a tenth of that to run. Turning
   * the compiler off here leaves every other query as it was.
   */
  private query(sql: string, params: unknown[]): Promise<Row[]> {
    return this.dataSource.transaction(async (manager) => {
      await manager.query('SET LOCAL jit = off');
      return manager.query<Row[]>(sql, params);
    });
  }

  /** $1 and $2 are time zones, $3 the shop, and $4 to $8 the dates. */
  private windowParams(organizationId: string, window: ReportWindow) {
    const history = shiftDays(
      window.previousStart,
      -AVERAGE_LOOKBACK_DAYS,
      businessTimeZone(),
    );
    return [
      this.storedTimeZone(),
      businessTimeZone(),
      organizationId,
      ...[
        history,
        window.start,
        window.end,
        window.previousStart,
        window.previousEnd,
      ].map((date) => storedTime(date.toISOString())),
    ];
  }

  /**
   * The shop calendar day, and which of the two periods a row belongs to.
   * Timestamps are stored without a zone, in the server's local clock, so they
   * are moved to the shop's time zone before the day is named.
   */
  private dayAndPeriod(at: string): string {
    return `
      TO_CHAR((${at} AT TIME ZONE $1) AT TIME ZONE $2, 'YYYY-MM-DD') AS day,
      CASE
        WHEN ${at} BETWEEN $5 AND $6 THEN 'current'
        WHEN ${at} BETWEEN $7 AND $8 THEN 'previous'
      END AS period`;
  }

  private storedTimeZone(): string {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  }

  private async firstSaleDay(organizationId: string): Promise<string | null> {
    const [row] = await this.query(
      `
      SELECT TO_CHAR((MIN(${SOLD_AT}) AT TIME ZONE $1) AT TIME ZONE $2, 'YYYY-MM-DD') AS day
      FROM "orders" o
      WHERE o."organizationId" = $3
        AND o."status"::text IN (${SALE_STATUS_SQL})
      `,
      [this.storedTimeZone(), businessTimeZone(), organizationId],
    );
    return (row?.day as string | null) ?? null;
  }

  private dailyActivity(rows: {
    sales: Row[];
    sold: Row[];
    returned: Row[];
    deliveries: Row[];
    expenses: Row[];
  }): Map<string, DayActivity> {
    const days = new Map<string, DayActivity>();
    const add = (list: Row[], change: (day: DayActivity, row: Row) => void) => {
      for (const row of list) {
        const key = String(row.day);
        const day = days.get(key) ?? {
          revenue: 0,
          orders: 0,
          cogs: 0,
          purchases: 0,
          expenses: 0,
        };
        change(day, row);
        days.set(key, day);
      }
    };
    add(rows.sales, (day, row) => {
      day.revenue += this.money(row.revenue);
      day.orders += this.count(row.orders);
    });
    add(rows.sold, (day, row) => (day.cogs += this.money(row.cost)));
    add(rows.returned, (day, row) => (day.cogs -= this.money(row.cost)));
    add(
      rows.deliveries,
      (day, row) => (day.purchases += this.money(row.total)),
    );
    add(rows.expenses, (day, row) => (day.expenses += this.money(row.amount)));
    return days;
  }

  private totals(
    period: 'current' | 'previous',
    rows: {
      sales: Row[];
      sold: Row[];
      returned: Row[];
      deliveries: Row[];
      expenses: Row[];
    },
  ): PeriodTotals {
    const sum = (list: Row[], column: string) =>
      this.money(
        list
          .filter((row) => row.period === period)
          .reduce((total, row) => total + (Number(row[column]) || 0), 0),
      );
    const revenue = sum(rows.sales, 'revenue');
    const orders = sum(rows.sales, 'orders');
    const soldCost = sum(rows.sold, 'cost');
    const returnedCost = sum(rows.returned, 'cost');
    const cogs = this.money(soldCost - returnedCost);
    const paid = sum(rows.deliveries, 'total');
    const supplierDiscount = sum(rows.deliveries, 'discount');
    const returnCredit = sum(rows.deliveries, 'returnCredit');

    const byType: Record<string, number> = {};
    for (const row of rows.expenses) {
      if (row.period !== period) continue;
      const type = String(row.type);
      byType[type] = this.money((byType[type] ?? 0) + this.money(row.amount));
    }
    const expenses = sum(rows.expenses, 'amount');
    const grossProfit = this.money(revenue - cogs);
    const netProfit = this.money(grossProfit - expenses);
    const share = (amount: number) =>
      revenue > 0 ? this.money((amount / revenue) * 100) : 0;

    return {
      revenue,
      orders,
      averageOrder: orders > 0 ? this.money(revenue / orders) : 0,
      discount: sum(rows.sales, 'discount'),
      cogs: {
        total: cogs,
        soldCost,
        returnedCost,
        unitsSold: sum(rows.sold, 'units'),
        unitsReturned: sum(rows.returned, 'units'),
        missingCostCount: sum(rows.sold, 'missing'),
        lineCount: sum(rows.sold, 'lines'),
      },
      purchases: {
        total: paid,
        goodsValue: this.money(paid + supplierDiscount + returnCredit),
        discount: supplierDiscount,
        returnCredit,
        deliveriesCount: sum(rows.deliveries, 'deliveries'),
      },
      expenses: { total: expenses, byType },
      grossProfit,
      netProfit,
      grossMargin: share(grossProfit),
      netMargin: share(netProfit),
    };
  }

  private readProduct(row: Row, today: string): ProductReportRow {
    const text = (value: unknown) => (value == null ? null : String(value));
    const sales = (name: string): ProductSales => {
      const amount = this.money(row[`${name}Sales`]);
      const uncostedUnits = this.count(row[`${name}Uncosted`]);
      const sold = this.count(row[`${name}Sold`]);
      const known = sold === 0 || uncostedUnits < sold;
      const profit = known
        ? this.money(amount - this.money(row[`${name}Cost`]))
        : null;
      return {
        units: this.count(row[`${name}Units`]),
        sales: amount,
        profit,
        margin:
          profit != null && amount > 0
            ? this.money((profit / amount) * 100)
            : null,
        uncostedUnits,
      };
    };

    const stock = row.unlimited ? null : this.count(row.stock);
    const createdDay = text(row.createdDay);
    const lastSoldDay = text(row.lastSoldDay);
    const dailyRate = dailySalesRate({
      units: this.count(row.recentUnits),
      today,
      createdDay,
      lastSoldDay,
      soldOut: stock != null && stock <= 0,
    });
    return {
      id: String(row.id),
      name: String(row.name),
      sku: String(row.sku ?? ''),
      category: text(row.category),
      supplier: text(row.supplier),
      active: row.active === true,
      stock,
      cost: row.cost == null ? null : this.money(row.cost),
      price: this.money(row.price),
      incoming: this.count(row.incoming),
      current: sales('current'),
      previous: sales('previous'),
      dailyRate,
      daysLeft:
        stock != null && dailyRate > 0
          ? Math.round((Math.max(0, stock) / dailyRate) * 10) / 10
          : null,
      createdDay,
      lastSoldDay,
      lastReceivedDay: text(row.lastReceivedDay),
    };
  }

  /**
   * Current cost × quantity, including quantities below zero. A negative
   * quantity lowers the total by the current unit cost of those units.
   * Unlimited products have no quantity. Archived products are reported
   * separately so active stock is not mixed with hidden rows.
   */
  private inventoryValueQuery(organizationId: string) {
    const tracked =
      'product.deletedAt IS NULL AND product.infiniteStock = false';
    const archived =
      'product.deletedAt IS NOT NULL AND product.infiniteStock = false AND product.stockQuantity <> 0';

    return this.productRepository
      .createQueryBuilder('product')
      .select(
        `COALESCE(SUM(CASE WHEN ${tracked} AND product.stockQuantity > 0 THEN product.stockQuantity * COALESCE(product.cost, 0) ELSE 0 END), 0)`,
        'onHandValue',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN ${tracked} AND product.stockQuantity < 0 THEN product.stockQuantity * COALESCE(product.cost, 0) ELSE 0 END), 0)`,
        'negativeValue',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN ${tracked} AND product.stockQuantity > 0 THEN 1 ELSE 0 END), 0)`,
        'onHandCount',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN ${tracked} AND product.stockQuantity < 0 THEN 1 ELSE 0 END), 0)`,
        'negativeCount',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN ${tracked} AND product.stockQuantity < 0 THEN product.stockQuantity ELSE 0 END), 0)`,
        'negativeUnits',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN ${tracked} AND product.stockQuantity <> 0 AND (product.cost IS NULL OR product.cost = 0) THEN 1 ELSE 0 END), 0)`,
        'missingCostCount',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN ${archived} THEN product.stockQuantity * COALESCE(product.cost, 0) ELSE 0 END), 0)`,
        'archivedValue',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN ${archived} THEN 1 ELSE 0 END), 0)`,
        'archivedCount',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN product.deletedAt IS NULL AND product.infiniteStock = true THEN 1 ELSE 0 END), 0)`,
        'unlimitedCount',
      )
      .where('product.organizationId = :organizationId', { organizationId })
      .getRawOne();
  }

  private readInventoryValue(
    row: Record<string, unknown> | undefined,
  ): InventoryValue {
    const onHandValue = this.money(row?.onHandValue);
    const negativeValue = this.money(row?.negativeValue);
    return {
      netValue: this.money(onHandValue + negativeValue),
      onHandValue,
      negativeValue,
      onHandCount: this.count(row?.onHandCount),
      negativeCount: this.count(row?.negativeCount),
      negativeUnits: this.count(row?.negativeUnits),
      missingCostCount: this.count(row?.missingCostCount),
      archivedValue: this.money(row?.archivedValue),
      archivedCount: this.count(row?.archivedCount),
      unlimitedCount: this.count(row?.unlimitedCount),
    };
  }

  private money(value: unknown): number {
    const amount =
      typeof value === 'number' ? value : parseFloat(String(value ?? '0'));
    if (!Number.isFinite(amount)) return 0;
    return Math.round(amount * 100) / 100;
  }

  private count(value: unknown): number {
    const amount = typeof value === 'number' ? value : Number(value ?? 0);
    if (!Number.isFinite(amount)) return 0;
    return Math.trunc(amount);
  }
}
