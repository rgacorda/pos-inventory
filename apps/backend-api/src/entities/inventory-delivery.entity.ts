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
import type { ProductBundle } from '@pos/shared-types';
import type { PricingSnapshot } from '../common/delivery-pricing';
import type { StockMoves } from '../common/moved-stock';

@Entity('inventory_deliveries')
@Index(
  'UQ_inventory_deliveries_client_request',
  ['organizationId', 'clientRequestId'],
  { unique: true },
)
export class InventoryDelivery {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  @Index()
  organizationId: string;

  /** Sent by the form, so submitting it twice saves one record. */
  @Column({ type: 'uuid', nullable: true })
  clientRequestId: string | null;

  /**
   * Denormalized supplier name, kept for backward compatibility with
   * deliveries created before the `suppliers` table was linked here.
   * For new deliveries this is auto-populated from `supplierId`'s
   * supplier record so existing display/search code keeps working.
   */
  @Column()
  supplier: string;

  /**
   * FK to `suppliers.id`. Nullable so legacy deliveries (free-text
   * `supplier` only) remain valid without a migration backfill.
   */
  @Column({ type: 'uuid', nullable: true })
  @Index()
  supplierId: string | null;

  @ManyToOne('Supplier', { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'supplierId' })
  supplierEntity: any;

  @Column({ type: 'timestamp' })
  deliveryDate: Date;

  /**
   * Final total after `discountAmount` has been subtracted from the sum of
   * `items[].totalCost`. This is what reports/stats read, so it always
   * reflects what was actually paid to the supplier.
   */
  @Column({ type: 'decimal', precision: 10, scale: 2 })
  totalCost: number;

  /**
   * Flat discount the supplier gave on this delivery (e.g. a promo or
   * loyalty discount), already subtracted out of `totalCost`. Kept
   * separately so it can be shown/audited on its own. Defaults to 0 for
   * deliveries created before this field existed.
   */
  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  discountAmount: number;

  /**
   * Sum of outstanding supplier returns credited against this invoice
   * (no product replacement). Subtracted from `totalCost` alongside
   * `discountAmount`. Fulfill-style resolutions do not contribute here
   * because they are an even exchange, not a price deduction.
   */
  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  returnCreditAmount: number;

  /**
   * Outstanding returns the user chose to close on this delivery.
   * Applied to the return records only once the delivery is RECEIVED.
   */
  @Column({ type: 'jsonb', nullable: true })
  returnResolutions: Array<{
    returnId: string;
    action: 'FULFILL' | 'CREDIT';
    amount: number;
    /**
     * Products the supplier sent as replacements when `action` is
     * FULFILL. May differ from the original returned items. Ignored
     * for CREDIT.
     */
    replacementItems?: Array<{
      productId: string;
      productName: string;
      productSku?: string;
      quantity: number;
      unitCost: number;
      totalCost: number;
    }>;
  }> | null;

  @Column({ type: 'jsonb', nullable: true })
  items: Array<{
    productId: string;
    productName: string;
    /** Total individual units received, regardless of how it was entered (unit/pack/half-pack). */
    quantity: number;
    /** Cost per individual unit. Always 0 when `isFree` is true. */
    unitCost: number;
    /** Line total cost. Always 0 when `isFree` is true so free items don't affect the delivery total. */
    totalCost: number;
    /** True when the supplier gave this item for free; stock is still updated but cost is excluded. */
    isFree?: boolean;
    /** When true, this line is a cost update. It changes the product cost only when this delivery is the newest received cost for that product. */
    updateProductCost?: boolean;
    /**
     * Manual selling-price overrides entered in the delivery's "Selling
     * Price & Potential Profit" section. Applied together with the cost
     * sync above (only once the delivery is RECEIVED) so a manual price
     * always wins over the markup-based auto-calculation, and nothing is
     * left half-applied if the delivery is never saved.
     */
    priceOverride?: number;
    packPriceOverride?: number | null;
    packQuantityOverride?: number | null;
    halfPackPriceOverride?: number | null;
    halfPackQuantityOverride?: number | null;
    /** Markup saved onto the product when this delivery is received. Null clears it. */
    markupPercentage?: number | null;
    markupFixed?: number | null;
    packMarkupPercentage?: number | null;
    packMarkupFixed?: number | null;
    halfPackMarkupPercentage?: number | null;
    halfPackMarkupFixed?: number | null;
    /** New prices and markups of bundles the product already has. */
    bundleOverrides?: ProductBundle[];
    /**
     * The product's sizes and prices when this line was saved on a delivery
     * that is not received yet, so receiving it later can tell what was edited
     * here from what was changed on the product since. Set by the server.
     */
    pricingWhenSaved?: PricingSnapshot;
    /** Present when the item was entered as packs/half-packs, for display/audit purposes only. */
    packInfo?: {
      type: 'PACK' | 'HALF_PACK';
      packs: number;
      unitsPerPack: number;
    };
    /** Set on read when this product has been archived. Not stored on write. */
    productDeleted?: boolean;
  }>;

  /**
   * What this delivery did to stock, and when, so undoing it leaves alone
   * what never reached stock or was counted since. Set by the server; null on
   * deliveries saved before it existed.
   */
  @Column({ type: 'jsonb', nullable: true })
  stockAdded: StockMoves | null;

  /**
   * Append-only log of item edits. Receiving a delivery without changing
   * its products does not add an entry.
   */
  @Column({ type: 'jsonb', nullable: true })
  editHistory: Array<{
    editedAt: string;
    editedByUserId: string | null;
    editedByName: string;
    added: Array<{ productId: string; productName: string; quantity: number }>;
    removed: Array<{ productId: string; productName: string; quantity: number }>;
    changed: Array<{
      productId: string;
      productName: string;
      previousQuantity: number;
      quantity: number;
    }>;
  }> | null;

  /** Edits at or before this time are acknowledged and hidden from the Edited label. */
  @Column({ type: 'timestamp', nullable: true })
  editHistoryDismissedAt: Date | null;

  @Column({ type: 'varchar', length: 50, default: 'RECEIVED' })
  status: 'PENDING' | 'RECEIVED' | 'CANCELLED';

  @Column({ type: 'text', nullable: true })
  notes: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  invoiceNumber: string;

  @Column({ type: 'text', nullable: true })
  receiptImageUrl: string;

  @Column({ type: 'timestamp', nullable: true })
  deletedAt: Date | null;

  @Column({ type: 'uuid', nullable: true })
  deletedByUserId: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  deletedByName: string | null;

  /**
   * Who recorded this delivery. Nullable so deliveries created before
   * this was tracked stay valid. Set by the server from the signed-in
   * user and never taken from the client.
   */
  @Column({ type: 'uuid', nullable: true })
  createdByUserId: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  createdByName: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
