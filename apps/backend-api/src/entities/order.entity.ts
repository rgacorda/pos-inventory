import { OrderStatus } from '@pos/shared-types';
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  OneToMany,
  Index,
  ManyToOne,
  JoinColumn,
  Unique,
} from 'typeorm';
import { OrderItemEntity } from './order-item.entity';

@Entity('orders')
@Unique('UQ_orders_organization_order_number', ['organizationId', 'orderNumber'])
export class OrderEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  @Index()
  orderNumber: string;

  @Column({ unique: true })
  @Index()
  posLocalId: string;

  @Column({ nullable: true })
  @Index()
  terminalId: string;

  @ManyToOne('TerminalEntity', 'orders')
  @JoinColumn({ name: 'terminalId' })
  terminal: any;

  @Column({ nullable: true })
  cashierId: string;

  /** Kept when the cashier account is deleted so sales history still shows who rang the order. */
  @Column({ nullable: true })
  cashierName: string;

  @ManyToOne('UserEntity', 'orders', { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'cashierId' })
  cashier: any;

  @Column({ nullable: true })
  customerName: string;

  @Column({ nullable: true })
  customerAddress: string;

  @Column({ nullable: true })
  @Index()
  customerId: string;

  @ManyToOne('CustomerEntity', { nullable: true })
  @JoinColumn({ name: 'customerId' })
  customer: any;

  @Column({ type: 'int', nullable: true })
  pointsEarned: number;

  @Column({ type: 'int', nullable: true })
  pointsRedeemed: number;

  // Organization relationship for multi-tenancy
  @Column()
  @Index()
  organizationId: string;

  @ManyToOne('OrganizationEntity', 'orders')
  @JoinColumn({ name: 'organizationId' })
  organization: any;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  subtotal: number;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  taxAmount: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  discountAmount: number;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  totalAmount: number;

  @Column({ type: 'enum', enum: OrderStatus, default: OrderStatus.PENDING })
  @Index()
  status: OrderStatus;

  @Column({ type: 'timestamp', nullable: true })
  completedAt: Date;

  /**
   * When the sale happened by the server's clock. completedAt is the
   * register's clock, which can be wrong. Null when that is not known.
   */
  @Column({ type: 'timestamptz', nullable: true })
  soldAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  syncedAt: Date;

  @Column({ nullable: true })
  voidedBy: string;

  @ManyToOne('UserEntity', { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'voidedBy' })
  voider: any;

  @Column({ type: 'timestamp', nullable: true })
  voidedAt: Date;

  @Column({ nullable: true })
  @Index()
  exchangeRef: string;

  @Column({ type: 'timestamp', nullable: true })
  exchangedAt: Date | null;

  @Column({ type: 'jsonb', nullable: true })
  returnedItems: {
    productId: string;
    name?: string;
    sku?: string;
    quantity: number;
    unitPrice?: number;
    /** Unit cost copied from the original sale line. */
    unitCost?: number;
    total?: number;
    /** On the original sale: the exchange these units came back with. */
    exchangePosLocalId?: string;
    /** On an exchange: units its upload put back into stock. */
    restocked?: number;
  }[] | null;

  @OneToMany(() => OrderItemEntity, (item) => item.order, { cascade: true })
  items: OrderItemEntity[];

  @OneToMany('PaymentEntity', 'order')
  payments: any[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
