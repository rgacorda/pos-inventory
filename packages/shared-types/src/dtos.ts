import { OrderStatus, PaymentMethod, PaymentStatus, SyncStatus } from "./enums";
import { ProductBundle } from "./entities";

/**
 * DTO for creating an order item
 */
export interface CreateOrderItemDto {
  productId: string;
  sku: string;
  name: string;
  quantity: number;
  unitPrice: number;
  /** Unit cost on the register at the moment the line was rung. */
  unitCost?: number;
  taxRate: number;
  discountAmount: number;
  /** Receipt line subtotal. Kept when pack pricing does not equal quantity × unit price. */
  subtotal?: number;
  /** Receipt line total, including that line's tax. */
  total?: number;
}

/**
 * DTO for creating an order
 */
export interface CreateOrderDto {
  posLocalId: string;
  /** Number printed on the receipt. The server keeps it so any register can find the sale. */
  orderNumber?: string;
  terminalId: string;
  cashierId: string;
  /** Snapshot from the POS. Kept when the cashier account no longer exists. */
  cashierName?: string;
  customerName?: string;
  customerAddress?: string;
  customerId?: string;       // loyalty customer ID
  pointsRedeemed?: number;   // points consumed on this order
  items: CreateOrderItemDto[];
  subtotal: number;
  taxAmount: number;
  discountAmount: number;
  totalAmount: number;
  completedAt: Date;
  exchangeRef?: string;
  // POS-local UUID of the original order. Stable across devices/sync, unlike
  // orderNumber, which the server replaces when another sale already has it.
  originalPosLocalId?: string;
  // Items being returned as part of an exchange (used to restore inventory
  // when the exchange notification wasn't already sent via /orders/{id}/exchange,
  // e.g. because the original order wasn't synced yet or the device was offline).
  returnedItems?: {
    productId: string;
    name?: string;
    sku?: string;
    quantity: number;
    unitPrice?: number;
    total?: number;
  }[];
}

/**
 * DTO for notifying the server that an order has been exchanged.
 * Sent to POST /orders/{serverId}/exchange after the new exchange
 * transaction is created locally.
 */
export interface ExchangeOrderDto {
  newOrderPosLocalId: string;
  returnedItems: {
    productId: string;
    name: string;
    sku?: string;
    quantity: number;
    unitPrice: number;
    total: number;
  }[];
  creditAmount: number;
  exchangedAt: Date;
}

/**
 * DTO for creating a payment
 */
export interface CreatePaymentDto {
  posLocalId: string;
  orderId: string;
  orderPosLocalId: string; // Reference to order's posLocalId
  terminalId: string;
  method: PaymentMethod;
  amount: number;
  reference?: string;
  processedAt: Date;
}

/**
 * DTO for sync request from POS
 */
export interface SyncRequestDto {
  terminalId: string;
  lastSyncAt?: Date;
  /** The register's clock when this was sent, so the server can correct it. */
  sentAt?: Date;
  orders: CreateOrderDto[];
  payments: CreatePaymentDto[];
}

/**
 * DTO for sync response to POS
 */
export interface SyncResponseDto {
  status: SyncStatus;
  syncedAt: Date;
  results: {
    orders: SyncResultDto[];
    payments: SyncResultDto[];
  };
  catalog?: ProductCatalogDto;
}

/**
 * DTO for individual sync result
 */
export interface SyncResultDto {
  posLocalId: string;
  status: "SUCCESS" | "DUPLICATE" | "ERROR";
  serverId?: string;
  message?: string;
}

/**
 * DTO for product catalog (cached on POS)
 */
export interface ProductCatalogDto {
  products: ProductDto[];
  lastUpdated: Date;
}

/**
 * One page of the POS catalog download.
 * The POS keeps its own cursor and only replaces products after every page arrives.
 */
export interface ProductCatalogPageDto {
  products: ProductDto[];
  removedIds: string[];
  nextCursor: string | null;
  total: number;
  /** Sum of tracked stock. Used to detect quantity changes that did not bump a cursor. */
  stockSum: number;
  asOf: string;
  unchanged?: boolean;
  /** The client's cursor is stale. This page is the start of a full download. */
  resync?: boolean;
}

/**
 * DTO for product
 */
export interface ProductDto {
  id: string;
  sku: string;
  name: string;
  description?: string;
  category?: string;
  price: number;
  cost?: number;
  packPrice?: number;
  packQuantity?: number;
  packMarkupPercentage?: number;
  packMarkupFixed?: number;
  halfPackPrice?: number;
  halfPackQuantity?: number;
  halfPackMarkupPercentage?: number;
  halfPackMarkupFixed?: number;
  bundles?: ProductBundle[];
  addonPrice?: number;
  convenienceMarkupPercentage?: number;
  convenienceMarkup?: number;
  taxRate: number;
  barcode?: string;
  imageUrl?: string;
  status: string;
  stockQuantity: number;
  /** When true, the product has no tracked quantity. */
  infiniteStock?: boolean;
  /** When a promo ends. Registers stop selling it then, also while offline. */
  promoEndsAt?: string;
}

/**
 * DTO for authentication
 */
export interface LoginDto {
  email: string;
  password: string;
  terminalId?: string;
}

/**
 * DTO for authentication response
 */
export interface AuthResponseDto {
  accessToken: string;
  user: {
    id: string;
    email: string;
    name: string;
    role: string;
    organizationId: string | null;
    organizationName?: string;
    mustChangePassword?: boolean; // True if user needs to change password on first login
  };
  organization?: {
    id: string;
    name: string;
    address?: string;
    phone?: string;
    email?: string;
  };
}

/**
 * DTO for order summary
 */
export interface OrderSummaryDto {
  id: string;
  orderNumber: string;
  terminalId: string;
  totalAmount: number;
  status: OrderStatus;
  completedAt?: Date;
  itemCount: number;
}

/**
 * DTO for payment summary
 */
export interface PaymentSummaryDto {
  id: string;
  paymentNumber: string;
  orderId: string;
  method: PaymentMethod;
  amount: number;
  status: PaymentStatus;
  processedAt?: Date;
}

/**
 * DTO for inventory update
 */
export interface UpdateInventoryDto {
  productId: string;
  quantity: number;
  type: "IN" | "OUT" | "ADJUSTMENT";
  reason?: string;
}

/**
 * DTO for sales report
 */
export interface SalesReportDto {
  periodStart: Date;
  periodEnd: Date;
  totalSales: number;
  totalOrders: number;
  averageOrderValue: number;
  paymentBreakdown: {
    method: PaymentMethod;
    amount: number;
    count: number;
  }[];
}

/**
 * DTO for creating an organization (Super Admin only)
 */
export interface CreateOrganizationDto {
  name: string;
  slug?: string; // Optional - will be auto-generated from name if not provided
  description?: string;
  email: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  country?: string;
  postalCode?: string;
  website?: string;
  taxId?: string;
  settings?: {
    currency?: string;
    timezone?: string;
    language?: string;
    taxRate?: number;
  };
  // Admin user details (automatically created with organization)
  adminName: string;
  adminEmail: string;
  adminPassword?: string; // Optional - will generate temporary password if not provided
}

/**
 * DTO for updating an organization (Super Admin only)
 */
export interface UpdateOrganizationDto {
  name?: string;
  slug?: string;
  description?: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  country?: string;
  postalCode?: string;
  website?: string;
  taxId?: string;
  settings?: {
    currency?: string;
    timezone?: string;
    language?: string;
    taxRate?: number;
  };
  isActive?: boolean;
}

/**
 * DTO for updating subscription (Super Admin only)
 */
export interface UpdateSubscriptionDto {
  plan: string; // SubscriptionPlan enum value
  status: string; // SubscriptionStatus enum value
  periodEndDate?: string; // ISO date string
}

/**
 * DTO for changing password
 */
export interface ChangePasswordDto {
  currentPassword?: string; // Optional for first-time password change
  newPassword: string;
  confirmPassword: string;
}

/**
 * DTO for password reset request
 */
export interface ResetPasswordRequestDto {
  email: string;
}

/**
 * DTO for password reset
 */
export interface ResetPasswordDto {
  token: string;
  newPassword: string;
  confirmPassword: string;
}
