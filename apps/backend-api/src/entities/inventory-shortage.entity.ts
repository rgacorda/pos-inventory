import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

export const SHORTAGE_STATUSES = [
  'PENDING',
  'ACKNOWLEDGED',
  'RESOLVED',
  'DISMISSED',
] as const;
export type ShortageStatus = (typeof SHORTAGE_STATUSES)[number];

/** How a resolved shortage was settled. */
export type ShortageResolution =
  | 'VERIFIED'
  | 'DEDUCTED'
  | 'COUNTED'
  | 'SALE_REVERSED';

export interface ShortageActivity {
  at: string;
  userId: string | null;
  userName: string;
  action: string;
  note?: string;
  /**
   * Short units that a void or an exchange cancelled in this step. Below
   * zero when voiding an exchange made them short again.
   */
  cancelledUnits?: number;
}

/**
 * Units a sale took that the system did not have in stock. One row per
 * product per order. Product, terminal, and cashier names are copied so the
 * row still reads correctly after any of them is renamed or deleted.
 */
@Entity('inventory_shortages')
@Unique('UQ_inventory_shortages_order_product', ['orderId', 'productId'])
@Index('IDX_inventory_shortages_org_status', ['organizationId', 'status'])
@Index('IDX_inventory_shortages_org_sold', ['organizationId', 'soldAt'])
@Index('IDX_inventory_shortages_product', ['productId'])
export class InventoryShortage {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_inventory_shortages',
  })
  id: string;

  @Column({ type: 'uuid' })
  organizationId: string;

  @Column({ type: 'uuid' })
  orderId: string;

  @ManyToOne('OrderEntity', { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'orderId',
    foreignKeyConstraintName: 'FK_inventory_shortages_order',
  })
  order: any;

  @Column({ type: 'varchar' })
  orderNumber: string;

  @Column({ type: 'uuid' })
  productId: string;

  @Column({ type: 'varchar' })
  productName: string;

  @Column({ type: 'varchar', nullable: true })
  sku: string | null;

  @Column({ type: 'varchar', nullable: true })
  barcode: string | null;

  @Column({ type: 'varchar', nullable: true })
  terminalName: string | null;

  @Column({ type: 'varchar', nullable: true })
  location: string | null;

  @Column({ type: 'uuid', nullable: true })
  cashierId: string | null;

  @Column({ type: 'varchar', nullable: true })
  cashierName: string | null;

  /** When the register completed the sale. */
  @Column({ type: 'timestamp' })
  soldAt: Date;

  @Column({ type: 'int' })
  quantitySold: number;

  /** Stock when the sale reached the server, which is later for offline sales. */
  @Column({ type: 'int' })
  stockBefore: number;

  @Column({ type: 'int' })
  quantityDeducted: number;

  @Column({ type: 'int' })
  shortageQuantity: number;

  /**
   * Shortage units not yet accounted for. Falls when the goods come back, a
   * count is applied, or the row is resolved or dismissed.
   */
  @Column({ type: 'int' })
  openQuantity: number;

  @Column({ type: 'varchar', length: 20, default: 'PENDING' })
  status: ShortageStatus;

  @Column({ type: 'varchar', length: 20, nullable: true })
  resolution: ShortageResolution | null;

  /** Append-only log of status changes and notes. */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  activity: ShortageActivity[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
