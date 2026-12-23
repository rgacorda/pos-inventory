import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import {
  Between,
  DataSource,
  EntityManager,
  FindOptionsWhere,
  In,
  IsNull,
  Not,
  QueryFailedError,
  Raw,
  Repository,
} from 'typeorm';
import { OrderEntity } from '../../entities/order.entity';
import { UserEntity } from '../../entities/user.entity';
import { OrderItemEntity } from '../../entities/order-item.entity';
import { ProductEntity } from '../../entities/product.entity';
import { PaymentEntity } from '../../entities/payment.entity';
import { CustomerEntity } from '../../entities/customer.entity';
import {
  CustomerPointTransactionEntity,
  PointTransactionType,
} from '../../entities/customer-point-transaction.entity';
import { TerminalEntity } from '../../entities/terminal.entity';
import { CreateOrderDto, CreateOrderItemDto, UpdateOrderDto, ExchangeOrderDto } from './dto';
import { UserRole, OrderStatus, PaymentStatus } from '@pos/shared-types';
import { requireOrganizationId } from '../../common/organization-scope';
import {
  capReturnedLines,
  quantitiesStillSold,
} from '../../common/stock-quantity';
import {
  lockProducts,
  retakeSaleStock,
  returnSaleStock,
} from '../../common/sale-stock';
import {
  loadProductUnitCosts,
  recordedUnitCost,
  stampReturnUnitCosts,
  exchangedAtNaiveSql,
  unitCostByProduct,
  FROZEN_RETURN_UNIT_COST_SQL,
} from '../../common/sale-cost';
import {
  isSaleStatus,
  SALE_STATUSES,
  SALE_STATUS_SQL,
} from '../../common/sale-status';
import { settleSaleLine } from '../../common/sale-line';
import { storedTime } from '../../common/stored-time';
import { loadDashboardStats, loadProfitGaps } from './dashboard-stats';

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    @InjectRepository(OrderEntity)
    private ordersRepository: Repository<OrderEntity>,
    @InjectRepository(OrderItemEntity)
    private orderItemsRepository: Repository<OrderItemEntity>,
    @InjectRepository(ProductEntity)
    private productsRepository: Repository<ProductEntity>,
    private dataSource: DataSource,
  ) {}

  /**
   * Order timestamps are `timestamp without time zone`, written in the Node
   * process timezone (TypeORM default `timezone: 'local'`). Local machines
   * typically persist Asia/Manila wall-clock hours; a UTC production server
   * persists UTC hours. Reports must convert from that source zone to the
   * business timezone before grouping by hour or calendar date.
   */
  private getReportTimezones(): { storedAsTz: string; displayTz: string } {
    return {
      storedAsTz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      displayTz: process.env.APP_TIMEZONE || 'Asia/Manila',
    };
  }

  async create(createOrderDto: CreateOrderDto, requestingUser: any) {
    const { orderNumber, posLocalId, items } = createOrderDto;
    createOrderDto.organizationId = requireOrganizationId(requestingUser);

    // Check if order number already exists
    const existingByOrderNumber = await this.ordersRepository.findOne({
      where: {
        orderNumber,
        organizationId: createOrderDto.organizationId,
      },
    });

    if (existingByOrderNumber) {
      throw new ConflictException('Order number already exists');
    }

    // Check if posLocalId already exists (for offline sync)
    const existingByPosLocalId = await this.ordersRepository.findOne({
      where: { posLocalId },
    });

    if (existingByPosLocalId) {
      throw new ConflictException('POS local ID already exists');
    }

    // Validate items
    if (!items || items.length === 0) {
      throw new BadRequestException('Order must have at least one item');
    }

    // Keep the cashier name on the order so it remains after the account is deleted.
    let cashierName: string | undefined;
    if (createOrderDto.cashierId) {
      const cashier = await this.dataSource.getRepository(UserEntity).findOne({
        where: { id: createOrderDto.cashierId },
        select: { id: true, name: true },
      });
      cashierName = cashier?.name;
    }

    // Create order
    const order = this.ordersRepository.create({
      ...createOrderDto,
      cashierName,
      items: undefined, // Remove items from spread, we'll add them separately
    });

    const savedOrder = await this.ordersRepository.save(order);

    const unitCosts = await loadProductUnitCosts(
      this.productsRepository.manager,
      savedOrder.organizationId,
      items.map((item) => item.productId),
    );

    // Create order items
    const orderItems = items.map((item) => {
      const line = item as CreateOrderItemDto & {
        unitPrice?: number;
        unitCost?: unknown;
        discountAmount?: number;
        discount?: number;
        price?: number;
      };
      const settled = settleSaleLine(line);
      return this.orderItemsRepository.create({
        orderId: savedOrder.id,
        productId: line.productId,
        sku: line.sku,
        name: line.name,
        quantity: settled.quantity,
        // Orders created here never take stock, so a void must not add any.
        stockDeducted: 0,
        unitPrice: settled.unitPrice,
        unitCost: recordedUnitCost(line.productId, line.unitCost, unitCosts),
        taxRate: settled.taxRate,
        discountAmount: settled.discountAmount,
        subtotal: settled.subtotal,
        total: settled.total,
      });
    });

    await this.orderItemsRepository.save(orderItems);

    // Return order with items
    return this.findOne(savedOrder.id, requestingUser);
  }

  async findAll(
    requestingUser: any,
    filters?: {
      status?: OrderStatus;
      terminalId?: string;
      startDate?: string;
      endDate?: string;
      search?: string;
      page?: number;
      limit?: number;
      sort?: 'asc' | 'desc';
    },
  ) {
    // Inventory list sends page/limit so 10k+ orders are not joined and
    // serialized in one response (that path exceeds the 30s client timeout).
    if (
      filters?.page != null ||
      filters?.limit != null ||
      Boolean(filters?.search?.trim())
    ) {
      return this.findPage(requestingUser, filters);
    }

    const query = this.ordersRepository
      .createQueryBuilder('order')
      .leftJoinAndSelect('order.items', 'items')
      .leftJoinAndSelect('order.terminal', 'terminal')
      .leftJoinAndSelect('order.cashier', 'cashier')
      .leftJoinAndSelect('order.payments', 'payments')
      .orderBy('COALESCE(order.completedAt, order.createdAt)', 'DESC');

    query.where('order.organizationId = :orgId', {
      orgId: requireOrganizationId(requestingUser),
    });

    // Apply additional filters
    if (filters?.status) {
      query.andWhere('order.status = :status', { status: filters.status });
    }

    if (filters?.terminalId) {
      query.andWhere('order.terminalId = :terminalId', {
        terminalId: filters.terminalId,
      });
    }

    if (filters?.startDate && filters?.endDate) {
      query.andWhere(
        'COALESCE(order.completedAt, order.createdAt) BETWEEN :startDate AND :endDate',
        {
          startDate: storedTime(filters.startDate),
          endDate: storedTime(filters.endDate),
        },
      );
    }

    // Cashiers can only see their own orders
    if (requestingUser.role === UserRole.CASHIER) {
      query.andWhere('order.cashierId = :cashierId', {
        cashierId: requestingUser.id,
      });
    }

    return query.getMany();
  }

  /**
   * One page of orders for the inventory list. Joins only terminal and cashier
   * names, then counts items and payment methods for those rows. Loading every
   * order with items and payments multiplies into tens of thousands of rows.
   */
  private async findPage(
    requestingUser: any,
    filters?: {
      status?: OrderStatus;
      terminalId?: string;
      startDate?: string;
      endDate?: string;
      search?: string;
      page?: number;
      limit?: number;
      sort?: 'asc' | 'desc';
    },
  ) {
    const page =
      Number.isFinite(filters?.page) && (filters?.page as number) > 0
        ? Math.floor(filters!.page as number)
        : 1;
    const limit =
      Number.isFinite(filters?.limit) && (filters?.limit as number) > 0
        ? Math.min(100, Math.floor(filters!.limit as number))
        : 20;
    const sortDir = filters?.sort === 'asc' ? 'ASC' : 'DESC';

    const filtered = this.ordersRepository.createQueryBuilder('order');
    this.applyOrderListFilters(filtered, requestingUser, filters);

    const total = await filtered.clone().getCount();

    const idRows = await filtered
      .clone()
      .select('order.id', 'id')
      .orderBy('COALESCE(order.completedAt, order.createdAt)', sortDir)
      .addOrderBy('order.id', 'DESC')
      .offset((page - 1) * limit)
      .limit(limit)
      .getRawMany();

    const ids = idRows
      .map(
        (row) =>
          this.rawField(row, 'id') ?? this.rawField(row, 'order_id'),
      )
      .filter((id): id is string => typeof id === 'string' && id.length > 0);

    if (ids.length === 0) {
      return { data: [], total, page, limit };
    }

    const orders = await this.ordersRepository.find({
      where: { id: In(ids) },
      select: {
        id: true,
        orderNumber: true,
        customerName: true,
        cashierName: true,
        status: true,
        totalAmount: true,
        completedAt: true,
        createdAt: true,
        terminalId: true,
        cashierId: true,
      },
    });

    const terminalIds = [
      ...new Set(orders.map((order) => order.terminalId).filter(Boolean)),
    ] as string[];
    const cashierIds = [
      ...new Set(orders.map((order) => order.cashierId).filter(Boolean)),
    ] as string[];

    const [terminals, cashiers] = await Promise.all([
      terminalIds.length
        ? this.dataSource.getRepository(TerminalEntity).find({
            where: { id: In(terminalIds) },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
      cashierIds.length
        ? this.dataSource.getRepository(UserEntity).find({
            where: { id: In(cashierIds) },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
    ]);

    const byId = new Map(orders.map((order) => [order.id, order]));
    const terminalNameById = new Map(terminals.map((terminal) => [terminal.id, terminal.name]));
    const cashierNameById = new Map(cashiers.map((cashier) => [cashier.id, cashier.name]));

    const [itemCounts, paymentsByOrder] = await Promise.all([
      this.orderItemsRepository
        .createQueryBuilder('item')
        .select('item.orderId', 'orderId')
        .addSelect('COUNT(item.id)', 'count')
        .where('item.orderId IN (:...ids)', { ids })
        .groupBy('item.orderId')
        .getRawMany(),
      this.dataSource
        .getRepository(PaymentEntity)
        .createQueryBuilder('payment')
        .select('payment.orderId', 'orderId')
        .addSelect('payment.method', 'method')
        .where('payment.orderId IN (:...ids)', { ids })
        .getRawMany(),
    ]);

    const countById = new Map<string, number>();
    for (const row of itemCounts) {
      const orderId =
        this.rawField(row, 'orderId') ?? this.rawField(row, 'item_orderId');
      if (typeof orderId !== 'string') continue;
      countById.set(orderId, parseInt(String(this.rawField(row, 'count') ?? '0'), 10));
    }

    const methodsById = new Map<string, string[]>();
    for (const row of paymentsByOrder) {
      const orderId =
        this.rawField(row, 'orderId') ?? this.rawField(row, 'payment_orderId');
      const method = this.rawField(row, 'method');
      if (typeof orderId !== 'string' || typeof method !== 'string') continue;
      const methods = methodsById.get(orderId) ?? [];
      if (!methods.includes(method)) methods.push(method);
      methodsById.set(orderId, methods);
    }

    const data = ids
      .map((id) => {
        const order = byId.get(id);
        if (!order) return null;
        const terminalName = order.terminalId
          ? terminalNameById.get(order.terminalId)
          : undefined;
        const cashierName = order.cashierId
          ? cashierNameById.get(order.cashierId)
          : undefined;
        return {
          id: order.id,
          orderNumber: order.orderNumber,
          customerName: order.customerName,
          cashierName: order.cashierName,
          status: order.status,
          totalAmount: order.totalAmount,
          completedAt: order.completedAt,
          createdAt: order.createdAt,
          terminal: terminalName ? { name: terminalName } : null,
          cashier: cashierName ? { name: cashierName } : null,
          itemCount: countById.get(id) ?? 0,
          payments: (methodsById.get(id) ?? []).map((method) => ({ method })),
        };
      })
      .filter((order) => order !== null);

    return { data, total, page, limit };
  }

  private applyOrderListFilters(
    query: ReturnType<Repository<OrderEntity>['createQueryBuilder']>,
    requestingUser: any,
    filters?: {
      status?: OrderStatus;
      terminalId?: string;
      startDate?: string;
      endDate?: string;
      search?: string;
    },
  ) {
    query.where('order.organizationId = :orgId', {
      orgId: requireOrganizationId(requestingUser),
    });

    const statusValues = new Set<string>(Object.values(OrderStatus));
    if (filters?.status && statusValues.has(filters.status)) {
      query.andWhere('order.status = :status', { status: filters.status });
    } else if (filters?.status) {
      query.andWhere('1 = 0');
    }

    if (filters?.terminalId) {
      query.andWhere('order.terminalId = :terminalId', {
        terminalId: filters.terminalId,
      });
    }

    if (filters?.startDate && filters?.endDate) {
      query.andWhere(
        'COALESCE(order.completedAt, order.createdAt) BETWEEN :startDate AND :endDate',
        {
          startDate: storedTime(filters.startDate),
          endDate: storedTime(filters.endDate),
        },
      );
    }

    if (requestingUser.role === UserRole.CASHIER) {
      query.andWhere('order.cashierId = :cashierId', {
        cashierId: requestingUser.id,
      });
    }

    const search = filters?.search?.trim().slice(0, 100);
    if (search) {
      const pattern = `%${search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
      query.andWhere(
        `(order.orderNumber ILIKE :search ESCAPE '\\' OR order.customerName ILIKE :search ESCAPE '\\' OR COALESCE(order.cashierName, '') ILIKE :search ESCAPE '\\' OR CAST(order.id AS text) ILIKE :search ESCAPE '\\' OR EXISTS (SELECT 1 FROM terminals terminal_match WHERE terminal_match.id = order.terminalId AND terminal_match.name ILIKE :search ESCAPE '\\') OR EXISTS (SELECT 1 FROM users user_match WHERE user_match.id = order.cashierId AND user_match.name ILIKE :search ESCAPE '\\'))`,
        { search: pattern },
      );
    }
  }

  private rawField(row: Record<string, unknown>, key: string) {
    if (row[key] != null) return row[key];
    const lower = key.toLowerCase();
    const match = Object.keys(row).find((candidate) => candidate.toLowerCase() === lower);
    return match ? row[match] : undefined;
  }

  async getDashboardStats(requestingUser: any) {
    return loadDashboardStats(
      {
        orders: this.ordersRepository,
        items: this.orderItemsRepository,
        products: this.productsRepository,
        dataSource: this.dataSource,
        timezones: () => this.getReportTimezones(),
      },
      requestingUser,
    );
  }

  async getReportAnalytics(
    requestingUser: any,
    startDate: string,
    endDate: string,
  ) {
    const isCashier = requestingUser.role === UserRole.CASHIER;
    const orgId = requireOrganizationId(requestingUser);
    const { storedAsTz, displayTz } = this.getReportTimezones();
    const orderLocalTs = `(COALESCE(order.completedAt, order.createdAt) AT TIME ZONE :storedAsTz) AT TIME ZONE :displayTz`;

    const applyFilters = (qb: any) => {
      qb.andWhere('order.status IN (:...saleStatuses)', {
        saleStatuses: SALE_STATUSES,
      }).andWhere(
        'COALESCE(order.completedAt, order.createdAt) BETWEEN :startDate AND :endDate',
        {
          startDate: storedTime(startDate),
          endDate: storedTime(endDate),
        },
      );
      qb.andWhere('order.organizationId = :orgId', { orgId });
      if (isCashier) {
        qb.andWhere('order.cashierId = :cashierId', {
          cashierId: requestingUser.id,
        });
      }
      return qb;
    };

    const [
      summaryResult,
      dailyRows,
      topProductsRows,
      cashierRows,
      terminalRows,
      hourlyRows,
      recentOrderRows,
    ] = await Promise.all([
      // 1. Summary aggregates
      applyFilters(
        this.ordersRepository
          .createQueryBuilder('order')
          .select('SUM(order.totalAmount)', 'totalRevenue')
          .addSelect('COUNT(order.id)', 'totalOrders')
          .where('1=1'),
      ).getRawOne(),

      // 2. Daily sales trend — GROUP BY date in the business timezone
      applyFilters(
        this.ordersRepository
          .createQueryBuilder('order')
          .select(`TO_CHAR(${orderLocalTs}, 'YYYY-MM-DD')`, 'date')
          .addSelect('SUM(order.totalAmount)', 'revenue')
          .addSelect('COUNT(order.id)', 'orders')
          .where('1=1')
          .groupBy(`TO_CHAR(${orderLocalTs}, 'YYYY-MM-DD')`)
          .orderBy(`TO_CHAR(${orderLocalTs}, 'YYYY-MM-DD')`, 'ASC'),
      )
        .setParameter('storedAsTz', storedAsTz)
        .setParameter('displayTz', displayTz)
        .getRawMany(),

      // 3. Top products — GROUP BY (productId, name, sku) in order_items
      (() => {
        const qb = this.orderItemsRepository
          .createQueryBuilder('item')
          .innerJoin('item.order', 'order')
          .select('item.productId', 'productId')
          .addSelect('item.name', 'name')
          .addSelect('item.sku', 'sku')
          .addSelect('SUM(item.quantity)', 'totalQuantity')
          .addSelect('SUM(item.subtotal)', 'totalRevenue')
          .where('order.status IN (:...saleStatuses)', {
            saleStatuses: SALE_STATUSES,
          })
          .andWhere(
            'COALESCE(order.completedAt, order.createdAt) BETWEEN :startDate AND :endDate',
            {
              startDate: storedTime(startDate),
              endDate: storedTime(endDate),
            },
          );
        qb.andWhere('order.organizationId = :orgId', { orgId });
        if (isCashier) {
          qb.andWhere('order.cashierId = :cashierId', {
            cashierId: requestingUser.id,
          });
        }
        return qb
          .groupBy('item.productId')
          .addGroupBy('item.name')
          .addGroupBy('item.sku')
          .orderBy('SUM(item.subtotal)', 'DESC')
          .getRawMany();
      })(),

      // 4. Cashier performance — GROUP BY cashierId
      applyFilters(
        this.ordersRepository
          .createQueryBuilder('order')
          .leftJoin('order.cashier', 'cashier')
          .select('order.cashierId', 'cashierId')
          .addSelect(
            `COALESCE(cashier.name, "order"."cashierName", 'Unknown')`,
            'cashierName',
          )
          .addSelect('COUNT(order.id)', 'orders')
          .addSelect('SUM(order.totalAmount)', 'revenue')
          .where('1=1')
          .groupBy('order.cashierId')
          .addGroupBy('cashier.name')
          .addGroupBy('order.cashierName')
          .orderBy('SUM(order.totalAmount)', 'DESC'),
      ).getRawMany(),

      // 5. Terminal performance — GROUP BY terminalId
      applyFilters(
        this.ordersRepository
          .createQueryBuilder('order')
          .leftJoin('order.terminal', 'terminal')
          .select('order.terminalId', 'terminalId')
          .addSelect('terminal.name', 'terminalName')
          .addSelect('COUNT(order.id)', 'orders')
          .addSelect('SUM(order.totalAmount)', 'revenue')
          .where('1=1')
          .groupBy('order.terminalId')
          .addGroupBy('terminal.name')
          .orderBy('SUM(order.totalAmount)', 'DESC'),
      ).getRawMany(),

      // 6. Hourly pattern — GROUP BY hour in the business timezone
      applyFilters(
        this.ordersRepository
          .createQueryBuilder('order')
          .select(`EXTRACT(HOUR FROM ${orderLocalTs})`, 'hour')
          .addSelect('SUM(order.totalAmount)', 'revenue')
          .addSelect('COUNT(order.id)', 'orders')
          .where('1=1')
          .groupBy(`EXTRACT(HOUR FROM ${orderLocalTs})`)
          .orderBy(`EXTRACT(HOUR FROM ${orderLocalTs})`, 'ASC'),
      )
        .setParameter('storedAsTz', storedAsTz)
        .setParameter('displayTz', displayTz)
        .getRawMany(),

      // 7. Recent orders (lightweight — for CSV export)
      applyFilters(
        this.ordersRepository
          .createQueryBuilder('order')
          .select('order.id', 'id')
          .addSelect('COALESCE(order.completedAt, order.createdAt)', 'createdAt')
          .addSelect('order.totalAmount', 'totalAmount')
          .addSelect('order.status', 'status')
          .addSelect('COUNT(items.id)', 'itemCount')
          .leftJoin('order.items', 'items')
          .where('1=1')
          .groupBy('order.id')
          .addGroupBy('order.completedAt')
          .addGroupBy('order.createdAt')
          .addGroupBy('order.totalAmount')
          .addGroupBy('order.status')
          .orderBy('COALESCE(order.completedAt, order.createdAt)', 'DESC')
          .limit(10),
      ).getRawMany(),
    ]);

    const totalRevenue = parseFloat(summaryResult?.totalRevenue || '0');
    const totalOrders = parseInt(summaryResult?.totalOrders || '0', 10);
    const [costOfGoods, profitGaps] = await Promise.all([
      this.reportCostOfGoods(
        startDate,
        endDate,
        orgId,
        isCashier ? requestingUser.id : null,
      ),
      loadProfitGaps(this.dataSource, requestingUser, {
        kind: 'range',
        startDate,
        endDate,
      }),
    ]);
    const totalProfit = roundMoney(totalRevenue - costOfGoods);
    const averageOrderValue = totalOrders > 0 ? totalRevenue / totalOrders : 0;

    return {
      summary: {
        totalRevenue,
        totalOrders,
        averageOrderValue,
        totalProfit,
        totalProducts: new Set(topProductsRows.map((r: any) => r.productId))
          .size,
        belowCost: profitGaps.belowCost,
        lossOrders: profitGaps.lossOrders,
      },
      salesTrend: dailyRows.map((r: any) => ({
        date: r.date,
        revenue: parseFloat(r.revenue || '0'),
        orders: parseInt(r.orders || '0', 10),
      })),
      topProducts: topProductsRows.map((r: any) => ({
        productId: r.productId,
        name: r.name,
        sku: r.sku,
        totalQuantity: parseInt(r.totalQuantity || '0', 10),
        totalRevenue: parseFloat(r.totalRevenue || '0'),
      })),
      cashierPerformance: cashierRows.map((r: any) => ({
        cashierId: r.cashierId,
        name: r.cashierName || 'Unknown',
        orders: parseInt(r.orders || '0', 10),
        revenue: parseFloat(r.revenue || '0'),
      })),
      terminalPerformance: terminalRows.map((r: any) => ({
        terminalId: r.terminalId,
        name: r.terminalName || 'Unknown',
        orders: parseInt(r.orders || '0', 10),
        revenue: parseFloat(r.revenue || '0'),
      })),
      hourlySales: Array.from({ length: 24 }, (_, i) => {
        const row = hourlyRows.find((r: any) => parseInt(r.hour, 10) === i);
        return {
          hour: `${i}:00`,
          revenue: row ? parseFloat(row.revenue || '0') : 0,
          orders: row ? parseInt(row.orders || '0', 10) : 0,
        };
      }),
      recentOrders: recentOrderRows.map((r: any) => ({
        id: r.id,
        createdAt: r.createdAt,
        totalAmount: parseFloat(r.totalAmount || '0'),
        status: r.status,
        itemCount: parseInt(r.itemCount || '0', 10),
      })),
    };
  }

  async findOne(id: string, requestingUser: any) {
    const order = await this.ordersRepository.findOne({
      where: { id },
      relations: ['items'],
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (order.organizationId !== requireOrganizationId(requestingUser)) {
      throw new ForbiddenException('Access denied');
    }

    // Cashiers can only see their own orders
    if (requestingUser.role === UserRole.CASHIER) {
      if (order.cashierId !== requestingUser.id) {
        throw new ForbiddenException('Access denied to this order');
      }
    }

    return order;
  }

  /**
   * Full order for the inventory detail modal. The list endpoint stays light,
   * so items, payments, and the linked exchange order are loaded here.
   */
  async findDetail(id: string, requestingUser: any) {
    const order = await this.ordersRepository.findOne({
      where: { id },
      relations: ['items', 'payments', 'terminal'],
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (order.organizationId !== requireOrganizationId(requestingUser)) {
      throw new ForbiddenException('Access denied');
    }

    if (requestingUser.role === UserRole.CASHIER) {
      if (order.cashierId !== requestingUser.id) {
        throw new ForbiddenException('Access denied to this order');
      }
    }

    const cashier = order.cashierId
      ? await this.dataSource.getRepository(UserEntity).findOne({
          where: { id: order.cashierId },
          select: { id: true, name: true },
        })
      : null;

    let originalOrderId: string | null = null;
    if (order.exchangeRef) {
      const original = await this.ordersRepository.findOne({
        where: [
          {
            orderNumber: order.exchangeRef,
            organizationId: order.organizationId,
          },
          {
            posLocalId: order.exchangeRef,
            organizationId: order.organizationId,
          },
        ],
        select: { id: true },
      });
      originalOrderId = original?.id ?? null;
    }

    const exchangeChild = await this.ordersRepository.findOne({
      where: [
        {
          exchangeRef: order.orderNumber,
          organizationId: order.organizationId,
          status: Not(OrderStatus.VOID),
        },
        {
          exchangeRef: order.posLocalId,
          organizationId: order.organizationId,
          status: Not(OrderStatus.VOID),
        },
      ],
      select: { id: true, orderNumber: true, returnedItems: true },
    });

    const packPricing = await this.packPricingFor(order.organizationId, [
      ...(order.items ?? []).map((item) => item.productId),
      ...(order.returnedItems ?? []).map((item) => item.productId),
      ...(exchangeChild?.returnedItems ?? []).map((item) => item.productId),
    ]);
    const withPacks = <T extends { productId?: string }>(item: T) => ({
      ...item,
      ...(item.productId ? packPricing.get(item.productId) : undefined),
    });

    return {
      id: order.id,
      orderNumber: order.orderNumber,
      posLocalId: order.posLocalId,
      customerName: order.customerName,
      customerAddress: order.customerAddress,
      cashierName: order.cashierName,
      status: order.status,
      subtotal: order.subtotal,
      taxAmount: order.taxAmount,
      discountAmount: order.discountAmount,
      totalAmount: order.totalAmount,
      pointsRedeemed: order.pointsRedeemed,
      completedAt: order.completedAt,
      createdAt: order.createdAt,
      exchangeRef: order.exchangeRef,
      exchangedAt: order.exchangedAt,
      returnedItems: (order.returnedItems ?? []).map((item) => withPacks(item)),
      originalOrderId,
      exchangeChild: exchangeChild
        ? {
            id: exchangeChild.id,
            orderNumber: exchangeChild.orderNumber,
            returnedItems: (exchangeChild.returnedItems ?? []).map((item) =>
              withPacks(item),
            ),
          }
        : null,
      terminal: order.terminal
        ? { id: order.terminal.id, name: order.terminal.name }
        : null,
      cashier: cashier ? { id: cashier.id, name: cashier.name } : null,
      items: (order.items ?? []).map((item) =>
        withPacks({
          id: item.id,
          productId: item.productId,
          sku: item.sku,
          name: item.name,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          unitCost: item.unitCost,
          taxRate: item.taxRate,
          discountAmount: item.discountAmount,
          subtotal: item.subtotal,
          total: item.total,
        }),
      ),
      payments: (order.payments ?? []).map((payment) => ({
        id: payment.id,
        method: payment.method,
        amount: payment.amount,
        reference: payment.reference,
        status: payment.status,
      })),
    };
  }

  /**
   * Current catalog pack sizes for the products on an order. Sales store a
   * piece count, so the order view uses these sizes to describe that count
   * as packs and half packs.
   */
  private async packPricingFor(
    organizationId: string,
    productIds: Array<string | undefined>,
  ) {
    const ids = [
      ...new Set(
        productIds.filter(
          (id): id is string =>
            !!id &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
              id,
            ),
        ),
      ),
    ];
    const pricing = new Map<
      string,
      {
        packPrice?: number;
        packQuantity?: number;
        halfPackPrice?: number;
        halfPackQuantity?: number;
      }
    >();
    if (ids.length === 0) return pricing;

    const products = await this.productsRepository.find({
      where: { id: In(ids), organizationId },
      select: {
        id: true,
        packPrice: true,
        packQuantity: true,
        halfPackPrice: true,
        halfPackQuantity: true,
      },
    });

    for (const product of products) {
      const packPrice = Number(product.packPrice);
      const packQuantity = Number(product.packQuantity);
      const halfPackPrice = Number(product.halfPackPrice);
      const halfPackQuantity = Number(product.halfPackQuantity);
      pricing.set(product.id, {
        ...(packPrice > 0 && packQuantity > 0 ? { packPrice, packQuantity } : {}),
        ...(halfPackPrice > 0 && halfPackQuantity > 0
          ? { halfPackPrice, halfPackQuantity }
          : {}),
      });
    }
    return pricing;
  }

  async update(
    id: string,
    updateOrderDto: UpdateOrderDto,
    requestingUser: any,
  ) {
    await this.findOne(id, requestingUser);

    return this.changeLocked(id, (order) => {
      if (updateOrderDto.status && updateOrderDto.status !== order.status) {
        // A sale has taken stock, so its status only changes through void or
        // exchange, which return that stock.
        if (
          order.status === OrderStatus.VOID ||
          updateOrderDto.status === OrderStatus.VOID ||
          isSaleStatus(order.status)
        ) {
          throw new BadRequestException(
            'Use void or exchange to change a sale, so its stock is returned.',
          );
        }
        order.status = updateOrderDto.status;

        if (updateOrderDto.status === OrderStatus.COMPLETED) {
          order.completedAt = new Date();
        }
      }

      if (updateOrderDto.discountAmount !== undefined) {
        order.discountAmount = updateOrderDto.discountAmount;
        // Recalculate total
        order.totalAmount =
          Number(order.subtotal) +
          Number(order.taxAmount) -
          order.discountAmount;
      }
    });
  }

  /**
   * Changes an order while it is locked. Saving a copy that was read earlier
   * could undo a void that finished in between.
   */
  private changeLocked(
    id: string,
    change: (order: OrderEntity) => void,
  ): Promise<OrderEntity> {
    return this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(OrderEntity, {
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) throw new NotFoundException('Order not found');
      change(order);
      return manager.save(order);
    });
  }

  async remove(id: string, requestingUser: any) {
    const order = await this.findOne(id, requestingUser);

    // Only admins can delete orders
    if (
      requestingUser.role !== UserRole.SUPER_ADMIN &&
      requestingUser.role !== UserRole.ADMIN
    ) {
      throw new ForbiddenException('Insufficient permissions to delete orders');
    }

    // Cannot delete completed orders
    if (isSaleStatus(order.status)) {
      throw new BadRequestException(
        'Cannot delete a sale. Void it so the stock and payment are reversed.',
      );
    }

    try {
      await this.ordersRepository.remove(order);
    } catch (error) {
      if (error instanceof QueryFailedError) {
        // Handle foreign key constraint violations
        const errorMessage = error.message.toLowerCase();
        if (
          errorMessage.includes('foreign key constraint') ||
          errorMessage.includes('violates foreign key') ||
          errorMessage.includes('fk_')
        ) {
          throw new BadRequestException(
            'Cannot delete order as it has associated payments. Please remove all payments first.',
          );
        }
      }
      throw error;
    }
  }

  async syncOrder(id: string, requestingUser: any) {
    await this.findOne(id, requestingUser);

    return this.changeLocked(id, (order) => {
      order.syncedAt = new Date();
      if (order.status === OrderStatus.COMPLETED) {
        order.status = OrderStatus.SYNCED;
      }
    });
  }

  async voidOrder(id: string, requestingUser: any) {
    const order = await this.findOne(id, requestingUser);

    // Only managers and admins can void orders
    if (
      requestingUser.role !== UserRole.SUPER_ADMIN &&
      requestingUser.role !== UserRole.ADMIN &&
      requestingUser.role !== UserRole.MANAGER
    ) {
      throw new ForbiddenException('Insufficient permissions to void orders');
    }

    // Cannot void already voided orders
    if (order.status === OrderStatus.VOID) {
      throw new BadRequestException('Order is already voided');
    }

    // Use transaction to ensure atomic operation
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const lockedOrder = await queryRunner.manager.findOne(OrderEntity, {
        where: { id: order.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lockedOrder) {
        throw new NotFoundException('Order not found');
      }
      if (lockedOrder.status === OrderStatus.VOID) {
        throw new BadRequestException('Order is already voided');
      }

      // The customer kept the replacement and got credit for the return, so
      // refunding this sale as well would pay them twice.
      const exchange = await queryRunner.manager.findOne(OrderEntity, {
        where: {
          organizationId: lockedOrder.organizationId,
          exchangeRef: In([lockedOrder.orderNumber, lockedOrder.posLocalId]),
          status: Not(OrderStatus.VOID),
        },
        order: { createdAt: 'ASC' },
      });
      if (exchange) {
        throw new BadRequestException(
          `This sale was exchanged. Void exchange ${exchange.orderNumber} first.`,
        );
      }

      // Load order items
      const items = await queryRunner.manager.find(OrderItemEntity, {
        where: { orderId: lockedOrder.id },
      });

      this.logger.log(`Voiding order ${lockedOrder.orderNumber} with ${items.length} items`);

      // Drafts never took stock. A sale that was already exchanged only
      // puts back the pieces the exchange did not return.
      const stockLines = !isSaleStatus(lockedOrder.status)
        ? []
        : lockedOrder.exchangedAt
          ? quantitiesStillSold(items, lockedOrder.returnedItems || [])
          : items;
      const exchanged = await this.lockExchangedSale(
        queryRunner.manager,
        lockedOrder,
      );
      // Both sales can hold the same products, so they are locked together.
      await lockProducts(
        queryRunner.manager,
        [...stockLines, ...(exchanged?.lines ?? [])].map(
          (line) => line.productId,
        ),
        lockedOrder.organizationId,
      );
      const putBack = await returnSaleStock(
        queryRunner.manager,
        lockedOrder,
        stockLines,
        requestingUser,
      );
      if (exchanged) {
        await queryRunner.manager.save(OrderEntity, exchanged.sale);
        await retakeSaleStock(
          queryRunner.manager,
          exchanged.sale,
          exchanged.lines,
          requestingUser,
        );
        this.logger.log(
          `Voided exchange ${lockedOrder.orderNumber}: sale ${exchanged.sale.orderNumber} is ${exchanged.sale.exchangedAt ? 'still exchanged by another' : 'open again'}.`,
        );
      }
      await this.refundCompletedPayments(queryRunner.manager, lockedOrder);
      await this.reverseLoyalty(queryRunner.manager, lockedOrder);

      // Update order status and void info
      lockedOrder.status = OrderStatus.VOID;
      lockedOrder.voidedBy = requestingUser.id;
      lockedOrder.voidedAt = new Date();

      await queryRunner.manager.save(OrderEntity, lockedOrder);
      await queryRunner.commitTransaction();

      this.logger.log(
        `Order ${lockedOrder.orderNumber} voided successfully. Stock restored for ${putBack.size} items.`,
      );

      return this.findOne(lockedOrder.id, requestingUser);
    } catch (error) {
      await queryRunner.rollbackTransaction();
      this.logger.error(`Failed to void order ${order.orderNumber}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * The sale an exchange belongs to, locked and set back to how it was
   * without that exchange, with the lines the customer now has again. The
   * caller saves it. Null when the order is no exchange, or its sale was
   * voided or never marked: a void already settled the whole sale.
   */
  private async lockExchangedSale(manager: EntityManager, exchange: OrderEntity) {
    const { organizationId, exchangeRef } = exchange;
    if (!exchangeRef) return null;
    const sale = await manager.findOne(OrderEntity, {
      where: [
        { organizationId, orderNumber: exchangeRef },
        { organizationId, posLocalId: exchangeRef },
      ],
      lock: { mode: 'pessimistic_write' },
    });
    if (!sale?.exchangedAt || sale.status === OrderStatus.VOID) return null;

    const others = await manager.find(OrderEntity, {
      where: {
        organizationId,
        exchangeRef: In([sale.orderNumber, sale.posLocalId]),
        id: Not(exchange.id),
      },
      order: { createdAt: 'ASC' },
    });
    // Returns saved before they named their exchange belong to the first one.
    const isFirst = others.every((o) => o.createdAt > exchange.createdAt);
    const isUndone = (line: { exchangePosLocalId?: string }) =>
      line.exchangePosLocalId
        ? line.exchangePosLocalId === exchange.posLocalId
        : isFirst;
    const returned = sale.returnedItems ?? [];
    const kept = returned.filter((line) => !isUndone(line));
    const other = others.find((o) => o.status !== OrderStatus.VOID);

    sale.returnedItems = kept.length > 0 ? kept : null;
    if (other) {
      sale.exchangedAt = other.completedAt ?? sale.exchangedAt;
    } else if (kept.length === 0) {
      sale.exchangedAt = null;
    }
    return { sale, lines: returned.filter(isUndone) };
  }

  /**
   * Receipt scan and exchange are store-wide: any cashier in the organization
   * can look up a receipt and exchange it, not only the cashier who rang it.
   */
  private async findInOrganization(id: string, requestingUser: any) {
    const order = await this.ordersRepository.findOne({
      where: { id },
      relations: ['items'],
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (order.organizationId !== requireOrganizationId(requestingUser)) {
      throw new ForbiddenException('Access denied');
    }

    return order;
  }

  /**
   * Finds the sale on a receipt. A register that has the sale also sends its
   * posLocalId, which is exact even when the number was changed on upload.
   */
  async findByOrderNumber(
    orderNumber: string,
    requestingUser: any,
    posLocalId?: string,
  ) {
    const normalized = orderNumber?.trim();
    if (!normalized) {
      throw new BadRequestException('Order number is required');
    }
    const organizationId = requireOrganizationId(requestingUser);
    const find = (where: FindOptionsWhere<OrderEntity>) =>
      this.ordersRepository.findOne({
        where: { ...where, organizationId },
        relations: ['items', 'payments'],
      });

    let order = posLocalId ? await find({ posLocalId }) : null;
    order ??= await find({ orderNumber: normalized });
    if (!order) {
      const id = await this.findOldReceipt(normalized, organizationId);
      order = id ? await find({ id }) : null;
    }
    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const exchanges = await this.ordersRepository.find({
      where: {
        exchangeRef: order.orderNumber,
        organizationId: order.organizationId,
      },
      order: { createdAt: 'ASC' },
    });
    const isVoid = (o: OrderEntity) => o.status === OrderStatus.VOID;

    return {
      id: order.id,
      orderNumber: order.orderNumber,
      posLocalId: order.posLocalId,
      terminalId: order.terminalId,
      cashierId: order.cashierId,
      cashierName: order.cashierName,
      customerName: order.customerName,
      customerAddress: order.customerAddress,
      customerId: order.customerId,
      pointsEarned: order.pointsEarned,
      pointsRedeemed: order.pointsRedeemed,
      subtotal: order.subtotal,
      taxAmount: order.taxAmount,
      discountAmount: order.discountAmount,
      totalAmount: order.totalAmount,
      status: order.status,
      completedAt: order.completedAt,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      exchangeRef: order.exchangeRef,
      exchangedAt: order.exchangedAt,
      returnedItems: order.returnedItems,
      items: (order.items ?? []).map((item) => ({
        id: item.id,
        productId: item.productId,
        sku: item.sku,
        name: item.name,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        taxRate: item.taxRate,
        discountAmount: item.discountAmount,
        subtotal: item.subtotal,
        total: item.total,
      })),
      payments: (order.payments ?? []).map((payment) => ({
        id: payment.id,
        posLocalId: payment.posLocalId,
        paymentNumber: payment.paymentNumber,
        terminalId: payment.terminalId,
        method: payment.method,
        amount: payment.amount,
        status: payment.status,
        reference: payment.reference,
        processedAt: payment.processedAt,
        createdAt: payment.createdAt,
        updatedAt: payment.updatedAt,
      })),
      exchangeChildOrderNumber:
        exchanges.find((o) => !isVoid(o))?.orderNumber ?? null,
      // Voids are not sent to registers. One that made such an exchange needs
      // to know it no longer counts.
      voidedExchangePosLocalIds: exchanges
        .filter(isVoid)
        .map((o) => o.posLocalId),
    };
  }

  /**
   * Registers used to print a number they never uploaded: the moment of the
   * sale in milliseconds. The sale is the one completed at that moment. Two
   * that close together cannot be told apart, so neither is returned.
   */
  private async findOldReceipt(orderNumber: string, organizationId: string) {
    const printed = /^ORD-(\d{13})$/.exec(orderNumber);
    if (!printed) return null;
    const at = Number(printed[1]);
    const matches = await this.ordersRepository.find({
      where: {
        organizationId,
        completedAt: Between(new Date(at), new Date(at + 5)),
        // Later sales have their printed number and are found by it.
        orderNumber: Raw((column) => `${column} !~ '^ORD-[0-9]+$'`),
      },
      select: { id: true },
      take: 2,
    });
    return matches.length === 1 ? matches[0].id : null;
  }

  async exchangeOrder(
    id: string,
    dto: ExchangeOrderDto,
    requestingUser: any,
  ) {
    const order = await this.findInOrganization(id, requestingUser);

    if (order.exchangedAt) {
      throw new BadRequestException('Order has already been exchanged');
    }

    if (order.status === OrderStatus.VOID) {
      throw new BadRequestException('Cannot exchange a voided order');
    }

    // Use a transaction so restocking returned items and marking the order
    // as exchanged happen atomically.
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const lockedOrder = await queryRunner.manager.findOne(OrderEntity, {
        where: { id: order.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lockedOrder) {
        throw new NotFoundException('Order not found');
      }
      if (lockedOrder.exchangedAt) {
        throw new BadRequestException('Order has already been exchanged');
      }
      if (lockedOrder.status === OrderStatus.VOID) {
        throw new BadRequestException('Cannot exchange a voided order');
      }
      // A register can report an exchange again after it was voided.
      const isVoided = await queryRunner.manager.exists(OrderEntity, {
        where: {
          organizationId: lockedOrder.organizationId,
          posLocalId: dto.newOrderPosLocalId,
          status: OrderStatus.VOID,
        },
      });
      if (isVoided) {
        throw new BadRequestException('This exchange was voided');
      }

      const saleLines = await queryRunner.manager.find(OrderItemEntity, {
        where: { orderId: lockedOrder.id },
      });
      const returnedItems = capReturnedLines(
        saleLines,
        dto.returnedItems ?? [],
      );
      const stampedReturns = stampReturnUnitCosts(
        returnedItems,
        unitCostByProduct(saleLines),
      );

      this.logger.log(
        `Exchanging order ${lockedOrder.orderNumber} — restoring stock for ${returnedItems.length} returned item(s)`,
      );

      const putBack = await returnSaleStock(
        queryRunner.manager,
        lockedOrder,
        returnedItems,
        requestingUser,
      );

      lockedOrder.exchangedAt = dto.exchangedAt ? new Date(dto.exchangedAt) : new Date();
      lockedOrder.returnedItems = stampedReturns.map((item) => ({
        productId: item.productId,
        name: item.name,
        sku: item.sku,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        total: item.total,
        ...(item.unitCost != null ? { unitCost: item.unitCost } : {}),
        exchangePosLocalId: dto.newOrderPosLocalId,
      }));
      await queryRunner.manager.save(OrderEntity, lockedOrder);
      await queryRunner.commitTransaction();

      this.logger.log(
        `Order ${lockedOrder.orderNumber} exchanged successfully. Stock restored for ${putBack.size} returned item(s).`,
      );

      return this.findInOrganization(lockedOrder.id, requestingUser);
    } catch (error) {
      await queryRunner.rollbackTransaction();
      this.logger.error(`Failed to exchange order ${order.orderNumber}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Marks every completed payment on the order refunded and writes the
   * balancing refund row. The amount still unpaid after earlier partial
   * refunds is what gets written.
   */
  private async refundCompletedPayments(
    manager: EntityManager,
    order: OrderEntity,
  ) {
    const payments = await manager.find(PaymentEntity, {
      where: { orderId: order.id, status: PaymentStatus.COMPLETED },
    });
    for (const payment of payments) {
      const prior = await manager.find(PaymentEntity, {
        where: { reference: `REFUND-${payment.id}` },
      });
      const already = prior.reduce(
        (sum, row) => sum + Math.abs(roundMoney(row.amount)),
        0,
      );
      const remaining = roundMoney(roundMoney(payment.amount) - already);
      if (remaining > 0) {
        const suffix = `${Date.now().toString(36)}${randomUUID().slice(0, 8)}`.toUpperCase();
        await manager.save(
          PaymentEntity,
          manager.create(PaymentEntity, {
            paymentNumber: `RFD-${suffix}`,
            posLocalId: randomUUID(),
            orderId: payment.orderId,
            terminalId: payment.terminalId,
            organizationId: payment.organizationId,
            method: payment.method,
            amount: -remaining,
            status: PaymentStatus.REFUNDED,
            reference: `REFUND-${payment.id}`,
            processedAt: new Date(),
          }),
        );
      }
      payment.status = PaymentStatus.REFUNDED;
      await manager.save(PaymentEntity, payment);
    }
  }

  /**
   * Puts loyalty back to where it was before the sale. Earned points that
   * already expired are left alone. The earn row is closed so the expiry
   * job does not take the same points again.
   */
  private async reverseLoyalty(manager: EntityManager, order: OrderEntity) {
    if (!order.customerId) return;
    const customer = await manager.findOne(CustomerEntity, {
      where: { id: order.customerId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!customer) return;

    const earned = Math.max(0, Math.floor(Number(order.pointsEarned) || 0));
    const redeemed = Math.max(0, Math.floor(Number(order.pointsRedeemed) || 0));
    let points = Number(customer.totalPoints) || 0;

    if (earned > 0) {
      const earnTx = await manager.findOne(CustomerPointTransactionEntity, {
        where: {
          orderId: order.id,
          type: PointTransactionType.EARN,
          expiredAt: IsNull(),
        },
      });
      if (earnTx) {
        points = Math.max(0, points - earned);
        earnTx.expiredAt = new Date();
        await manager.save(CustomerPointTransactionEntity, earnTx);
        await manager.save(
          CustomerPointTransactionEntity,
          manager.create(CustomerPointTransactionEntity, {
            customerId: customer.id,
            orderId: order.id,
            organizationId: order.organizationId,
            type: PointTransactionType.REDEEM,
            points: earned,
            description: `Voided order ${order.orderNumber}: reversed ${earned} earned pts`,
          }),
        );
      }
    }

    if (redeemed > 0) {
      points += redeemed;
      await manager.save(
        CustomerPointTransactionEntity,
        manager.create(CustomerPointTransactionEntity, {
          customerId: customer.id,
          orderId: order.id,
          organizationId: order.organizationId,
          type: PointTransactionType.EARN,
          points: redeemed,
          description: `Voided order ${order.orderNumber}: restored ${redeemed} redeemed pts`,
        }),
      );
    }

    customer.totalPoints = points;
    customer.totalSpent = Math.max(
      0,
      roundMoney(Number(customer.totalSpent) - Number(order.totalAmount)),
    );
    await manager.save(CustomerEntity, customer);
  }

  /** Cost of the units sold in the range, minus the cost of units returned. */
  private async reportCostOfGoods(
    startDate: string,
    endDate: string,
    organizationId: string | null,
    cashierId: string | null,
  ) {
    const params: unknown[] = [storedTime(startDate), storedTime(endDate)];
    const orgSql = organizationId
      ? `AND o."organizationId" = $${params.push(organizationId)}`
      : '';
    const cashierSql = cashierId
      ? `AND o."cashierId" = $${params.push(cashierId)}`
      : '';
    const [soldRow] = await this.dataSource.query(
      `
      SELECT COALESCE(SUM(i."quantity" * COALESCE(i."unitCost", 0)), 0) AS total
      FROM "order_items" i
      INNER JOIN "orders" o ON o."id" = i."orderId"
      WHERE o."status"::text IN (${SALE_STATUS_SQL})
        AND COALESCE(o."completedAt", o."createdAt") BETWEEN $1 AND $2
        AND COALESCE(i."productId", '') <> ''
        AND i."productId" NOT LIKE 'manual-%'
        ${orgSql}
        ${cashierSql}
      `,
      params,
    );
    const returnParams = [...params];
    const storedAsTz = `$${returnParams.push(this.getReportTimezones().storedAsTz)}`;
    const exchangedAt = exchangedAtNaiveSql(storedAsTz);
    const [returnedRow] = await this.dataSource.query(
      `
      SELECT COALESCE(SUM(
        CASE
          WHEN elem->>'quantity' ~ '^-?[0-9]+(\\.[0-9]+)?$'
          THEN (elem->>'quantity')::numeric
          ELSE 0
        END * ${FROZEN_RETURN_UNIT_COST_SQL}
      ), 0) AS total
      FROM "orders" o
      CROSS JOIN LATERAL jsonb_array_elements(
        COALESCE(o."returnedItems", '[]'::jsonb)
      ) AS elem
      WHERE o."status"::text <> 'VOID'
        AND ${exchangedAt} BETWEEN $1 AND $2
        AND COALESCE(elem->>'productId', '') <> ''
        AND elem->>'productId' NOT LIKE 'manual-%'
        ${orgSql}
        ${cashierSql}
      `,
      returnParams,
    );
    return roundMoney(
      roundMoney(soldRow?.total) - roundMoney(returnedRow?.total),
    );
  }

  async getOrderStats(requestingUser: any) {
    const query = this.ordersRepository.createQueryBuilder('order');

    query.where('order.organizationId = :orgId', {
      orgId: requireOrganizationId(requestingUser),
    });

    // Cashiers can only see their own stats
    if (requestingUser.role === UserRole.CASHIER) {
      query.andWhere('order.cashierId = :cashierId', {
        cashierId: requestingUser.id,
      });
    }

    // Exclude voided orders from all statistics
    query.andWhere('order.status != :voidStatus', { voidStatus: OrderStatus.VOID });

    const [totalOrders, completedOrders, totalRevenue] = await Promise.all([
      query.getCount(),
      query
        .clone()
        .andWhere('order.status IN (:...statuses)', {
          statuses: SALE_STATUSES,
        })
        .getCount(),
      query
        .clone()
        .select('SUM(order.totalAmount)', 'total')
        .andWhere('order.status IN (:...statuses)', {
          statuses: SALE_STATUSES,
        })
        .getRawOne()
        .then((result) => parseFloat(result?.total || 0)),
    ]);

    return {
      totalOrders,
      completedOrders,
      totalRevenue,
    };
  }

  async getManualItems(requestingUser: any) {
    const query = this.orderItemsRepository
      .createQueryBuilder('item')
      .leftJoinAndSelect('item.order', 'order')
      .leftJoin('order.cashier', 'cashier')
      .addSelect(['cashier.id', 'cashier.name'])
      .where('item.sku = :sku', { sku: 'MANUAL' })
      .andWhere('order.status != :voidStatus', { voidStatus: OrderStatus.VOID })
      .orderBy('COALESCE(order.completedAt, order.createdAt)', 'DESC');

    // Filter by organization
    query.andWhere('order.organizationId = :orgId', {
      orgId: requireOrganizationId(requestingUser),
    });

    // Cashiers can only see their own manual items
    if (requestingUser.role === UserRole.CASHIER) {
      query.andWhere('order.cashierId = :cashierId', {
        cashierId: requestingUser.id,
      });
    }

    return query.getMany();
  }
}

function roundMoney(value: unknown): number {
  const amount = parseFloat(String(value ?? '0'));
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100) / 100;
}
