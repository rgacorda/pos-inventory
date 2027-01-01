import type { AdjustmentType, PriceFormatGroup } from '@pos/shared-utils';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

/**
 * One confirmed bulk price adjustment. The prices it changed are the
 * `price_changes` rows whose batchId is this id. Rows are only ever added.
 */
@Entity('price_adjustments')
@Index('IDX_price_adjustments_org_created', ['organizationId', 'createdAt'])
export class PriceAdjustmentEntity {
  /** Chosen by the page, so confirming twice applies it once. */
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'PK_price_adjustments',
  })
  id: string;

  @Column({ type: 'uuid' })
  organizationId: string;

  /** Null for products without a category. */
  @Column({ type: 'varchar', nullable: true })
  category: string | null;

  @Column({ type: 'varchar', length: 20 })
  type: AdjustmentType;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  value: number;

  @Column({ type: 'jsonb' })
  formats: PriceFormatGroup[];

  @Column({ type: 'int' })
  productCount: number;

  @Column({ type: 'int' })
  priceCount: number;

  /** Excluded products an admin chose to change anyway. */
  @Column({ type: 'jsonb', default: [] })
  overriddenProducts: Array<{ id: string; name: string }>;

  @Column({ type: 'text', nullable: true })
  note: string | null;

  @Column({ type: 'uuid', nullable: true })
  changedByUserId: string | null;

  @Column({ type: 'varchar' })
  changedByName: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
