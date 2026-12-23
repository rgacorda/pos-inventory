import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import {
  InventoryReturn,
  InventoryReturnItem,
} from '../../entities/inventory-return.entity';
import { ProductEntity } from '../../entities/product.entity';
import { Supplier } from '../../entities/supplier.entity';
import { InventoryDelivery } from '../../entities/inventory-delivery.entity';
import {
  CreateInventoryReturnDto,
  UpdateInventoryReturnDto,
  ResolveInventoryReturnDto,
  ReturnItemDto,
} from './dto/inventory-return.dto';
import { UserRole } from '@pos/shared-types';
import { batchStockMoves, toStockUnits } from '../../common/stock-quantity';
import {
  movesBeforeRecorded,
  moveRecordedStock,
} from '../../common/moved-stock';
import { lockProducts } from '../../common/sale-stock';
import { saveOnce } from '../../common/client-request';

@Injectable()
export class InventoryReturnsService {
  constructor(
    @InjectRepository(InventoryReturn)
    private readonly returnRepository: Repository<InventoryReturn>,
    @InjectRepository(ProductEntity)
    private readonly productRepository: Repository<ProductEntity>,
    @InjectRepository(Supplier)
    private readonly supplierRepository: Repository<Supplier>,
    @InjectRepository(InventoryDelivery)
    private readonly deliveryRepository: Repository<InventoryDelivery>,
  ) {}

  async findAll(
    organizationId: string,
    filters?: {
      status?: string;
      supplierId?: string;
      startDate?: string;
      endDate?: string;
      archived?: boolean;
    },
    user?: { role?: string },
  ) {
    if (filters?.archived) {
      if (
        user?.role !== UserRole.ADMIN &&
        user?.role !== UserRole.SUPER_ADMIN
      ) {
        throw new ForbiddenException('Only an admin can view archived returns');
      }
    }

    const queryBuilder = this.returnRepository
      .createQueryBuilder('inventoryReturn')
      .where('inventoryReturn.organizationId = :organizationId', {
        organizationId,
      })
      .andWhere(
        filters?.archived
          ? 'inventoryReturn.deletedAt IS NOT NULL'
          : 'inventoryReturn.deletedAt IS NULL',
      )
      .orderBy('inventoryReturn.createdAt', 'DESC');

    if (filters?.status) {
      queryBuilder.andWhere('inventoryReturn.status = :status', {
        status: filters.status,
      });
    }

    if (filters?.supplierId) {
      queryBuilder.andWhere('inventoryReturn.supplierId = :supplierId', {
        supplierId: filters.supplierId,
      });
    }

    if (filters?.startDate && filters?.endDate) {
      queryBuilder.andWhere(
        'inventoryReturn.createdAt BETWEEN :startDate AND :endDate',
        {
          startDate: filters.startDate,
          endDate: filters.endDate,
        },
      );
    }

    return queryBuilder.getMany();
  }

  async findOne(
    id: string,
    organizationId: string,
    manager?: EntityManager,
  ) {
    const repo = manager
      ? manager.getRepository(InventoryReturn)
      : this.returnRepository;
    const inventoryReturn = await repo.findOne({
      where: { id, organizationId },
    });

    if (!inventoryReturn) {
      throw new NotFoundException('Return not found');
    }

    return inventoryReturn;
  }

  /**
   * The return, locked until the transaction ends. Every change starts here:
   * a status read without the lock may already be out of date, and stock
   * would then move twice for one resolution.
   */
  private async lockReturn(
    manager: EntityManager,
    id: string,
    organizationId: string,
  ) {
    const locked = await manager.findOne(InventoryReturn, {
      where: { id, organizationId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!locked) {
      throw new NotFoundException('Return not found');
    }
    return locked;
  }

  /**
   * Locks the returns a delivery is about to use or release. Called before
   * products are locked, the same order as changing a return directly.
   */
  async lockForDelivery(
    manager: EntityManager,
    organizationId: string,
    deliveryId: string | null,
    returnIds: string[],
  ): Promise<InventoryReturn[]> {
    const where = [
      ...(returnIds.length ? [{ organizationId, id: In(returnIds) }] : []),
      ...(deliveryId
        ? [{ organizationId, resolvedDeliveryId: deliveryId }]
        : []),
    ];
    if (where.length === 0) return [];
    return manager.find(InventoryReturn, {
      where,
      order: { id: 'ASC' },
      lock: { mode: 'pessimistic_write' },
    });
  }

  async create(
    createDto: CreateInventoryReturnDto & { organizationId: string },
  ): Promise<InventoryReturn> {
    const { organizationId } = createDto;
    const clientRequestId = createDto.clientRequestId || null;

    const supplier = await this.supplierRepository.findOne({
      where: { id: createDto.supplierId, organizationId },
    });
    if (!supplier) {
      throw new NotFoundException('Supplier not found');
    }

    if (createDto.deliveryId) {
      const delivery = await this.deliveryRepository.findOne({
        where: { id: createDto.deliveryId, organizationId },
      });
      if (!delivery) {
        throw new NotFoundException('Delivery not found');
      }
    }

    const returnedItems = this.normalizeItems(createDto.returnedItems);

    const inventoryReturn = this.returnRepository.create({
      organizationId,
      clientRequestId,
      supplierId: supplier.id,
      supplier: supplier.name,
      deliveryId: createDto.deliveryId || null,
      reason: createDto.reason || null,
      notes: createDto.notes || null,
      status: 'NOT_RESOLVED',
      resolutionType: null,
      resolvedDeliveryId: null,
      returnedItems,
      replacementItems: null,
      returnedTotalCost: this.sumTotalCost(returnedItems),
      replacementTotalCost: null,
      resolvedAt: null,
    });

    return saveOnce({
      requestId: clientRequestId,
      label: 'return',
      items: returnedItems,
      itemsOf: (saved) => saved.returnedItems,
      find: () =>
        this.returnRepository.findOne({
          where: { organizationId, clientRequestId: clientRequestId! },
        }),
      save: () =>
        this.inTransaction(undefined, async (manager) => {
          // Not-yet-resolved returns pull the returned items out of sellable
          // stock immediately (they've physically been set aside for the
          // supplier), regardless of when/if the return is ever resolved.
          await this.moveStock(
            manager,
            inventoryReturn,
            'stockTaken',
            [],
            returnedItems,
          );
          return manager.save(inventoryReturn);
        }),
    });
  }

  async update(
    id: string,
    organizationId: string,
    updateDto: UpdateInventoryReturnDto,
    user?: { role?: string },
  ): Promise<InventoryReturn> {
    if (user?.role !== UserRole.ADMIN && user?.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only an admin can edit returns');
    }

    return this.inTransaction(undefined, async (manager) => {
      const inventoryReturn = await this.lockReturn(
        manager,
        id,
        organizationId,
      );
      this.ensureNotArchived(inventoryReturn);

      if (inventoryReturn.status !== 'NOT_RESOLVED') {
        throw new BadRequestException(
          'Resolved returns cannot be edited. Unresolve it first to make changes.',
        );
      }

      if (updateDto.supplierId) {
        const supplier = await manager.findOne(Supplier, {
          where: { id: updateDto.supplierId, organizationId },
        });
        if (!supplier) {
          throw new NotFoundException('Supplier not found');
        }
        inventoryReturn.supplierId = supplier.id;
        inventoryReturn.supplier = supplier.name;
      }

      if ('deliveryId' in updateDto) {
        if (updateDto.deliveryId) {
          const delivery = await manager.findOne(InventoryDelivery, {
            where: { id: updateDto.deliveryId, organizationId },
          });
          if (!delivery) {
            throw new NotFoundException('Delivery not found');
          }
          inventoryReturn.deliveryId = updateDto.deliveryId;
        } else {
          inventoryReturn.deliveryId = null;
        }
      }

      if (updateDto.reason !== undefined) {
        inventoryReturn.reason = updateDto.reason || null;
      }
      if (updateDto.notes !== undefined) {
        inventoryReturn.notes = updateDto.notes || null;
      }

      if (updateDto.returnedItems) {
        const newItems = this.normalizeItems(updateDto.returnedItems);
        // Only the net quantity difference per product should move stock.
        await this.moveStock(
          manager,
          inventoryReturn,
          'stockTaken',
          inventoryReturn.returnedItems || [],
          newItems,
        );
        inventoryReturn.returnedItems = newItems;
        inventoryReturn.returnedTotalCost = this.sumTotalCost(newItems);
      }

      return manager.save(inventoryReturn);
    });
  }

  async resolve(
    id: string,
    organizationId: string,
    resolveDto: ResolveInventoryReturnDto,
  ): Promise<InventoryReturn> {
    return this.inTransaction(undefined, async (manager) => {
      const inventoryReturn = await this.lockReturn(manager, id, organizationId);
      this.ensureNotArchived(inventoryReturn);

      if (inventoryReturn.status === 'RESOLVED') {
        throw new BadRequestException(
          'This return is already resolved. Unresolve it first to change how it was resolved.',
        );
      }

      const resolutionType = resolveDto.resolutionType || 'REPLACEMENT';

      if (resolutionType === 'CREDIT') {
        return this.markResolved(inventoryReturn, {
          resolutionType: 'CREDIT',
          replacementItems: [],
          resolvedDeliveryId: null,
          addReplacementStock: false,
          manager,
        });
      }

      const replacementItems = this.normalizeItems(
        resolveDto.replacementItems || [],
      );
      if (replacementItems.length === 0) {
        throw new BadRequestException(
          'Add at least one replacement item, or resolve as a credit instead.',
        );
      }

      return this.markResolved(inventoryReturn, {
        resolutionType: 'REPLACEMENT',
        replacementItems,
        resolvedDeliveryId: null,
        addReplacementStock: true,
        manager,
      });
    });
  }

  async unresolve(
    id: string,
    organizationId: string,
  ): Promise<InventoryReturn> {
    return this.inTransaction(undefined, async (tx) => {
      const { resolvedDeliveryId } = await this.lockReturn(
        tx,
        id,
        organizationId,
      );
      const delivery = resolvedDeliveryId
        ? await tx.findOne(InventoryDelivery, {
            where: { id: resolvedDeliveryId, organizationId },
            select: { id: true, deletedAt: true },
          })
        : null;
      if (delivery) {
        // The delivery still holds the credit or the replacement stock. It
        // would resolve this return again the next time it is saved.
        throw new BadRequestException(
          delivery.deletedAt
            ? 'An archived delivery settled this return. Restore that delivery, then remove the return from it.'
            : 'A delivery settled this return. Edit that delivery and remove the return from it.',
        );
      }
      return this.reopen(id, organizationId, tx);
    });
  }

  /** Undoes a resolution. A delivery calls this for a return it lets go of. */
  private async reopen(
    id: string,
    organizationId: string,
    manager: EntityManager,
  ): Promise<InventoryReturn> {
    return this.inTransaction(manager, async (tx) => {
      const inventoryReturn = await this.lockReturn(tx, id, organizationId);
      this.ensureNotArchived(inventoryReturn);

      if (inventoryReturn.status !== 'RESOLVED') {
        throw new BadRequestException('This return is not resolved.');
      }

      // Reverse the replacement stock previously added, since the resolution
      // is being undone (e.g. to correct the replacement items before
      // re-resolving).
      await this.moveStock(
        tx,
        inventoryReturn,
        'stockAdded',
        inventoryReturn.replacementItems || [],
        [],
      );

      inventoryReturn.replacementItems = null;
      inventoryReturn.replacementTotalCost = null;
      inventoryReturn.resolvedAt = null;
      inventoryReturn.resolutionType = null;
      inventoryReturn.resolvedDeliveryId = null;
      inventoryReturn.status = 'NOT_RESOLVED';

      return tx.save(inventoryReturn);
    });
  }

  /**
   * Validates the returns a delivery wants to fulfill or credit, and
   * returns the canonical list with amounts taken from the return records
   * (never the client) so a delivery cannot over-credit itself.
   */
  async prepareDeliveryResolutions(
    organizationId: string,
    supplierId: string | null,
    requested: Array<{
      returnId: string;
      action: string;
      replacementItems?: Array<{
        productId: string;
        productName: string;
        productSku?: string;
        quantity: number;
        unitCost: number;
        totalCost?: number;
      }>;
    }>,
    currentDeliveryId?: string,
    manager?: EntityManager,
  ): Promise<
    Array<{
      returnId: string;
      action: 'FULFILL' | 'CREDIT';
      amount: number;
      replacementItems?: InventoryReturnItem[];
    }>
  > {
    const unique = this.dedupeRequestedResolutions(requested);
    if (unique.length === 0) {
      return [];
    }

    const returns = await (
      manager?.getRepository(InventoryReturn) ?? this.returnRepository
    ).find({
      where: {
        id: In(unique.map((item) => item.returnId)),
        organizationId,
      },
    });
    const byId = new Map(returns.map((r) => [r.id, r]));

    const prepared: Array<{
      returnId: string;
      action: 'FULFILL' | 'CREDIT';
      amount: number;
      replacementItems?: InventoryReturnItem[];
    }> = [];

    for (const item of unique) {
      const inventoryReturn = byId.get(item.returnId);
      if (!inventoryReturn) {
        throw new NotFoundException('Return not found');
      }

      if (
        supplierId &&
        inventoryReturn.supplierId &&
        inventoryReturn.supplierId !== supplierId
      ) {
        throw new BadRequestException(
          `Return for ${inventoryReturn.supplier} cannot be applied to a delivery from a different supplier.`,
        );
      }

      const resolvedByThisDelivery =
        inventoryReturn.resolvedDeliveryId === currentDeliveryId;
      if (
        inventoryReturn.status === 'RESOLVED' &&
        !resolvedByThisDelivery
      ) {
        throw new BadRequestException(
          `Return of ${inventoryReturn.returnedItems.map((i) => i.productName).join(', ') || 'items'} is already resolved.`,
        );
      }

      const replacementItems =
        item.action === 'FULFILL'
          ? this.normalizeItems(
              item.replacementItems && item.replacementItems.length > 0
                ? item.replacementItems
                : inventoryReturn.returnedItems,
            )
          : undefined;

      if (item.action === 'FULFILL' && (!replacementItems || replacementItems.length === 0)) {
        throw new BadRequestException(
          'Fulfilling a return requires at least one replacement item.',
        );
      }

      prepared.push({
        returnId: inventoryReturn.id,
        action: item.action,
        amount: Number(inventoryReturn.returnedTotalCost || 0),
        replacementItems,
      });
    }

    return prepared;
  }

  /**
   * Applies (or rolls back) the returns attached to a delivery. Called
   * when a delivery is received, cancelled, edited, or deleted so stock
   * and return status stay in sync with the delivery.
   */
  async syncDeliveryResolutions(
    organizationId: string,
    deliveryId: string,
    resolutions: Array<{
      returnId: string;
      action: 'FULFILL' | 'CREDIT';
      replacementItems?: InventoryReturnItem[];
    }>,
    apply: boolean,
    manager?: EntityManager,
  ): Promise<void> {
    await this.inTransaction(manager, async (tx) => {
      const returns = tx.getRepository(InventoryReturn);
      const previouslyLinked = await returns.find({
        where: { organizationId, resolvedDeliveryId: deliveryId },
      });
      const requestedIds = new Set(resolutions.map((r) => r.returnId));

      for (const prev of previouslyLinked) {
        if (requestedIds.has(prev.id)) continue;
        if (prev.status === 'RESOLVED') {
          await this.reopen(prev.id, organizationId, tx);
        } else if (prev.resolvedDeliveryId === deliveryId) {
          prev.resolvedDeliveryId = null;
          await tx.save(prev);
        }
      }

      for (const resolution of resolutions) {
        const inventoryReturn = await this.lockReturn(
          tx,
          resolution.returnId,
          organizationId,
        );

        if (!apply) {
          if (
            inventoryReturn.status === 'RESOLVED' &&
            inventoryReturn.resolvedDeliveryId === deliveryId
          ) {
            await this.reopen(inventoryReturn.id, organizationId, tx);
          }
          continue;
        }

        const expectedType =
          resolution.action === 'CREDIT' ? 'CREDIT' : 'FULFILL';

        if (inventoryReturn.status === 'RESOLVED') {
          const sameFulfillItems =
            expectedType === 'FULFILL' &&
            this.sameReplacementItems(
              inventoryReturn.replacementItems || [],
              resolution.replacementItems || [],
            );
          if (
            inventoryReturn.resolvedDeliveryId === deliveryId &&
            inventoryReturn.resolutionType === expectedType &&
            (expectedType === 'CREDIT' || sameFulfillItems)
          ) {
            continue;
          }
          if (inventoryReturn.resolvedDeliveryId === deliveryId) {
            await this.reopen(inventoryReturn.id, organizationId, tx);
          } else {
            throw new BadRequestException(
              'This return is already resolved and cannot be applied to this delivery.',
            );
          }
        }

        const fresh = await this.findOne(resolution.returnId, organizationId, tx);
        if (resolution.action === 'CREDIT') {
          await this.markResolved(fresh, {
            resolutionType: 'CREDIT',
            replacementItems: [],
            resolvedDeliveryId: deliveryId,
            addReplacementStock: false,
            manager: tx,
          });
        } else {
          const replacementItems = this.normalizeItems(
            resolution.replacementItems && resolution.replacementItems.length > 0
              ? resolution.replacementItems
              : fresh.returnedItems,
          );
          await this.markResolved(fresh, {
            resolutionType: 'FULFILL',
            replacementItems,
            resolvedDeliveryId: deliveryId,
            addReplacementStock: true,
            manager: tx,
          });
        }
      }
    });
  }

  async unlinkDeliveryResolutions(
    organizationId: string,
    deliveryId: string,
    manager?: EntityManager,
  ): Promise<void> {
    await this.syncDeliveryResolutions(
      organizationId,
      deliveryId,
      [],
      false,
      manager,
    );
  }

  private async markResolved(
    inventoryReturn: InventoryReturn,
    options: {
      resolutionType: 'REPLACEMENT' | 'FULFILL' | 'CREDIT';
      replacementItems: InventoryReturnItem[];
      resolvedDeliveryId: string | null;
      addReplacementStock: boolean;
      manager?: EntityManager;
    },
  ): Promise<InventoryReturn> {
    return this.inTransaction(options.manager, async (tx) => {
      inventoryReturn.replacementItems = options.replacementItems;
      inventoryReturn.replacementTotalCost = this.sumTotalCost(
        options.replacementItems,
      );
      inventoryReturn.status = 'RESOLVED';
      inventoryReturn.resolutionType = options.resolutionType;
      inventoryReturn.resolvedDeliveryId = options.resolvedDeliveryId;
      inventoryReturn.resolvedAt = new Date();

      await this.moveStock(
        tx,
        inventoryReturn,
        'stockAdded',
        [],
        options.addReplacementStock ? options.replacementItems : [],
      );
      return tx.save(inventoryReturn);
    });
  }

  private sameReplacementItems(
    left: InventoryReturnItem[],
    right: InventoryReturnItem[],
  ) {
    const key = (items: InventoryReturnItem[]) =>
      items
        .map(
          (item) =>
            `${item.productId}:${item.quantity}:${Number(item.unitCost)}`,
        )
        .sort()
        .join('|');
    return key(left) === key(right);
  }

  private dedupeRequestedResolutions(
    requested: Array<{
      returnId: string;
      action: string;
      replacementItems?: Array<{
        productId: string;
        productName: string;
        productSku?: string;
        quantity: number;
        unitCost: number;
        totalCost?: number;
      }>;
    }>,
  ): Array<{
    returnId: string;
    action: 'FULFILL' | 'CREDIT';
    replacementItems?: Array<{
      productId: string;
      productName: string;
      productSku?: string;
      quantity: number;
      unitCost: number;
      totalCost?: number;
    }>;
  }> {
    const seen = new Set<string>();
    const unique: Array<{
      returnId: string;
      action: 'FULFILL' | 'CREDIT';
      replacementItems?: Array<{
        productId: string;
        productName: string;
        productSku?: string;
        quantity: number;
        unitCost: number;
        totalCost?: number;
      }>;
    }> = [];

    for (const item of requested || []) {
      if (!item?.returnId || seen.has(item.returnId)) continue;
      if (item.action !== 'FULFILL' && item.action !== 'CREDIT') {
        throw new BadRequestException(
          'Return resolution must be FULFILL or CREDIT.',
        );
      }
      seen.add(item.returnId);
      unique.push({
        returnId: item.returnId,
        action: item.action,
        replacementItems: item.replacementItems,
      });
    }

    return unique;
  }

  async archive(
    id: string,
    organizationId: string,
    user: { id?: string; userId?: string; name?: string; email?: string },
  ) {
    await this.inTransaction(undefined, async (tx) => {
      const inventoryReturn = await this.lockReturn(tx, id, organizationId);
      if (inventoryReturn.deletedAt) {
        throw new BadRequestException('Return is already archived');
      }

      inventoryReturn.deletedAt = new Date();
      inventoryReturn.deletedByUserId = user.id || user.userId || null;
      inventoryReturn.deletedByName = user.name || user.email || 'Unknown user';
      await tx.save(inventoryReturn);
    });
    return { message: 'Return archived' };
  }

  async restore(id: string, organizationId: string) {
    return this.inTransaction(undefined, async (tx) => {
      const inventoryReturn = await this.lockReturn(tx, id, organizationId);
      if (!inventoryReturn.deletedAt) {
        throw new BadRequestException('Return is not archived');
      }

      inventoryReturn.deletedAt = null;
      inventoryReturn.deletedByUserId = null;
      inventoryReturn.deletedByName = null;
      return tx.save(inventoryReturn);
    });
  }

  async delete(id: string, organizationId: string) {
    const inventoryReturn = await this.findOne(id, organizationId);
    if (!inventoryReturn.deletedAt) {
      throw new BadRequestException(
        'Archive the return before permanently deleting it',
      );
    }

    await this.inTransaction(undefined, async (tx) => {
      const locked = await tx.findOne(InventoryReturn, {
        where: { id, organizationId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) {
        throw new NotFoundException('Return not found');
      }
      if (!locked.deletedAt) {
        throw new BadRequestException(
          'Archive the return before permanently deleting it',
        );
      }

      // Deleting a return should leave stock exactly as if it never existed:
      // give back whatever was deducted for the returned items, and reverse
      // any replacement stock that was added if it had been resolved.
      const returnedItems = locked.returnedItems || [];
      const replacementItems =
        locked.status === 'RESOLVED' ? locked.replacementItems || [] : [];
      await lockProducts(
        tx,
        [...returnedItems, ...replacementItems].map((item) => item.productId),
        organizationId,
      );
      await this.moveStock(tx, locked, 'stockTaken', returnedItems, []);
      await this.moveStock(tx, locked, 'stockAdded', replacementItems, []);

      await tx.remove(locked);
    });
    return { message: 'Return deleted successfully' };
  }

  async getStats(
    organizationId: string,
    filters?: { startDate?: string; endDate?: string },
  ) {
    const queryBuilder = this.returnRepository
      .createQueryBuilder('inventoryReturn')
      .where('inventoryReturn.organizationId = :organizationId', {
        organizationId,
      })
      .andWhere('inventoryReturn.deletedAt IS NULL');

    if (filters?.startDate && filters?.endDate) {
      queryBuilder.andWhere(
        'inventoryReturn.createdAt BETWEEN :startDate AND :endDate',
        {
          startDate: filters.startDate,
          endDate: filters.endDate,
        },
      );
    }

    const returns = await queryBuilder.getMany();

    const notResolved = returns.filter((r) => r.status === 'NOT_RESOLVED');
    const resolved = returns.filter((r) => r.status === 'RESOLVED');

    const totalReturnedCost = returns.reduce(
      (sum, r) => sum + Number(r.returnedTotalCost || 0),
      0,
    );
    const totalReplacementCost = resolved.reduce(
      (sum, r) => sum + Number(r.replacementTotalCost || 0),
      0,
    );

    return {
      totalReturns: returns.length,
      notResolvedCount: notResolved.length,
      resolvedCount: resolved.length,
      totalReturnedCost,
      totalReplacementCost,
    };
  }

  async annotateDeletedProducts(records: InventoryReturn[]) {
    const ids = new Set<string>();
    for (const record of records) {
      for (const item of record.returnedItems || []) {
        if (item?.productId) ids.add(item.productId);
      }
      for (const item of record.replacementItems || []) {
        if (item?.productId) ids.add(item.productId);
      }
    }
    if (ids.size === 0) return records;

    const archivedRows = await this.productRepository
      .createQueryBuilder('product')
      .select('product.id')
      .where('product.id IN (:...ids)', { ids: [...ids] })
      .andWhere('product.deletedAt IS NOT NULL')
      .getMany();
    const deletedIds = new Set(archivedRows.map((product) => product.id));

    for (const record of records) {
      record.returnedItems = (record.returnedItems || []).map((item) => ({
        ...item,
        productDeleted: deletedIds.has(item.productId),
      }));
      if (record.replacementItems) {
        record.replacementItems = record.replacementItems.map((item) => ({
          ...item,
          productDeleted: deletedIds.has(item.productId),
        }));
      }
    }
    return records;
  }

  private ensureNotArchived(inventoryReturn: InventoryReturn) {
    if (inventoryReturn.deletedAt) {
      throw new BadRequestException(
        'Archived returns cannot be changed. Restore the return first.',
      );
    }
  }

  /**
   * Stores the same whole units that stock will move. A fractional quantity
   * is rounded (1.6 becomes 2) and the line total is recomputed from that,
   * so the return record cannot say 1.6 while stock moved by 2.
   */
  private normalizeItems(items: ReturnItemDto[]): InventoryReturnItem[] {
    return items.map((item) => {
      const quantity = toStockUnits(item.quantity);
      if (quantity < 1) {
        throw new BadRequestException(
          `${item.productName || 'A return item'} quantity must be at least 1 unit`,
        );
      }
      return {
        productId: item.productId,
        productName: item.productName,
        productSku: item.productSku,
        quantity,
        unitCost: item.unitCost,
        totalCost: Math.round(quantity * item.unitCost * 100) / 100,
      };
    });
  }

  private sumTotalCost(items: InventoryReturnItem[]): number {
    return (
      Math.round(items.reduce((sum, i) => sum + i.totalCost, 0) * 100) / 100
    );
  }

  /**
   * Moves stock for the returned items (`stockTaken`) or their replacements
   * (`stockAdded`) as they change from `before` to `after`, and records on the
   * return what really moved. The caller saves the return.
   */
  private async moveStock(
    manager: EntityManager,
    record: InventoryReturn,
    field: 'stockTaken' | 'stockAdded',
    before: InventoryReturnItem[],
    after: InventoryReturnItem[],
  ) {
    const moves =
      record[field] ??
      (await movesBeforeRecorded(manager, before, {
        table: 'inventory_returns',
        id: record.id,
        at: field === 'stockAdded' ? record.resolvedAt : null,
      }));
    record[field] = await moveRecordedStock(manager, record.organizationId, {
      direction: field === 'stockTaken' ? -1 : 1,
      before,
      after,
      moves,
    });
  }

  private inTransaction<T>(
    manager: EntityManager | undefined,
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    if (manager) return work(manager);
    return this.returnRepository.manager.transaction((tx) =>
      batchStockMoves(tx, () => work(tx)),
    );
  }
}
