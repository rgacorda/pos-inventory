import type { PriceFormat } from '@pos/shared-utils';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export const PRICE_CHANGE_METHODS = [
  /** Price & Margin page. */
  'MANUAL',
  'PRODUCT_FORM',
  'DELIVERY',
  'RESTORE',
  /** Its batchId is the price adjustment. */
  'BULK',
] as const;
export type PriceChangeMethod = (typeof PRICE_CHANGE_METHODS)[number];

/**
 * One selling price that changed. Rows are only ever added. Names are copied
 * and there is no foreign key, so the history outlives the product. Margins
 * follow from the price and cost of each side, so they are not stored twice.
 */
@Entity('price_changes')
@Index('IDX_price_changes_org_created', ['organizationId', 'createdAt'])
@Index('IDX_price_changes_product_created', ['productId', 'createdAt'])
@Index('IDX_price_changes_batch', ['batchId'])
export class PriceChange {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_price_changes',
  })
  id: string;

  @Column({ type: 'uuid' })
  organizationId: string;

  @Column({ type: 'uuid' })
  productId: string;

  @Column({ type: 'varchar' })
  productName: string;

  @Column({ type: 'varchar', nullable: true })
  sku: string | null;

  @Column({ type: 'varchar', nullable: true })
  category: string | null;

  @Column({ type: 'varchar', length: 10 })
  format: PriceFormat;

  /** Pieces in the pack before and after. 0 when it was not sold that way. */
  @Column({ type: 'int' })
  previousQuantity: number;

  @Column({ type: 'int' })
  newQuantity: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  previousPrice: number | null;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  newPrice: number | null;

  /** Cost of the whole pack at the time. Null when the product had no cost. */
  @Column({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  previousCost: number | null;

  @Column({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  newCost: number | null;

  @Column({ type: 'varchar', length: 20 })
  method: PriceChangeMethod;

  @Column({ type: 'text', nullable: true })
  note: string | null;

  /** Shared by every price changed in the same save. */
  @Column({ type: 'uuid' })
  batchId: string;

  @Column({ type: 'uuid', nullable: true })
  deliveryId: string | null;

  /** The history row this one put back. */
  @Column({ type: 'uuid', nullable: true })
  restoredFromId: string | null;

  @Column({ type: 'uuid', nullable: true })
  changedByUserId: string | null;

  @Column({ type: 'varchar' })
  changedByName: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
