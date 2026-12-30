import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';

const PRIMARY_KEY = 'PK_product_duplicate_dismissals';

/**
 * Two products an admin said are not duplicates, so they are not listed again,
 * or the opposite with `keepTogether`. The lower id is always `productId`. Goes
 * away with either product.
 */
@Entity('product_duplicate_dismissals')
@Index('IDX_product_duplicate_dismissals_org', ['organizationId'])
export class ProductDuplicateDismissal {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: PRIMARY_KEY })
  productId: string;

  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: PRIMARY_KEY })
  otherProductId: string;

  @ManyToOne('ProductEntity', { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'productId',
    foreignKeyConstraintName: 'FK_product_duplicate_dismissals_product',
  })
  product: unknown;

  @ManyToOne('ProductEntity', { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'otherProductId',
    foreignKeyConstraintName: 'FK_product_duplicate_dismissals_other',
  })
  otherProduct: unknown;

  @Column({ type: 'uuid' })
  organizationId: string;

  /**
   * They stay listed together even when they do not look alike, because
   * somebody archived or edited one of their group and is not done with it.
   */
  @Column({ type: 'boolean', default: false })
  keepTogether: boolean;

  @Column({ type: 'uuid', nullable: true })
  dismissedByUserId: string | null;

  @Column({ type: 'varchar' })
  dismissedByName: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
