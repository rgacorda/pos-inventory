import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import type { StockMoves } from '../common/moved-stock';

export interface InventoryReturnItem {
  productId: string;
  productName: string;
  productSku?: string;
  quantity: number;
  unitCost: number;
  totalCost: number;
  /** Present on read responses when the product has been archived. */
  productDeleted?: boolean;
}

@Entity('inventory_returns')
@Index(
  'UQ_inventory_returns_client_request',
  ['organizationId', 'clientRequestId'],
  { unique: true },
)
export class InventoryReturn {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  @Index()
  organizationId: string;

  /** Sent by the form, so submitting it twice saves one record. */
  @Column({ type: 'uuid', nullable: true })
  clientRequestId: string | null;

  @Column()
  supplier: string;

  @Column({ type: 'uuid', nullable: true })
  @Index()
  supplierId: string | null;

  @ManyToOne('Supplier', { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'supplierId' })
  supplierEntity: any;

  @Column({ type: 'uuid', nullable: true })
  @Index()
  deliveryId: string | null;

  @ManyToOne('InventoryDelivery', { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'deliveryId' })
  delivery: any;

  @Column({ type: 'varchar', length: 255, nullable: true })
  reason: string | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ type: 'varchar', length: 50, default: 'NOT_RESOLVED' })
  status: 'NOT_RESOLVED' | 'RESOLVED';

  /**
   * How the return was closed:
   * - REPLACEMENT: supplier sent replacement items (from the Returns tab)
   * - FULFILL: supplier replaced the items as part of a later delivery
   * - CREDIT: supplier did not replace; the returned cost was written off
   *   or deducted from a delivery invoice
   */
  @Column({ type: 'varchar', length: 50, nullable: true })
  resolutionType: 'REPLACEMENT' | 'FULFILL' | 'CREDIT' | null;

  /**
   * The delivery that fulfilled or credited this return, when resolution
   * happened from a delivery order rather than the Returns tab.
   */
  @Column({ type: 'uuid', nullable: true })
  @Index()
  resolvedDeliveryId: string | null;

  @Column({ type: 'jsonb', default: [] })
  returnedItems: InventoryReturnItem[];

  @Column({ type: 'jsonb', nullable: true })
  replacementItems: InventoryReturnItem[] | null;

  /**
   * What the returned items and their replacements did to stock, and when, so
   * undoing them leaves alone what never moved or was counted since. Null on
   * returns saved before these existed.
   */
  @Column({ type: 'jsonb', nullable: true })
  stockTaken: StockMoves | null;

  @Column({ type: 'jsonb', nullable: true })
  stockAdded: StockMoves | null;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  returnedTotalCost: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  replacementTotalCost: number | null;

  @Column({ type: 'timestamp', nullable: true })
  resolvedAt: Date | null;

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
