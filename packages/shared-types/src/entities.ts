import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  ProductStatus,
  UserRole,
  SubscriptionPlan,
  SubscriptionStatus,
  PointTransactionType,
} from "./enums";

/**
 * Base entity with common fields
 */
export interface BaseEntity {
  id: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A number of pieces the store sells together at its own price, such as 8.
 * Comes on top of the pack and the half-pack.
 */
export interface ProductBundle {
  quantity: number;
  /** For all the pieces together. */
  price: number;
  markupPercentage?: number | null;
  markupFixed?: number | null;
}

/**
 * Product entity
 */
export interface Product extends BaseEntity {
  sku: string;
  name: string;
  description?: string;
  category?: string;
  price: number; // Per piece price
  packPrice?: number; // Computed: total sell price for a pack
  packQuantity?: number; // Number of items in a pack (e.g., 12 for dozen)
  packMarkupPercentage?: number;
  packMarkupFixed?: number;
  halfPackPrice?: number; // Computed: total sell price for a half-pack
  halfPackQuantity?: number;
  halfPackMarkupPercentage?: number;
  halfPackMarkupFixed?: number;
  bundles?: ProductBundle[];
  cost?: number;
  taxRate: number;
  addonPrice?: number; // Optional add-on fee (e.g., refrigeration)
  convenienceMarkupPercentage?: number; // Optional convenience markup percentage
  convenienceMarkup?: number; // Optional convenience markup fixed amount
  stockQuantity: number;
  /** When true, the product has no tracked quantity. */
  infiniteStock?: boolean;
  lowStockThreshold?: number;
  /** Sold for a while only, then archived by itself. */
  isPromo?: boolean;
  /** Last day of the promo, as YYYY-MM-DD. Without one it ends when sold out. */
  promoEndsOn?: string | null;
  barcode?: string;
  imageUrl?: string;
  status: ProductStatus;
}

/**
 * Order entity
 */
export interface Order extends BaseEntity {
  orderNumber: string;
  posLocalId: string; // Local ID from POS terminal for deduplication
  terminalId: string;
  cashierId: string;
  cashierName?: string;
  customerName?: string;
  customerAddress?: string;
  customerId?: string;         // FK to customers table
  pointsEarned?: number;       // Loyalty points earned on this order
  pointsRedeemed?: number;     // Loyalty points redeemed on this order
  subtotal: number;
  taxAmount: number;
  discountAmount: number;
  totalAmount: number;
  status: OrderStatus;
  completedAt?: Date;
  syncedAt?: Date;
  voidedBy?: string;
  voidedAt?: Date;
  exchangeRef?: string;        // order number of the original transaction being exchanged
  exchangedAt?: Date;
  returnedItems?: {            // products returned as part of an exchange
    productId: string;
    name?: string;
    sku?: string;
    quantity: number;
    unitPrice?: number;
    /** Unit cost copied from the original sale line. */
    unitCost?: number;
    total?: number;
  }[];
  items: OrderItem[];
}

/**
 * Customer entity
 */
export interface Customer extends BaseEntity {
  organizationId: string;
  name: string;
  phone: string;
  totalPoints: number;
  totalSpent: number;
}

/**
 * Customer point transaction entity
 */
export interface CustomerPointTransaction {
  id: string;
  customerId: string;
  orderId?: string;
  organizationId: string;
  type: PointTransactionType;
  points: number;
  description?: string;
  createdAt: Date;
}

/**
 * Order item entity
 */
export interface OrderItem {
  id: string;
  orderId: string;
  productId: string;
  sku: string;
  name: string;
  quantity: number;
  unitPrice: number;
  /** Unit cost captured when the line was rung. Absent on older sales. */
  unitCost?: number | null;
  taxRate: number;
  discountAmount: number;
  subtotal: number;
  total: number;
  /** Snapshot of pack pricing at sale time, used to count packs as 1 item. */
  packPrice?: number;
  packQuantity?: number;
  halfPackPrice?: number;
  halfPackQuantity?: number;
  bundles?: ProductBundle[];
  /** Price of one loose piece. unitPrice is the average of the whole line. */
  piecePrice?: number;
}

/**
 * Payment entity
 */
export interface Payment extends BaseEntity {
  paymentNumber: string;
  posLocalId: string; // Local ID from POS terminal for deduplication
  orderId: string;
  terminalId: string;
  method: PaymentMethod;
  amount: number;
  status: PaymentStatus;
  reference?: string;
  processedAt?: Date;
  syncedAt?: Date;
}

/**
 * Terminal entity
 */
export interface Terminal extends BaseEntity {
  terminalId: string;
  name: string;
  location?: string;
  lastSyncAt?: Date;
  isActive: boolean;
}

/**
 * User entity
 */
export interface User extends BaseEntity {
  email: string;
  name: string;
  role: UserRole;
  terminalId?: string;
  isActive: boolean;
}

/**
 * Inventory transaction entity
 */
export interface InventoryTransaction extends BaseEntity {
  productId: string;
  quantity: number;
  type: "IN" | "OUT" | "ADJUSTMENT";
  reason?: string;
  reference?: string;
  userId: string;
}

/**
 * Organization entity (Multi-tenant support)
 */
export interface Organization extends BaseEntity {
  name: string;
  slug: string;
  description?: string;
  logo?: string;
  address?: string;
  city?: string;
  state?: string;
  country?: string;
  postalCode?: string;
  phone?: string;
  email?: string;
  website?: string;
  taxId?: string;
  settings?: {
    currency?: string;
    timezone?: string;
    language?: string;
    taxRate?: number;
    features?: {
      inventory?: boolean;
      multipleTerminals?: boolean;
      reporting?: boolean;
      api?: boolean;
    };
  };
  isActive: boolean;
  subscription?: Subscription;
}

/**
 * Subscription entity
 */
export interface Subscription extends BaseEntity {
  organizationId: string;
  plan: SubscriptionPlan;
  status: SubscriptionStatus;
  monthlyPrice: number;
  billingCycle?: string;
  paymentMethod?: string;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  limits: {
    maxUsers: number;
    maxTerminals: number;
    maxProducts: number;
    maxTransactionsPerMonth: number;
    features: {
      multipleLocations: boolean;
      advancedReporting: boolean;
      apiAccess: boolean;
      prioritySupport: boolean;
    };
  };
  trialEndsAt?: Date;
  currentPeriodStart?: Date;
  currentPeriodEnd?: Date;
  cancelledAt?: Date;
}
