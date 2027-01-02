import { ProductStatus } from '@pos/shared-types';
import type { ProductBundle } from '@pos/shared-types';
import type { BulkPricingRule } from '@pos/shared-utils';
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  ManyToOne,
  JoinColumn,
  Unique,
  Check,
} from 'typeorm';

@Entity('products')
@Index('IDX_products_org_updated', ['organizationId', 'updatedAt'])
@Unique('UQ_products_organization_sku', ['organizationId', 'sku'])
@Check('CHK_products_stock_non_negative', '"stockQuantity" >= 0')
export class ProductEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  @Index()
  sku: string;

  @Column()
  name: string;

  @Column({ type: 'text', nullable: true })
  description: string;

  @Column({ nullable: true })
  category: string;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  price: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  packPrice: number;

  @Column({ type: 'int', nullable: true })
  packQuantity: number;

  @Column({ type: 'decimal', precision: 5, scale: 2, nullable: true })
  packMarkupPercentage: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  packMarkupFixed: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  halfPackPrice: number;

  @Column({ type: 'int', nullable: true })
  halfPackQuantity: number;

  @Column({ type: 'decimal', precision: 5, scale: 2, nullable: true })
  halfPackMarkupPercentage: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  halfPackMarkupFixed: number;

  /** Other sizes sold at their own price, such as by 8, smallest first. */
  @Column({ type: 'jsonb', default: [] })
  bundles: ProductBundle[];

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  cost: number;

  @Column({ type: 'decimal', precision: 5, scale: 2, nullable: true })
  markupPercentage: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  markupFixed: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true, default: 0 })
  addonPrice: number;

  @Column({ type: 'decimal', precision: 5, scale: 2, nullable: true })
  convenienceMarkupPercentage: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true, default: 0 })
  convenienceMarkup: number;

  @Column({ type: 'decimal', precision: 5, scale: 4, default: 0 })
  taxRate: number;

  @Column({ type: 'int', default: 0 })
  stockQuantity: number;

  /**
   * When true, quantity is not tracked. Sales, deliveries, returns, voids,
   * exchanges, and variance counts leave stockQuantity unchanged.
   */
  @Column({ type: 'boolean', default: false })
  infiniteStock: boolean;

  /**
   * A temporary product. It is archived by itself when its stock runs out or
   * its last day has passed, whichever is first. See common/promo.ts.
   */
  @Column({ type: 'boolean', default: false })
  isPromo: boolean;

  /** Last day of the promo in the store's time zone, as YYYY-MM-DD. */
  @Column({ type: 'date', nullable: true })
  promoEndsOn: string | null;

  @Column({ type: 'int', nullable: true })
  lowStockThreshold: number;

  @Column({ nullable: true })
  @Index() // Non-unique index for faster barcode lookups
  barcode: string;

  @Column({ nullable: true })
  imageUrl: string;

  @Column({ type: 'enum', enum: ProductStatus, default: ProductStatus.ACTIVE })
  status: ProductStatus;

  /** Whether category-wide price changes may touch this product. */
  @Column({ type: 'varchar', length: 10, default: 'INCLUDED' })
  bulkPricing: BulkPricingRule;

  // Organization relationship for multi-tenancy
  @Column()
  @Index()
  organizationId: string;

  @ManyToOne('OrganizationEntity', 'products')
  @JoinColumn({ name: 'organizationId' })
  organization: any;

  /**
   * Last known supplier for this product, set automatically whenever a
   * RECEIVED inventory delivery (linked to a supplier) includes this
   * product. Nullable since existing products predate this field.
   */
  @Column({ type: 'uuid', nullable: true })
  @Index()
  supplierId: string | null;

  @ManyToOne('Supplier', { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'supplierId' })
  supplier: any;

  /**
   * Append-only log of edits made from the product form. Creating a product
   * does not add an entry.
   */
  @Column({ type: 'jsonb', nullable: true })
  editHistory: Array<{
    editedAt: string;
    editedByUserId: string | null;
    editedByName: string;
    changes: Array<{ label: string; from: string; to: string }>;
  }> | null;

  /** Edits at or before this time are acknowledged and hidden from the Edited label. */
  @Column({ type: 'timestamp', nullable: true })
  editHistoryDismissedAt: Date | null;

  /** Set when an admin archives the product. Hidden from Products and the POS until restored. */
  @Column({ type: 'timestamp', nullable: true })
  deletedAt: Date | null;

  @Column({ type: 'uuid', nullable: true })
  deletedByUserId: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  deletedByName: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
