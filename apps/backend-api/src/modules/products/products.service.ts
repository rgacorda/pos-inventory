import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository, QueryFailedError } from 'typeorm';
import { ProductEntity } from '../../entities/product.entity';
import { InventoryVarianceCount } from '../../entities/inventory-variance-count.entity';
import { Supplier } from '../../entities/supplier.entity';
import { CreateProductDto, ExpectedPricingDto, UpdateProductDto } from './dto';
import { UserRole } from '@pos/shared-types';
import {
  applyMarkup,
  bundleLabel,
  pricingProblem,
  roundMoney,
  tierPricingFromProduct,
} from '@pos/shared-utils';
import { requireOrganizationId } from '../../common/organization-scope';
import { recordPriceChanges } from '../../common/price-history';
import { preparePromo, promoIsOver } from '../../common/promo';
import { lockProduct } from '../../common/sale-stock';

@Injectable()
export class ProductsService {
  constructor(
    @InjectRepository(ProductEntity)
    private productsRepository: Repository<ProductEntity>,
  ) {}

  private computePackPrices(dto: Partial<CreateProductDto> | ProductEntity): void {
    const cost = Number(dto.cost) || 0;

    if (!dto.packQuantity) {
      // Use null (not undefined) so an update actually clears the column.
      dto.packPrice = null as any;
    } else if (dto.packPrice != null && Number(dto.packPrice) > 0) {
      dto.packPrice = roundMoney(Number(dto.packPrice));
    } else {
      const computed = applyMarkup(
        cost * Number(dto.packQuantity),
        dto.packMarkupPercentage,
        dto.packMarkupFixed,
      );
      dto.packPrice = computed > 0 ? computed : (null as any);
    }

    if (!dto.halfPackQuantity) {
      dto.halfPackPrice = null as any;
    } else if (dto.halfPackPrice != null && Number(dto.halfPackPrice) > 0) {
      dto.halfPackPrice = roundMoney(Number(dto.halfPackPrice));
    } else {
      const computed = applyMarkup(
        cost * Number(dto.halfPackQuantity),
        dto.halfPackMarkupPercentage,
        dto.halfPackMarkupFixed,
      );
      dto.halfPackPrice = computed > 0 ? computed : (null as any);
    }

    // The column is never null, and the sizes are kept smallest first.
    dto.bundles = (dto.bundles ?? [])
      .map(({ quantity, price, markupPercentage, markupFixed }) => ({
        quantity,
        price,
        markupPercentage: markupPercentage ?? null,
        markupFixed: markupFixed ?? null,
      }))
      .sort((a, b) => a.quantity - b.quantity);
  }

  async create(createProductDto: CreateProductDto, requestingUser: any) {
    const { sku } = createProductDto;
    createProductDto.organizationId = requireOrganizationId(requestingUser);

    // Check if SKU already exists in this organization
    const existing = await this.productsRepository.findOne({
      where: {
        sku,
        organizationId: createProductDto.organizationId,
      },
    });

    if (existing) {
      throw new ConflictException(this.skuConflictMessage(existing));
    }

    if (createProductDto.infiniteStock) {
      this.assertAdmin(requestingUser);
      createProductDto.stockQuantity = createProductDto.stockQuantity ?? 0;
    }

    this.computePackPrices(createProductDto);
    this.assertSellable(createProductDto);

    const product = this.productsRepository.create(createProductDto);
    preparePromo(product);
    return this.productsRepository.save(product);
  }

  async findAll(
    requestingUser: any,
    filters?: { supplierId?: string; archived?: boolean },
  ) {
    if (filters?.archived) {
      this.assertAdmin(requestingUser);
    }

    const query = this.productsRepository
      .createQueryBuilder('product')
      // Only pull the supplier's name (never website credentials/notes).
      .leftJoin('product.supplier', 'supplier')
      .addSelect(['supplier.id', 'supplier.name']);

    query.where('product.organizationId = :orgId', {
      orgId: requireOrganizationId(requestingUser),
    });

    query.andWhere(
      filters?.archived
        ? 'product.deletedAt IS NOT NULL'
        : 'product.deletedAt IS NULL',
    );

    if (filters?.supplierId) {
      query.andWhere('product.supplierId = :supplierId', {
        supplierId: filters.supplierId,
      });
    }

    return query.orderBy('product.name', 'ASC').getMany();
  }

  async findOne(id: string, requestingUser: any) {
    const product = await this.productsRepository
      .createQueryBuilder('product')
      .leftJoin('product.supplier', 'supplier')
      .addSelect(['supplier.id', 'supplier.name'])
      .where('product.id = :id', { id })
      .getOne();

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    if (product.organizationId !== requireOrganizationId(requestingUser)) {
      throw new ForbiddenException('Access denied');
    }

    return product;
  }

  async update(
    id: string,
    updateProductDto: UpdateProductDto,
    requestingUser: any,
  ) {
    const product = await this.findOne(id, requestingUser);

    // Check if new SKU conflicts
    if (updateProductDto.sku && updateProductDto.sku !== product.sku) {
      const existing = await this.productsRepository.findOne({
        where: {
          sku: updateProductDto.sku,
          organizationId: product.organizationId,
        },
      });

      if (existing) {
        throw new ConflictException(this.skuConflictMessage(existing));
      }
    }

    // Product edits update name, price, and the other fields. They never
    // write stockQuantity. A number sent with the form is the quantity from
    // when the dialog opened, and storing it would erase sales and deliveries.
    delete updateProductDto.stockQuantity;
    delete (updateProductDto as any).editHistory;
    const { expected, ...sent } = updateProductDto;
    // Fields left out of the request arrive as undefined. Assigning those
    // would clear the supplier and pack prices of a partial edit.
    const fields = Object.fromEntries(
      Object.entries(sent).filter(([, value]) => value !== undefined),
    ) as typeof sent;
    const supplierBefore = product.supplier?.name || null;

    await this.changeLocked(product, async (locked, manager) => {
      if (locked.deletedAt) {
        throw new BadRequestException(
          'Archived products cannot be edited. Restore the product first.',
        );
      }
      if (
        fields.infiniteStock !== undefined &&
        Boolean(fields.infiniteStock) !== Boolean(locked.infiniteStock)
      ) {
        this.assertAdmin(requestingUser);
      }
      this.assertPricingUnchanged(locked, expected);

      const before = {
        ...this.snapshotProduct(locked),
        supplierName:
          locked.supplierId === product.supplierId
            ? supplierBefore
            : await this.supplierName(locked.supplierId, locked.organizationId),
      };
      Object.assign(locked, fields);
      if (Object.prototype.hasOwnProperty.call(fields, 'supplierId')) {
        locked.supplierId = fields.supplierId || null;
      }

      this.computePackPrices(locked);
      this.assertSellable(locked);
      preparePromo(locked, before.promoEndsOn);
      await this.recordProductEdits(locked, before, requestingUser);
      await recordPriceChanges(manager, before, locked, {
        method: 'PRODUCT_FORM',
        actor: requestingUser,
      });
      if (locked.infiniteStock && !before.infiniteStock) {
        await manager.delete(InventoryVarianceCount, {
          productId: locked.id,
          status: 'PENDING',
        });
      }
    });
    // Reload with the supplier join so the response matches what was saved.
    return this.findOne(id, requestingUser);
  }

  async dismissEdits(id: string, requestingUser: any) {
    this.assertAdmin(requestingUser);
    const product = await this.findOne(id, requestingUser);
    await this.changeLocked(product, (locked) => {
      const history = locked.editHistory || [];
      if (history.length === 0) return;
      const latest = history.reduce(
        (max, entry) => (entry.editedAt > max ? entry.editedAt : max),
        history[0].editedAt,
      );
      // A second past the latest edit, so timestamp rounding cannot leave
      // that edit visible. A later save is still newer than this.
      locked.editHistoryDismissedAt = new Date(
        new Date(latest).getTime() + 1000,
      );
    });
    return this.findOne(id, requestingUser);
  }

  async archive(id: string, requestingUser: any) {
    this.assertAdmin(requestingUser);
    const product = await this.findOne(id, requestingUser);
    await this.changeLocked(product, async (locked, manager) => {
      if (locked.deletedAt) {
        throw new BadRequestException('Product is already archived');
      }
      this.stampArchived(locked, requestingUser);
      await manager.delete(InventoryVarianceCount, {
        productId: locked.id,
        status: 'PENDING',
      });
    });
  }

  async restore(id: string, requestingUser: any) {
    this.assertAdmin(requestingUser);
    const product = await this.findOne(id, requestingUser);
    await this.changeLocked(product, (locked) => {
      if (!locked.deletedAt) {
        throw new BadRequestException('Product is not archived');
      }
      locked.deletedAt = null;
      locked.deletedByUserId = null;
      locked.deletedByName = null;
      // With a last day in the past it would be archived again at once.
      if (promoIsOver(locked.promoEndsOn)) {
        locked.promoEndsOn = null;
        if (locked.infiniteStock) locked.isPromo = false;
      }
    });
    return this.findOne(id, requestingUser);
  }

  async remove(id: string, requestingUser: any) {
    this.assertAdmin(requestingUser);

    const product = await this.findOne(id, requestingUser);

    if (!product.deletedAt) {
      throw new BadRequestException(
        'Archive the product before permanently deleting it',
      );
    }

    delete (product as any).supplier;

    try {
      await this.productsRepository.remove(product);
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
            'Cannot delete product as it is being used in orders, inventory transactions, or other records. Please remove all related records first.',
          );
        }
      }
      throw error;
    }
  }

  async findByOrganization(organizationId: string) {
    return this.productsRepository.find({
      where: { organizationId },
      order: { name: 'ASC' },
    });
  }

  async findByBarcode(barcode: string, requestingUser: any) {
    const query = this.productsRepository
      .createQueryBuilder('product')
      .where('product.barcode = :barcode', { barcode });

    query.andWhere('product.organizationId = :orgId', {
      orgId: requireOrganizationId(requestingUser),
    });

    query.andWhere('product.deletedAt IS NULL');

    // Order by stock quantity DESC (products with stock first), then by name
    return query
      .orderBy('product.infiniteStock', 'DESC')
      .addOrderBy('product.stockQuantity', 'DESC')
      .addOrderBy('product.name', 'ASC')
      .getMany();
  }

  /**
   * Changes the product while it is locked, starting from what is in the
   * database at that moment. Saving a copy read earlier would put back the
   * stock, cost, and prices from before a sale or a delivery.
   */
  private async changeLocked(
    product: ProductEntity,
    change: (
      locked: ProductEntity,
      manager: EntityManager,
    ) => void | Promise<void>,
  ) {
    await this.productsRepository.manager.transaction(async (manager) => {
      const locked = await lockProduct(
        manager,
        product.id,
        product.organizationId,
      );
      if (!locked) {
        throw new NotFoundException('Product not found');
      }
      await change(locked, manager);
      await manager.save(locked);
    });
  }

  private assertPricingUnchanged(
    product: ProductEntity,
    expected?: ExpectedPricingDto,
  ) {
    if (!expected) return;
    const fields = {
      cost: 'cost',
      price: 'unit price',
      packPrice: 'pack price',
      halfPackPrice: 'half-pack price',
    } as const;
    for (const key of Object.keys(fields) as Array<keyof typeof fields>) {
      if (expected[key] === undefined) continue;
      if ((Number(product[key]) || 0) !== (Number(expected[key]) || 0)) {
        throw new ConflictException(
          `The ${fields[key]} of ${product.name} is now ${this.displayMoney(product[key])}. It changed while this form was open. Close the form, refresh, and edit it again.`,
        );
      }
    }
    const prices = (bundles?: Array<{ quantity: number; price: number }>) =>
      (bundles ?? [])
        .map(({ quantity, price }) => `${quantity}:${Number(price)}`)
        .sort()
        .join();
    if (expected.bundles && prices(expected.bundles) !== prices(product.bundles)) {
      throw new ConflictException(
        `The bundles of ${product.name} changed while this form was open. Close the form, refresh, and edit it again.`,
      );
    }
  }

  private snapshotProduct(product: ProductEntity) {
    return {
      name: product.name,
      sku: product.sku,
      category: product.category,
      barcode: product.barcode,
      status: product.status,
      cost: product.cost,
      price: product.price,
      stockQuantity: product.stockQuantity,
      infiniteStock: Boolean(product.infiniteStock),
      isPromo: Boolean(product.isPromo),
      promoEndsOn: product.promoEndsOn ?? null,
      packQuantity: product.packQuantity,
      packPrice: product.packPrice,
      packMarkupPercentage: product.packMarkupPercentage,
      packMarkupFixed: product.packMarkupFixed,
      halfPackQuantity: product.halfPackQuantity,
      halfPackPrice: product.halfPackPrice,
      halfPackMarkupPercentage: product.halfPackMarkupPercentage,
      halfPackMarkupFixed: product.halfPackMarkupFixed,
      bundles: product.bundles,
      markupPercentage: product.markupPercentage,
      markupFixed: product.markupFixed,
      supplierId: product.supplierId,
      supplierName: product.supplier?.name || null,
    };
  }

  private async recordProductEdits(
    product: ProductEntity,
    before: ReturnType<ProductsService['snapshotProduct']>,
    user?: { id?: string; userId?: string; name?: string; email?: string },
  ) {
    const supplierName =
      product.supplierId === before.supplierId
        ? before.supplierName
        : await this.supplierName(product.supplierId, product.organizationId);

    const changes: Array<{ label: string; from: string; to: string }> = [];
    const track = (
      label: string,
      from: string,
      to: string,
    ) => {
      if (from !== to) changes.push({ label, from, to });
    };

    track('Name', this.displayText(before.name), this.displayText(product.name));
    track('SKU', this.displayText(before.sku), this.displayText(product.sku));
    track('Category', this.displayText(before.category), this.displayText(product.category));
    track('Barcode', this.displayText(before.barcode), this.displayText(product.barcode));
    track('Status', this.displayText(before.status), this.displayText(product.status));
    track('Supplier', this.displayText(before.supplierName), this.displayText(supplierName));
    track('Cost', this.displayMoney(before.cost), this.displayMoney(product.cost));
    track('Markup %', this.displayPercent(before.markupPercentage), this.displayPercent(product.markupPercentage));
    track('Fixed markup', this.displayMoney(before.markupFixed), this.displayMoney(product.markupFixed));
    track('Selling price', this.displayMoney(before.price), this.displayMoney(product.price));
    track(
      'Stock',
      before.infiniteStock ? 'Unlimited' : this.displayInt(before.stockQuantity),
      product.infiniteStock ? 'Unlimited' : this.displayInt(product.stockQuantity),
    );
    track('Promo', this.displayPromo(before), this.displayPromo(product));
    track('Pack quantity', this.displayInt(before.packQuantity), this.displayInt(product.packQuantity));
    track('Pack markup %', this.displayPercent(before.packMarkupPercentage), this.displayPercent(product.packMarkupPercentage));
    track('Pack fixed markup', this.displayMoney(before.packMarkupFixed), this.displayMoney(product.packMarkupFixed));
    track('Pack price', this.displayMoney(before.packPrice), this.displayMoney(product.packPrice));
    track(
      'Half-pack quantity',
      this.displayInt(before.halfPackQuantity),
      this.displayInt(product.halfPackQuantity),
    );
    track(
      'Half-pack markup %',
      this.displayPercent(before.halfPackMarkupPercentage),
      this.displayPercent(product.halfPackMarkupPercentage),
    );
    track(
      'Half-pack fixed markup',
      this.displayMoney(before.halfPackMarkupFixed),
      this.displayMoney(product.halfPackMarkupFixed),
    );
    track(
      'Half-pack price',
      this.displayMoney(before.halfPackPrice),
      this.displayMoney(product.halfPackPrice),
    );
    for (const change of this.bundleChanges(before, product)) changes.push(change);

    if (changes.length === 0) return;

    product.editHistory = [
      ...(product.editHistory || []),
      {
        editedAt: new Date().toISOString(),
        editedByUserId: user?.id || user?.userId || null,
        editedByName: user?.name || user?.email || 'Unknown user',
        changes,
      },
    ];
  }

  /** One entry per thing that changed about a bundle, for the edit log. */
  private bundleChanges(
    before: Pick<ProductEntity, 'bundles'>,
    after: Pick<ProductEntity, 'bundles'>,
  ) {
    const sizes = new Set(
      [...before.bundles, ...after.bundles].map(({ quantity }) => quantity),
    );
    return [...sizes]
      .sort((a, b) => a - b)
      .flatMap((size) => {
        const from = before.bundles.find(({ quantity }) => quantity === size);
        const to = after.bundles.find(({ quantity }) => quantity === size);
        const label = bundleLabel(size);
        return [
          {
            label: `${label} markup %`,
            from: this.displayPercent(from?.markupPercentage),
            to: this.displayPercent(to?.markupPercentage),
          },
          {
            label: `${label} fixed markup`,
            from: this.displayMoney(from?.markupFixed),
            to: this.displayMoney(to?.markupFixed),
          },
          {
            label: `${label} price`,
            from: this.displayMoney(from?.price),
            to: this.displayMoney(to?.price),
          },
        ].filter((change) => change.from !== change.to);
      });
  }

  private async supplierName(id: string | null, organizationId: string) {
    if (!id) return null;
    const supplier = await this.productsRepository.manager.findOne(Supplier, {
      where: { id, organizationId },
      select: { id: true, name: true },
    });
    return supplier?.name || null;
  }

  private displayText(value: unknown) {
    if (value == null) return '—';
    const text = String(value).trim();
    return text || '—';
  }

  private displayMoney(value: unknown) {
    if (value == null || value === '') return '—';
    const amount = Number(value);
    if (!Number.isFinite(amount)) return '—';
    return `₱${amount.toFixed(2)}`;
  }

  private displayPercent(value: unknown) {
    if (value == null || value === '') return '—';
    const amount = Number(value);
    if (!Number.isFinite(amount)) return '—';
    return `${amount}%`;
  }

  private displayPromo(
    product: Pick<ProductEntity, 'isPromo' | 'promoEndsOn'>,
  ) {
    if (!product.isPromo) return 'No';
    if (!product.promoEndsOn) return 'Until sold out';
    const lastDay = new Date(product.promoEndsOn).toLocaleDateString('en-US', {
      dateStyle: 'medium',
      timeZone: 'UTC',
    });
    return `Until ${lastDay} or sold out`;
  }

  private displayInt(value: unknown) {
    if (value == null || value === '') return '—';
    const amount = Number(value);
    if (!Number.isFinite(amount)) return '—';
    return String(amount);
  }

  private assertAdmin(user: { role?: string }) {
    if (user?.role !== UserRole.ADMIN && user?.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only an admin can do that');
    }
  }

  private skuConflictMessage(existing: ProductEntity) {
    return existing.deletedAt
      ? 'This SKU belongs to an archived product. Restore it from Archive or choose another SKU.'
      : 'SKU already exists in this organization';
  }

  private stampArchived(
    record: { deletedAt: Date | null; deletedByUserId: string | null; deletedByName: string | null },
    user: { id?: string; userId?: string; name?: string; email?: string },
  ) {
    record.deletedAt = new Date();
    record.deletedByUserId = user.id || user.userId || null;
    record.deletedByName = user.name || user.email || 'Unknown user';
  }

  /**
   * Selling prices may match cost (zero profit) but cannot go below it, and
   * each bundle needs a size and a price of its own.
   */
  private assertSellable(
    product: Parameters<typeof tierPricingFromProduct>[0],
  ) {
    const message = pricingProblem(tierPricingFromProduct(product));
    if (message) {
      throw new BadRequestException(message);
    }
  }
}
