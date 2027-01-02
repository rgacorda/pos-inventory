"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  showSuccessToast,
  showErrorToast,
  SUCCESS_MESSAGES,
  ERROR_MESSAGES,
} from "@/lib/toast-utils";
import { Plus, Trash2, CreditCard, QrCode, Search, Eye, EyeOff, Ban, Delete, ArrowLeftRight, Star, UserPlus, X } from "lucide-react";
import { useProducts, useTodaysOrders } from "@/hooks/useDatabase";
import { LocalProduct, dbHelpers, ROUND_UP_AMOUNT_DUE_CHANGE_EVENT } from "@/lib/db";
import { syncService, apiClient } from "@/lib/api-client";
import { newOrderNumber } from "@/lib/receipt-lookup";
import { readStoredUser } from "@/lib/session-cashiers";
import { useCart, OrderItem } from "@/contexts/cart-context";
import { useRouter } from "next/navigation";
import { v4 as uuidv4 } from "uuid";
import { OrderStatus, PaymentMethod, PaymentStatus, ProductStatus, type ExchangeOrderDto } from "@pos/shared-types";
import { settleAmountDue, calculateEffectivePrice, calculatePriceBreakdown, calculateTotalSoldItemCount, formatPriceBreakdownLabel, formatStockQuantity, hasAvailableStock, pieceSurcharge, soldBundles, stockSortValue, withPieceSurcharge } from "@pos/shared-utils";
import { Receipt } from "@/components/receipt";
import { ProductSearchDialog } from "@/components/product-search-dialog";
import { useArrowSelection } from "@/hooks/use-arrow-selection";
import { SaleQuantityPicker, saleQuantityStep } from "@/components/sale-quantity";
import {
  bestMatchIndex,
  buildSearchIndex,
  searchIndexedProducts,
} from "@/lib/product-search";

async function signedInCashier() {
  if (!apiClient.getAccessToken()) return null;
  let user = readStoredUser();
  if (!user?.id || !user.name) {
    try {
      await apiClient.checkSession();
    } catch {
      // The sale can still be saved for the account already on this register.
    }
    user = readStoredUser();
  }
  if (!user?.id) return null;
  return user;
}

/**
 * What follows a saved sale: the customer's points on this register, telling
 * the server about an exchange, and the upload. The sale is complete without
 * any of it, so a failure is only logged.
 */
async function finishSale(sale: {
  posLocalId: string;
  total: number;
  exchange:
    | (Omit<ExchangeOrderDto, "newOrderPosLocalId"> & {
        originalServerId: string;
      })
    | null;
  customer: { id: string; totalPoints: number } | null;
}) {
  if (sale.customer) {
    try {
      const cached = await dbHelpers.getCachedCustomerById(sale.customer.id);
      if (cached) {
        await dbHelpers.cacheCustomer({
          ...cached,
          totalPoints: sale.customer.totalPoints,
          totalSpent: Number(cached.totalSpent) + sale.total,
        });
      }
    } catch (error) {
      console.warn("Could not update the customer's points here:", error);
    }
  }

  // If the original order was already synced to the server, notify the server
  if (sale.exchange && apiClient.isOnline() && apiClient.getAccessToken()) {
    const { originalServerId, ...exchange } = sale.exchange;
    try {
      await apiClient.exchangeOrder(originalServerId, {
        newOrderPosLocalId: sale.posLocalId,
        ...exchange,
      });
      console.log(`✓ Server notified of exchange for order ${originalServerId}`);
    } catch (error) {
      // The upload below reports the exchange too.
      console.warn("Could not notify server of exchange (will retry via sync):", error);
    }
  }

  // Upload this sale now. A missing session used to leave it pending until the next login.
  void syncService.performSync();
}

/** In the order of the buttons, which ↑ and ↓ follow. */
const PAYMENT_METHODS = [
  {
    method: PaymentMethod.CASH,
    label: "Cash",
    icon: <span className="font-semibold text-green-600 text-lg">₱</span>,
    iconBox: "bg-green-100",
    chosen: "border-green-500 bg-green-50",
  },
  {
    method: PaymentMethod.CARD,
    label: "Card",
    icon: <CreditCard className="h-5 w-5 text-blue-600" />,
    iconBox: "bg-blue-100",
    chosen: "border-blue-500 bg-blue-50",
  },
  {
    method: PaymentMethod.DIGITAL_WALLET,
    label: "E-Wallet",
    icon: <QrCode className="h-5 w-5 text-purple-600" />,
    iconBox: "bg-purple-100",
    chosen: "border-purple-500 bg-purple-50",
  },
];

/** True while a dialog or a list is open on top, also one from the sidebar. */
function somethingIsOpen() {
  return Boolean(
    document.querySelector(
      '[data-state="open"]:is([role="dialog"], [role="alertdialog"], [role="listbox"])',
    ),
  );
}

/** Whether keys belong to the text field that has the focus. */
function isTyping(target: EventTarget | null) {
  return (
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && target.type !== "checkbox")
  );
}

function KeyHint({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="rounded border border-gray-300 bg-white px-1.5 py-0.5 font-sans text-xs font-medium text-gray-600">
      {children}
    </kbd>
  );
}

export default function Page() {
  const router = useRouter();
  const products = useProducts();
  const todaysOrders = useTodaysOrders();
  const {
    orderItems,
    setOrderItems,
    selectedPaymentMethod,
    setSelectedPaymentMethod,
    customerName,
    setCustomerName,
    customerAddress,
    setCustomerAddress,
    referenceNumber,
    setReferenceNumber,
    clearCart,
    exchangeCredit,
    exchangeRef,
    originalOrderServerId,
    originalPosLocalId,
    exchangedItems,
    clearExchange,
  } = useCart();

  const [isProcessing, setIsProcessing] = useState(false);
  const checkoutRunning = useRef(false);
  const [showCashDialog, setShowCashDialog] = useState(false);
  const [showPaymentDialog, setShowPaymentDialog] = useState(false);
  const [showProductSearch, setShowProductSearch] = useState(false);
  const [cashReceived, setCashReceived] = useState<string>("");
  const [showReceiptDialog, setShowReceiptDialog] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<any>(null);
  const [barcodeInput, setBarcodeInput] = useState<string>("");
  const [showQuantityDialog, setShowQuantityDialog] = useState(false);
  const [showProductSelectionDialog, setShowProductSelectionDialog] = useState(false);
  const [matchingProducts, setMatchingProducts] = useState<LocalProduct[]>([]);
  const [productToAdd, setProductToAdd] = useState<LocalProduct | null>(null);
  const [quantityToAdd, setQuantityToAdd] = useState<string>("1");
  const [includeAddon, setIncludeAddon] = useState<boolean>(false);
  const [includeConvenience, setIncludeConvenience] = useState<boolean>(false);
  const [showManualItemDialog, setShowManualItemDialog] = useState(false);
  const [manualItemName, setManualItemName] = useState<string>("");
  const [manualItemPrice, setManualItemPrice] = useState<string>("");
  const [manualItemPriceType, setManualItemPriceType] = useState<"selling" | "cost" | "custom">("custom");
  const [manualItemRefSellingPrice, setManualItemRefSellingPrice] = useState<number | null>(null);
  const [manualItemRefCostPrice, setManualItemRefCostPrice] = useState<number | null>(null);
  const [manualItemRefProduct, setManualItemRefProduct] = useState<LocalProduct | null>(null);
  const [manualItemQuantity, setManualItemQuantity] = useState<string>("1");
  const [manualItemSearch, setManualItemSearch] = useState<string>("");
  const [debouncedManualSearch, setDebouncedManualSearch] = useState("");
  const [manualItemBarcodeError, setManualItemBarcodeError] = useState<string>("");
  const [showItemCounts, setShowItemCounts] = useState(false);
  const [showVoidPinDialog, setShowVoidPinDialog] = useState(false);
  const [voidPinEntry, setVoidPinEntry] = useState("");
  const [voidPinError, setVoidPinError] = useState("");
  const [pinAction, setPinAction] = useState<"void" | "removeItem" | "manualOrder" | null>(null);
  const [itemToRemove, setItemToRemove] = useState<string | null>(null);
  // Loyalty points state
  const [loyaltyCustomer, setLoyaltyCustomer] = useState<{
    id: string;
    name: string;
    phone: string;
    totalPoints: number;
  } | null>(null);
  const [loyaltyNameSearch, setLoyaltyNameSearch] = useState("");
  const [loyaltyDropdownOpen, setLoyaltyDropdownOpen] = useState(false);
  const [loyaltySearchResults, setLoyaltySearchResults] = useState<Array<{
    id: string; name: string; phone: string; totalPoints: number;
  }>>([]);
  const [loyaltySearchLoading, setLoyaltySearchLoading] = useState(false);
  const loyaltySearchTimerRef = useRef<NodeJS.Timeout | null>(null);
  const [usePoints, setUsePoints] = useState(false);
  const [showRegisterCustomerDialog, setShowRegisterCustomerDialog] = useState(false);
  const [registerCustomerName, setRegisterCustomerName] = useState("");
  const [registerCustomerPhone, setRegisterCustomerPhone] = useState("");
  const [registerCustomerLoading, setRegisterCustomerLoading] = useState(false);
  const [registerCustomerError, setRegisterCustomerError] = useState("");
  const [roundUpAmountDue, setRoundUpAmountDue] = useState(true);

  useEffect(() => {
    const loadRoundUpSetting = async () => {
      setRoundUpAmountDue(await dbHelpers.getRoundUpAmountDue());
    };
    loadRoundUpSetting();

    const handleRoundUpChange = (e: Event) => {
      const enabled = (e as CustomEvent<boolean>).detail;
      if (typeof enabled === "boolean") setRoundUpAmountDue(enabled);
    };
    window.addEventListener(ROUND_UP_AMOUNT_DUE_CHANGE_EVENT, handleRoundUpChange);
    return () =>
      window.removeEventListener(ROUND_UP_AMOUNT_DUE_CHANGE_EVENT, handleRoundUpChange);
  }, []);

  const cartEndRef = useRef<HTMLDivElement>(null);
  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const manualItemNameRef = useRef<HTMLInputElement>(null);
  const manualItemBarcodeRef = useRef<HTMLInputElement>(null);
  const barcodeBufferRef = useRef<string>("");
  const barcodeTimerRef = useRef<NodeJS.Timeout | null>(null);
  const lastScanRef = useRef(0);
  /** The focused button was reached with Tab, so Enter presses it. */
  const reachedByTabRef = useRef(false);
  const searchIndex = useMemo(
    () => (products ? buildSearchIndex(products) : []),
    [products],
  );
  const productsByBarcode = useMemo(() => {
    const map = new Map<string, LocalProduct[]>();
    if (!products) return map;
    for (const product of products) {
      if (!product.barcode) continue;
      const existing = map.get(product.barcode);
      if (existing) existing.push(product);
      else map.set(product.barcode, [product]);
    }
    return map;
  }, [products]);

  useEffect(() => {
    const timer = setTimeout(
      () => setDebouncedManualSearch(manualItemSearch),
      120,
    );
    return () => clearTimeout(timer);
  }, [manualItemSearch]);

  // Global barcode scanner listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if dialogs are open (including the void PIN dialog)
      if (showQuantityDialog || showCashDialog || showPaymentDialog ||
          showManualItemDialog || showReceiptDialog || showProductSelectionDialog ||
          showVoidPinDialog || showRegisterCustomerDialog) {
        return;
      }

      // The barcode input handles its own keys.
      if (isTyping(e.target)) return;
      // Space still ticks a checkbox.
      if (e.key === ' ' && e.target instanceof HTMLInputElement) return;

      // Handle Enter key - trigger scan
      if (e.key === 'Enter' && barcodeBufferRef.current.length > 0) {
        e.preventDefault();
        const barcode = barcodeBufferRef.current;
        barcodeBufferRef.current = "";
        setBarcodeInput("");
        lastScanRef.current = Date.now();
        handleBarcodeScan(barcode);
        return;
      }

      // Accumulate characters for barcode
      // Ignore special keys (except numbers and letters)
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault(); // Prevent default to avoid typing in inputs
        barcodeBufferRef.current += e.key;
        
        // Update visual feedback in barcode input
        setBarcodeInput(barcodeBufferRef.current);
        
        // Clear buffer after 100ms of inactivity (barcode scanners are faster)
        if (barcodeTimerRef.current) {
          clearTimeout(barcodeTimerRef.current);
        }
        barcodeTimerRef.current = setTimeout(() => {
          const typed = barcodeBufferRef.current;
          barcodeBufferRef.current = "";
          setBarcodeInput("");
          // An S with nothing right after it was pressed by a person. In a
          // scanned code more characters follow at once.
          if (typed.toLowerCase() === "s" && !somethingIsOpen()) {
            reachedByTabRef.current = false;
            setShowProductSearch(true);
          }
        }, 100);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showQuantityDialog, showCashDialog, showPaymentDialog, showManualItemDialog,
      showReceiptDialog, showProductSelectionDialog, showVoidPinDialog,
      showRegisterCustomerDialog, products]);

  // Not with the listener above, which is replaced when products are synced. A
  // key pressed at that moment would stay behind and spoil the next scan.
  useEffect(
    () => () => {
      if (barcodeTimerRef.current) clearTimeout(barcodeTimerRef.current);
    },
    [],
  );

  // Keyboard support for the void PIN numpad dialog
  useEffect(() => {
    if (!showVoidPinDialog) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key >= "0" && e.key <= "9") {
        e.preventDefault();
        handleVoidPinInput(e.key);
      } else if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        handleVoidPinBackspace();
      } else if (e.key === "Escape") {
        setVoidPinEntry("");
        setVoidPinError("");
        setPinAction(null);
        setItemToRemove(null);
        setShowVoidPinDialog(false);
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showVoidPinDialog, voidPinEntry]);

  // Auto-scroll to latest item in cart
  useEffect(() => {
    if (orderItems.length > 0) {
      cartEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [orderItems]);

  // Keyboard shortcuts + rescan handling while the "Add Product" dialog is open.
  // Arrows change pieces, half-packs, and packs. Space/C toggle the add-on
  // checkboxes. Scanning another barcode confirms this product, then opens the next.
  useEffect(() => {
    if (!showQuantityDialog || !productToAdd) return;

    const hasAddon = Boolean(productToAdd.addonPrice && productToAdd.addonPrice > 0);
    const hasConvenience = Boolean(
      (productToAdd.convenienceMarkupPercentage && productToAdd.convenienceMarkupPercentage > 0) ||
      (productToAdd.convenienceMarkup && productToAdd.convenienceMarkup > 0)
    );

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight"
      ) {
        e.preventDefault();
        const direction =
          e.key === "ArrowUp"
            ? "up"
            : e.key === "ArrowDown"
              ? "down"
              : e.key === "ArrowLeft"
                ? "left"
                : "right";
        setQuantityToAdd((prev) => saleQuantityStep(prev, direction, productToAdd));
        return;
      }
      if (e.key === " ") {
        e.preventDefault();
        if (hasAddon) {
          setIncludeAddon((prev) => !prev);
        } else if (hasConvenience) {
          setIncludeConvenience((prev) => !prev);
        }
        return;
      }
      if (e.key.toLowerCase() === "c" && hasConvenience) {
        e.preventDefault();
        setIncludeConvenience((prev) => !prev);
        return;
      }

      // Treat keystrokes as a barcode scan. There is no quantity text field,
      // so a scan can confirm this item and open the next one.
      if (e.key === "Enter" && barcodeBufferRef.current.length > 0) {
        e.preventDefault();
        const barcode = barcodeBufferRef.current;
        barcodeBufferRef.current = "";
        setBarcodeInput("");
        // Auto-confirm the item currently in the dialog, then process the new scan.
        confirmAddToOrder();
        handleBarcodeScan(barcode);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        // Still held down from choosing the product in the search.
        if (e.repeat) return;
        confirmAddToOrder();
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        barcodeBufferRef.current += e.key;
        setBarcodeInput(barcodeBufferRef.current);
        if (barcodeTimerRef.current) {
          clearTimeout(barcodeTimerRef.current);
        }
        barcodeTimerRef.current = setTimeout(() => {
          barcodeBufferRef.current = "";
          setBarcodeInput("");
        }, 100);
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showQuantityDialog, productToAdd, quantityToAdd, includeAddon, includeConvenience, orderItems, products]);

  // Show quantity dialog for product
  const addToOrder = (product: LocalProduct) => {
    setProductToAdd(product);
    setQuantityToAdd("1");
    setShowQuantityDialog(true);
  };

  // Add product with specified quantity
  const confirmAddToOrder = () => {
    if (!productToAdd) return;
    const qty = parseInt(quantityToAdd) || 1;
    if (qty <= 0) return;

    // Convenience and refrigeration are per piece, including pieces inside a pack.
    const surcharge = pieceSurcharge(
      productToAdd,
      includeConvenience,
      includeAddon,
    );
    const productWithPrice = withPieceSurcharge(productToAdd, surcharge);

    const existingItem = orderItems.find(
      (item) =>
        item.product.id === productToAdd.id &&
        item.product.price === productWithPrice.price &&
        item.product.packPrice === productWithPrice.packPrice &&
        item.product.halfPackPrice === productWithPrice.halfPackPrice &&
        JSON.stringify(soldBundles(item.product.bundles)) ===
          JSON.stringify(soldBundles(productWithPrice.bundles)),
    );
    if (existingItem) {
      setOrderItems(
        orderItems.map((item) =>
          item === existingItem
            ? { ...item, quantity: item.quantity + qty }
            : item,
        ),
      );
    } else {
      setOrderItems([...orderItems, { product: productWithPrice, quantity: qty }]);
    }

    setShowQuantityDialog(false);
    setProductToAdd(null);
    setQuantityToAdd("1");
    setIncludeAddon(false);
    setIncludeConvenience(false);

    // Blur barcode input to let global listener handle next scan
    barcodeInputRef.current?.blur();
  };

  // Add manual item with custom price
  const addManualItem = () => {
    const itemName = manualItemName.trim();
    const qty = parseInt(manualItemQuantity) || 1;

    let price: number;
    if (manualItemPriceType === "selling") {
      if (manualItemRefSellingPrice === null) {
        showErrorToast("Invalid Input", { description: "No product selected for selling price" });
        return;
      }
      price = manualItemRefSellingPrice;
    } else if (manualItemPriceType === "cost") {
      if (manualItemRefCostPrice === null) {
        showErrorToast("Invalid Input", { description: "No cost price available for this product" });
        return;
      }
      price = manualItemRefCostPrice;
    } else {
      price = parseFloat(manualItemPrice);
      if (!manualItemPrice || isNaN(price) || price <= 0) {
        showErrorToast("Invalid Input", {
          description: "Please enter a valid item name and price",
        });
        return;
      }
    }

    if (!itemName) {
      showErrorToast("Invalid Input", {
        description: "Please enter a valid item name and price",
      });
      return;
    }

    if (qty <= 0) {
      showErrorToast("Invalid Quantity", {
        description: "Quantity must be at least 1",
      });
      return;
    }

    // If a real product was referenced (via barcode scan or search), link the
    // line item to that product's real id so inventory sync decrements its
    // stock. The sku stays "MANUAL" so it still shows up in manual item
    // reports; only synthetic entries (fees with no product reference) keep
    // the placeholder id and are excluded from stock updates.
    const refProduct = manualItemRefProduct;
    const sellByPack = manualItemPriceType === "selling" && Boolean(refProduct);
    const manualProduct: LocalProduct = {
      id: refProduct ? refProduct.id : `manual-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      name: itemName,
      sku: "MANUAL",
      price: price,
      cost: refProduct?.cost ?? 0,
      taxRate: refProduct?.taxRate ?? 0,
      stockQuantity: refProduct ? refProduct.stockQuantity : 999999,
      infiniteStock: refProduct?.infiniteStock,
      barcode: refProduct?.barcode,
      packPrice: sellByPack ? refProduct?.packPrice : undefined,
      packQuantity: sellByPack ? refProduct?.packQuantity : undefined,
      halfPackPrice: sellByPack ? refProduct?.halfPackPrice : undefined,
      halfPackQuantity: sellByPack ? refProduct?.halfPackQuantity : undefined,
      bundles: sellByPack ? refProduct?.bundles : undefined,
      status: ProductStatus.ACTIVE,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSyncedAt: new Date(),
    };

    setOrderItems([...orderItems, { product: manualProduct, quantity: qty }]);

    // Reset form
    setManualItemName("");
    setManualItemPrice("");
    setManualItemPriceType("custom");
    setManualItemRefSellingPrice(null);
    setManualItemRefCostPrice(null);
    setManualItemRefProduct(null);
    setManualItemQuantity("1");
    setManualItemBarcodeError("");
    setShowManualItemDialog(false);

    // Blur barcode input to let global listener handle next scan
    barcodeInputRef.current?.blur();
  };

  // Open manual item dialog
  const openManualItemDialog = () => {
    setManualItemName("");
    setManualItemPrice("");
    setManualItemPriceType("custom");
    setManualItemRefSellingPrice(null);
    setManualItemRefCostPrice(null);
    setManualItemRefProduct(null);
    setManualItemQuantity("1");
    setManualItemSearch("");
    setManualItemBarcodeError("");
    setShowManualItemDialog(true);
    setTimeout(() => manualItemBarcodeRef.current?.focus(), 100);
  };

  // Handle barcode scan inside manual item dialog
  const handleManualItemBarcodeScan = async (barcode: string) => {
    const trimmed = barcode.trim();
    if (!trimmed || !products) return;

    const matched = [...(productsByBarcode.get(trimmed) ?? [])];

    if (matched.length === 0) {
      // Persist the unmatched barcode so managers can register it later
      await dbHelpers.saveUnknownBarcode(trimmed);
      setManualItemBarcodeError(
        `No product found for barcode: ${trimmed}. Barcode saved for manager review.`
      );
      return;
    }

    // Prefer a product that can be sold (unlimited, then highest stock)
    const product = matched.sort((a, b) => stockSortValue(b) - stockSortValue(a))[0];

    setManualItemBarcodeError("");
    setManualItemName(product.name);
    setManualItemRefSellingPrice(product.price);
    setManualItemRefCostPrice(product.cost ?? null);
    setManualItemRefProduct(product);
    setManualItemPriceType("selling");
    setManualItemPrice("");
    setManualItemQuantity("1");
    setManualItemSearch("");
  };

  // Use product as price reference
  const useProductReference = (product: LocalProduct) => {
    setManualItemName(product.name);
    setManualItemRefSellingPrice(product.price);
    setManualItemRefCostPrice(product.cost ?? null);
    setManualItemRefProduct(product);
    setManualItemPriceType("selling");
    setManualItemPrice("");
    setManualItemQuantity("1");
    setManualItemSearch("");
    setManualItemBarcodeError("");
  };

  const clearManualProductLink = () => {
    setManualItemRefProduct(null);
    setManualItemRefSellingPrice(null);
    setManualItemRefCostPrice(null);
    setManualItemPriceType("custom");
    setManualItemBarcodeError("");
  };

  const manualItemSearchResults = useMemo(() => {
    if (!debouncedManualSearch.trim()) return [];
    return searchIndexedProducts(
      searchIndex,
      debouncedManualSearch,
      "All",
      5,
    ).results;
  }, [debouncedManualSearch, searchIndex]);
  const manualSelection = useArrowSelection(
    manualItemSearchResults,
    bestMatchIndex(manualItemSearchResults, debouncedManualSearch),
  );
  /** A long number is taken as a scan, unless a row was chosen from the list. */
  const manualSearchIsCode = /^\d{4,}$/.test(manualItemSearch.trim());
  const manualHighlight =
    manualSelection.moved || !manualSearchIsCode
      ? manualSelection.active
      : undefined;

  const submitManualLookup = () => {
    const trimmed = manualItemSearch.trim();
    if (!trimmed) return;
    let product = manualSelection.moved ? manualSelection.active : undefined;
    if (!product) {
      const matched = productsByBarcode.get(trimmed);
      if ((matched && matched.length > 0) || manualSearchIsCode) {
        void handleManualItemBarcodeScan(trimmed);
        return;
      }
      // Enter can come before the list has caught up with the text.
      const live = searchIndexedProducts(searchIndex, trimmed, "All", 5).results;
      product = live[bestMatchIndex(live, trimmed)];
    }
    if (product) useProductReference(product);
  };

  // Handle barcode scan
  const handleBarcodeScan = (barcode: string) => {
    const trimmed = barcode.trim();
    if (!trimmed) return;

    // Receipt barcodes encode the transaction number so a scan can open
    // exchange or reprint instead of looking up a product. Reprints of older
    // sales from the Inventory app carry a 14-character number.
    if (/^ORD-(\d+|[0-9A-Z]{14})$/i.test(trimmed)) {
      setBarcodeInput("");
      barcodeInputRef.current?.blur();
      router.push(`/scan?code=${encodeURIComponent(trimmed)}`);
      return;
    }

    if (!products) return;

    const matchedProducts = [...(productsByBarcode.get(trimmed) ?? [])];

    if (matchedProducts.length === 0) {
      showErrorToast(ERROR_MESSAGES.NOT_FOUND("Product"), {
        description: `No product with barcode: ${barcode}`,
      });
      setBarcodeInput("");
      barcodeInputRef.current?.blur();
      return;
    }

    // Sort sellable products first. Unlimited stock sorts above any finite count.
    const sortedProducts = matchedProducts.sort(
      (a, b) => stockSortValue(b) - stockSortValue(a),
    );

    if (sortedProducts.length === 1) {
      // Only one product found, add directly
      addToOrder(sortedProducts[0]);
      setBarcodeInput("");
      barcodeInputRef.current?.blur();
    } else {
      // Multiple products found, show selection dialog
      setMatchingProducts(sortedProducts);
      setShowProductSelectionDialog(true);
      setBarcodeInput("");
      barcodeInputRef.current?.blur();
    }
  };

  // Handle product selection from dialog
  const handleProductSelection = (product: LocalProduct) => {
    addToOrder(product);
    setShowProductSelectionDialog(false);
    setMatchingProducts([]);
    barcodeInputRef.current?.blur();
  };

  // Handle barcode input key press
  const handleBarcodeKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleBarcodeScan(barcodeInput);
    }
  };

  // Remove a single item from the cart (used after PIN is confirmed)
  const removeFromOrder = (lineIndex: number) => {
    setOrderItems((prev) => prev.filter((_, index) => index !== lineIndex));
  };

  // Open the supervisor PIN dialog for a given action
  const openPinDialog = (action: "void" | "removeItem" | "manualOrder", productId?: string) => {
    setPinAction(action);
    setItemToRemove(productId ?? null);
    setVoidPinEntry("");
    setVoidPinError("");
    setShowVoidPinDialog(true);
  };

  // Handle void / remove-item PIN numpad input
  const handleVoidPinInput = async (digit: string) => {
    if (voidPinEntry.length >= 4) return;
    const newPin = voidPinEntry + digit;
    setVoidPinEntry(newPin);

    if (newPin.length === 4) {
      const storedPin = await dbHelpers.getVoidPin();
      if (newPin === storedPin) {
        setShowVoidPinDialog(false);
        setVoidPinEntry("");
        setVoidPinError("");

        if (pinAction === "void") {
          clearCart();
          showSuccessToast("Order Voided", {
            description: "The current order has been cleared.",
          });
        } else if (pinAction === "removeItem" && itemToRemove != null) {
          removeFromOrder(Number(itemToRemove));
          showSuccessToast("Item Removed", {
            description: "Item has been removed from the order.",
          });
        } else if (pinAction === "manualOrder") {
          openManualItemDialog();
        }

        setPinAction(null);
        setItemToRemove(null);
      } else {
        setVoidPinError("Incorrect PIN. Try again.");
        setTimeout(() => setVoidPinEntry(""), 600);
      }
    }
  };

  const handleVoidPinBackspace = () => {
    setVoidPinEntry((prev) => prev.slice(0, -1));
    setVoidPinError("");
  };

  // Kept for backward compat — used by the Void Order button
  const openVoidDialog = () => openPinDialog("void");

  const exactLineAmounts = (item: OrderItem) => {
    const breakdown = calculatePriceBreakdown(
      item.quantity,
      item.product.price,
      item.product.packPrice,
      item.product.packQuantity,
      item.product.halfPackPrice,
      item.product.halfPackQuantity,
      item.product.bundles,
    );
    const subtotal = breakdown.total;
    const unitPrice = calculateEffectivePrice(
      item.quantity,
      item.product.price,
      item.product.packPrice,
      item.product.packQuantity,
      item.product.halfPackPrice,
      item.product.halfPackQuantity,
      item.product.bundles,
    );
    const tax = subtotal * (item.product.taxRate || 0);
    return { subtotal, unitPrice, breakdown, tax };
  };

  // Exact line totals first. Extra cents from rounding the amount due are
  // added to one product line so item totals still add up to what is charged.
  const pricedLines = orderItems.map((item) => ({
    item,
    ...exactLineAmounts(item),
  }));
  const exactSubtotal = pricedLines.reduce((sum, line) => sum + line.subtotal, 0);
  const tax = pricedLines.reduce((sum, line) => sum + line.tax, 0);
  const exactGrossTotal = exactSubtotal + tax;
  const settle = (points: number) =>
    settleAmountDue({
      grossTotal: exactGrossTotal,
      exchangeCredit,
      points,
      roundUp: roundUpAmountDue,
    });
  // The server neither takes nor gives points on an exchange.
  const isExchangeSale = exchangeCredit > 0 && !!exchangeRef;
  const loyaltyPoints = isExchangeSale ? 0 : (loyaltyCustomer?.totalPoints ?? 0);
  const {
    pointsRedeemed: pointsRedemptionAmount,
    amountDue,
    roundingAdjustment,
  } = settle(usePoints ? loyaltyPoints : 0);
  if (roundingAdjustment !== 0 && pricedLines.length > 0) {
    const target = pricedLines[pricedLines.length - 1];
    target.subtotal = Number((target.subtotal + roundingAdjustment).toFixed(2));
    target.unitPrice =
      target.item.quantity > 0
        ? Number((target.subtotal / target.item.quantity).toFixed(2))
        : target.subtotal;
  }
  const subtotal = pricedLines.reduce((sum, line) => sum + line.subtotal, 0);
  const grossTotal = exactGrossTotal;
  const remainingCredit = Math.max(0, exchangeCredit - exactGrossTotal);
  const total = grossTotal;
  const pointsToEarn = loyaltyCustomer && !isExchangeSale
    ? Math.floor(amountDue / 500)
    : 0;

  // Loyalty: search customers by name (debounced, API + local cache fallback)
  const handleLoyaltyNameInput = (value: string) => {
    setLoyaltyNameSearch(value);
    setLoyaltyDropdownOpen(value.trim().length > 0);
    if (loyaltySearchTimerRef.current) clearTimeout(loyaltySearchTimerRef.current);
    if (!value.trim()) {
      setLoyaltySearchResults([]);
      return;
    }
    loyaltySearchTimerRef.current = setTimeout(async () => {
      const query = value.trim();
      setLoyaltySearchLoading(true);
      const cached = await dbHelpers.searchCachedCustomersByName(query);
      setLoyaltySearchResults(cached);
      try {
        if (apiClient.isOnline() && apiClient.getAccessToken()) {
          const data = await apiClient.searchCustomersByName(query);
          if (data.length > 0) {
            await dbHelpers.cacheCustomers(
              data.map((c: any) => ({
                id: c.id,
                organizationId: c.organizationId,
                name: c.name,
                phone: c.phone,
                totalPoints: c.totalPoints,
                totalSpent: Number(c.totalSpent ?? 0),
              })),
            );
          }
          const byId = new Map(cached.map((customer) => [customer.id, customer]));
          for (const customer of data) {
            byId.set(customer.id, customer);
          }
          const lower = query.toLowerCase();
          setLoyaltySearchResults(
            [...byId.values()]
              .filter(
                (customer) =>
                  customer.name?.toLowerCase().includes(lower) ||
                  String(customer.phone ?? "").toLowerCase().includes(lower),
              )
              .sort((a, b) => (a.name || "").localeCompare(b.name || ""))
              .slice(0, 20),
          );
        }
      } catch {
        setLoyaltySearchResults(cached);
      } finally {
        setLoyaltySearchLoading(false);
      }
    }, 250);
  };

  // Loyalty: select a customer from the dropdown
  const handleSelectLoyaltyCustomer = (customer: { id: string; name: string; phone: string; totalPoints: number }) => {
    setLoyaltyCustomer(customer);
    setLoyaltyNameSearch("");
    setLoyaltyDropdownOpen(false);
    setLoyaltySearchResults([]);
    setUsePoints(false);
  };

  // Loyalty: register a new customer
  const handleRegisterCustomer = async () => {
    const name = registerCustomerName.trim();
    const phone = registerCustomerPhone.trim();
    if (!name || !phone) return;
    setRegisterCustomerLoading(true);
    setRegisterCustomerError("");
    try {
      const customer = await apiClient.registerCustomer({ name, phone });
      await dbHelpers.cacheCustomer({
        id: customer.id,
        organizationId: customer.organizationId,
        name: customer.name,
        phone: customer.phone,
        totalPoints: customer.totalPoints,
        totalSpent: Number(customer.totalSpent),
      });
      setLoyaltyCustomer({
        id: customer.id,
        name: customer.name,
        phone: customer.phone,
        totalPoints: customer.totalPoints,
      });
      setShowRegisterCustomerDialog(false);
      setRegisterCustomerName("");
      setRegisterCustomerPhone("");
      setUsePoints(false);
    } catch (err: any) {
      const msg = err?.response?.data?.message || "Registration failed.";
      setRegisterCustomerError(typeof msg === "string" ? msg : "Registration failed.");
    } finally {
      setRegisterCustomerLoading(false);
    }
  };

  // Loyalty: clear selected customer
  const clearLoyaltyCustomer = () => {
    setLoyaltyCustomer(null);
    setUsePoints(false);
    setLoyaltyNameSearch("");
    setLoyaltyDropdownOpen(false);
    setLoyaltySearchResults([]);
  };

  // Open cash dialog or process other payments
  const handlePaymentClick = (paymentMethod: PaymentMethod) => {
    setSelectedPaymentMethod(paymentMethod);
    if (paymentMethod === PaymentMethod.CASH) {
      setShowCashDialog(true);
      setCashReceived("");
    } else {
      setShowPaymentDialog(true);
    }
  };

  const canPay = orderItems.length > 0 && !isProcessing && remainingCredit === 0;
  /** What Enter opens. Cash, until another one is chosen for this sale. */
  const nextPayment = selectedPaymentMethod ?? PaymentMethod.CASH;

  // Paying without the mouse: ↑ ↓ choose the method and Enter opens it.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        reachedByTabRef.current = !somethingIsOpen();
        return;
      }
      // Already used, such as the Enter that just added a product or a scan. The
      // listeners do not run in a fixed order, so a scan may still be waiting.
      if (e.defaultPrevented || barcodeBufferRef.current) return;
      if (!canPay || isTyping(e.target) || somethingIsOpen()) return;

      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        // From here Enter belongs to the choice, not to the last clicked button.
        reachedByTabRef.current = false;
        const at = PAYMENT_METHODS.findIndex(({ method }) => method === nextPayment);
        const step = e.key === "ArrowDown" ? 1 : PAYMENT_METHODS.length - 1;
        setSelectedPaymentMethod(
          PAYMENT_METHODS[(at + step) % PAYMENT_METHODS.length].method,
        );
      } else if (e.key === "Enter" && !reachedByTabRef.current) {
        e.preventDefault();
        // A held key repeats, and some scanners send Enter twice.
        if (e.repeat || Date.now() - lastScanRef.current < 300) return;
        handlePaymentClick(nextPayment);
      }
    };
    const handlePointerDown = () => {
      reachedByTabRef.current = false;
    };

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canPay, nextPayment]);

  // Quick cash amount buttons
  const handleQuickAmount = (amount: number) => {
    setCashReceived(amount.toString());
  };

  // Calculate change (uses amountDue which already accounts for exchange credit)
  const cashAmount = parseFloat(cashReceived) || 0;
  const change = cashAmount - amountDue;
  // Process checkout
  const handleCheckout = async (paymentMethod: PaymentMethod) => {
    if (orderItems.length === 0) return;
    // The ref is set at once. A second tap can arrive before the state is.
    if (checkoutRunning.current) return;
    checkoutRunning.current = true;

    setIsProcessing(true);
    setSelectedPaymentMethod(paymentMethod);

    try {
      const terminalId = await dbHelpers.getTerminalId();
      const user = await signedInCashier();

      if (!user) {
        showErrorToast("Sign in required", {
          description: "Sign in with your account before completing a sale.",
        });
        router.push("/login");
        return;
      }

      if (!terminalId) {
        throw new Error("Terminal ID not set");
      }

      const isExchange = exchangeCredit > 0 && exchangeRef;
      const orderPosLocalId = uuidv4();
      const orderNumber = newOrderNumber();
      const now = new Date();

      // Prepare order items with tiered pricing. Extra cents from rounding
      // the amount due are already included on one product line.
      const items = pricedLines.map(({ item, unitPrice, subtotal, tax: itemTax }) => {
        const rawCost = Number(item.product.cost);
        const unitCost =
          Number.isFinite(rawCost) && rawCost >= 0
            ? Math.round(rawCost * 100) / 100
            : undefined;
        return {
          id: uuidv4(),
          orderId: orderPosLocalId,
          productId: item.product.id!,
          sku: item.product.sku,
          name: item.product.name,
          quantity: item.quantity,
          unitPrice,
          ...(unitCost != null ? { unitCost } : {}),
          taxRate: item.product.taxRate || 0,
          discountAmount: 0,
          subtotal,
          total: subtotal + itemTax,
          packPrice: item.product.packPrice,
          packQuantity: item.product.packQuantity,
          halfPackPrice: item.product.halfPackPrice,
          halfPackQuantity: item.product.halfPackQuantity,
          bundles: item.product.bundles,
          piecePrice: item.product.price,
        };
      });

      // Exchange credit applied as a discount so financials stay correct
      const creditApplied = isExchange ? Math.min(exchangeCredit, grossTotal) : 0;
      // The same amounts the cashier was shown.
      const pointsRedeemedNow = pointsRedemptionAmount;
      const finalTotal = amountDue;
      // Points earned on net amount paid
      const pointsEarnedNow = pointsToEarn;

      // Save the order and its payment in IndexedDB (payment amount = what the
      // customer actually paid)
      const paymentPosLocalId = uuidv4();
      const paymentNumber = `PAY-${Date.now()}`;
      await dbHelpers.saveSale(
        {
          posLocalId: orderPosLocalId,
          orderNumber,
          terminalId,
          cashierId: user.id,
          cashierName: user.name || undefined,
          customerName: loyaltyCustomer ? loyaltyCustomer.name : customerName.trim() || undefined,
          customerAddress: customerAddress.trim() || undefined,
          items,
          subtotal,
          taxAmount: tax,
          discountAmount: creditApplied + pointsRedeemedNow,
          totalAmount: finalTotal,
          status: isExchange ? OrderStatus.EXCHANGE : OrderStatus.COMPLETED,
          completedAt: now,
          syncStatus: "pending",
          localCreatedAt: now,
          localUpdatedAt: now,
          // Exchange-specific fields
          ...(isExchange && {
            exchangeRef: exchangeRef!,
            originalServerId: originalOrderServerId ?? undefined,
            originalPosLocalId: originalPosLocalId ?? undefined,
            returnedItems: exchangedItems.map((item) => ({
              productId: item.productId,
              name: item.name,
              sku: item.sku,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              total: item.total,
            })),
          }),
          // Loyalty points fields
          ...(loyaltyCustomer && {
            customerId: loyaltyCustomer.id,
            pointsRedeemed: pointsRedeemedNow > 0 ? pointsRedeemedNow : undefined,
            pointsEarned: pointsEarnedNow > 0 ? pointsEarnedNow : undefined,
          }),
        },
        {
          posLocalId: paymentPosLocalId,
          paymentNumber,
          orderId: orderPosLocalId,
          terminalId,
          method: paymentMethod,
          amount: finalTotal,
          status: PaymentStatus.COMPLETED,
          reference: referenceNumber.trim() || undefined,
          processedAt: now,
          syncStatus: "pending",
          localCreatedAt: now,
          localUpdatedAt: now,
        },
      );

      // The sale is saved, so the cart is cleared before anything else can
      // fail. A cart left full would be rung up a second time.
      clearCart();
      clearExchange();
      clearLoyaltyCustomer();
      setShowCashDialog(false);
      setShowPaymentDialog(false);
      setCashReceived("");
      setCustomerName("");
      setCustomerAddress("");
      setReferenceNumber("");

      console.log(`Order created: ${orderNumber}, Payment: ${paymentMethod}${isExchange ? ` [EXCHANGE of ${exchangeRef}]` : ""}`);

      // Store receipt data
      setLastReceipt({
        orderNumber,
        items: items.map(item => ({
          name: item.name,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          total: item.total,
          packPrice: item.packPrice,
          packQuantity: item.packQuantity,
          halfPackPrice: item.halfPackPrice,
          halfPackQuantity: item.halfPackQuantity,
          bundles: item.bundles,
          piecePrice: item.piecePrice,
        })),
        subtotal,
        taxAmount: tax,
        discountAmount: creditApplied,
        totalAmount: finalTotal,
        paymentMethod: paymentMethod,
        paymentReference: referenceNumber.trim() || undefined,
        customerName: loyaltyCustomer ? loyaltyCustomer.name : customerName.trim() || undefined,
        customerAddress: customerAddress.trim() || undefined,
        cashReceived: paymentMethod === PaymentMethod.CASH ? cashAmount : undefined,
        change: paymentMethod === PaymentMethod.CASH && change > 0 ? change : undefined,
        cashierName: user.name || "Staff",
        terminalName: terminalId,
        dateTime: now,
        exchangeRef: isExchange ? exchangeRef : undefined,
        pointsRedeemed: pointsRedeemedNow > 0 ? pointsRedeemedNow : undefined,
        pointsEarned: pointsEarnedNow > 0 ? pointsEarnedNow : undefined,
        loyaltyCustomerName: loyaltyCustomer?.name,
      });

      void finishSale({
        posLocalId: orderPosLocalId,
        total: finalTotal,
        exchange:
          isExchange && originalOrderServerId
            ? {
                originalServerId: originalOrderServerId,
                returnedItems: exchangedItems,
                creditAmount: creditApplied,
                exchangedAt: now,
              }
            : null,
        customer: loyaltyCustomer
          ? {
              id: loyaltyCustomer.id,
              totalPoints:
                loyaltyCustomer.totalPoints - pointsRedeemedNow + pointsEarnedNow,
            }
          : null,
      });

      // Show receipt dialog
      setShowReceiptDialog(true);

      // Show success feedback
      if (paymentMethod === PaymentMethod.CASH && change > 0) {
        showSuccessToast(SUCCESS_MESSAGES.COMPLETED("Order"), {
          description: `Change: ₱${change.toFixed(2)}`,
        });
      } else {
        showSuccessToast(SUCCESS_MESSAGES.COMPLETED("Order"), {
          description: `Total: ₱${finalTotal.toFixed(2)}`,
        });
      }
    } catch (error) {
      console.error("Checkout failed:", error);
      showErrorToast("Checkout Failed", {
        description: "The sale was not saved. Please try again.",
      });
    } finally {
      checkoutRunning.current = false;
      setIsProcessing(false);
    }
  };

  return (
    <>
      {/* Main Content - Center Area with Order Items */}
      <div className="flex flex-1 flex-col">
        {/* Header */}
        <div className="border-b p-4">
          <div className="flex items-center justify-between gap-4">
            <h1 className="shrink-0 text-2xl font-semibold">Point of Sale</h1>
            <div className="flex min-w-0 items-center gap-3">
              <Button
                variant="outline"
                onClick={() => setShowProductSearch(true)}
                className="flex items-center gap-2 px-4"
              >
                <Search className="h-4 w-4" />
                Search Products
                <KeyHint>S</KeyHint>
              </Button>
              <Button
                variant="outline"
                onClick={() => openPinDialog("manualOrder")}
                className="flex items-center gap-2 px-4 border-green-200 hover:bg-green-50"
              >
                <Plus className="h-4 w-4" />
                Manual Item
              </Button>
              <div className="relative w-64 min-w-36 shrink">
                <svg
                  className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z"
                  />
                </svg>
                <input
                  ref={barcodeInputRef}
                  type="text"
                  placeholder="Scan barcode..."
                  value={barcodeInput}
                  onChange={(e) => setBarcodeInput(e.target.value)}
                  onKeyDown={handleBarcodeKeyDown}
                  className="w-full pl-9 pr-4 py-2.5 border border-blue-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent bg-blue-50"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Order Items / Cart Display */}
        <div className="flex-1 overflow-auto">
          <div className="p-6">
            {orderItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full min-h-[400px] text-gray-400">
                <div className="text-center space-y-4">
                  <div className="mx-auto w-24 h-24 bg-gray-100 rounded-full flex items-center justify-center">
                    <Search className="h-12 w-12 text-gray-300" />
                  </div>
                  <div>
                    <h3 className="text-xl font-semibold text-gray-600">No Items in Order</h3>
                    <p className="text-sm text-gray-500 mt-2">
                      Press S to search, or scan a barcode to add items
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="border rounded-lg overflow-hidden">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Product</TableHead>
                      <TableHead className="text-center">Qty</TableHead>
                      <TableHead className="text-right">Unit Price</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                      <TableHead className="text-center w-12"></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pricedLines.map(({ item, unitPrice, subtotal: lineSubtotal, breakdown }, index) => {
                      const breakdownLabel = formatPriceBreakdownLabel(breakdown);
                      return (
                      <TableRow key={`${item.product.id}-${index}`}>
                        <TableCell>
                          <div>
                            <div className="font-semibold text-gray-900">
                              {item.product.name}
                            </div>
                            <div className="text-sm text-gray-600">
                              SKU: {item.product.sku}
                              {item.product.category && (
                                <span className="ml-2">• {item.product.category}</span>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="text-center">
                          <span className="text-base font-semibold">{item.quantity}</span>
                        </TableCell>
                        <TableCell className="text-right">
                          <div>
                            <div className="font-semibold">
                              ₱{unitPrice.toFixed(2)}
                            </div>
                            {breakdownLabel && (
                              <div className="text-xs text-green-600 font-medium">
                                {breakdownLabel}
                              </div>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="font-bold text-lg">
                            ₱{lineSubtotal.toFixed(2)}
                          </span>
                        </TableCell>
                        <TableCell className="text-center">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8 w-8 p-0 text-red-400 hover:text-red-600 hover:bg-red-50"
                            onClick={() => openPinDialog("removeItem", String(index))}
                            title="Remove item (requires PIN)"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </TableCell>
                      </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                <div ref={cartEndRef} />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Right Sidebar - Totals and Payment */}
      <div className="flex w-96 flex-col border-l h-screen bg-gray-50">
        {/* Total Summary at Top */}
        <div className="border-b bg-white shadow-sm p-6 flex-shrink-0">
          {/* Exchange credit banner */}
          {exchangeCredit > 0 && exchangeRef && (
            <div className="mb-4 bg-orange-50 border border-orange-300 rounded-lg px-3 py-2">
              <div className="flex items-center gap-2 text-orange-700 text-sm font-medium mb-1">
                <ArrowLeftRight className="h-4 w-4" />
                Exchange in progress
              </div>
              <div className="text-xs text-orange-600">
                Ref: <strong>{exchangeRef}</strong>
              </div>
              {exchangedItems.length > 0 && (
                <ul className="mt-1 space-y-0.5 text-xs text-orange-700">
                  {exchangedItems.map((item, idx) => (
                    <li key={`${item.productId}-${idx}`}>
                      Returning {item.quantity}× {item.name}
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex justify-between text-sm mt-1">
                <span className="text-orange-700">Return Credit</span>
                <span className="font-bold text-orange-700">-₱{exchangeCredit.toFixed(2)}</span>
              </div>
              <button
                onClick={() => clearExchange()}
                className="text-xs text-orange-500 underline mt-1 hover:text-orange-700"
              >
                Cancel exchange
              </button>
            </div>
          )}

          <div className="space-y-3">
            <div className="flex justify-between text-sm text-gray-600">
              <span>Subtotal</span>
              <span>₱{subtotal.toFixed(2)}</span>
            </div>
            <div className="flex justify-between text-sm text-gray-600">
              <span>Tax</span>
              <span>₱{tax.toFixed(2)}</span>
            </div>
            {exchangeCredit > 0 && (
              <div className="flex justify-between text-sm text-orange-600 font-medium">
                <span>Exchange Credit</span>
                <span>-₱{Math.min(exchangeCredit, grossTotal).toFixed(2)}</span>
              </div>
            )}
            {pointsRedemptionAmount > 0 && (
              <div className="flex justify-between text-sm text-yellow-700 font-medium">
                <span className="flex items-center gap-1">
                  <Star className="h-3 w-3 text-yellow-500" />
                  Points Discount
                </span>
                <span>-₱{pointsRedemptionAmount.toFixed(2)}</span>
              </div>
            )}
            <Separator />
            {remainingCredit > 0 ? (
              <div className="rounded-lg border-2 border-orange-300 bg-orange-50 px-3 py-2 space-y-1">
                <div className="flex justify-between items-center">
                  <span className="text-sm font-semibold text-orange-800">Amount Due</span>
                  <span className="text-3xl font-bold text-orange-700">
                    ₱{amountDue.toFixed(2)}
                  </span>
                </div>
                <p className="text-xs text-orange-700 font-medium">
                  Add ₱{remainingCredit.toFixed(2)} more in items to consume the full exchange credit. No change will be given.
                </p>
              </div>
            ) : (
              <div className="flex justify-between items-center">
                <span className="text-lg font-semibold text-gray-900">Amount Due</span>
                <span className="text-3xl font-bold text-gray-900">
                  ₱{amountDue.toFixed(2)}
                </span>
              </div>
            )}
            {orderItems.length > 0 && (
              <div className="mt-2 pt-2 border-t border-gray-200">
                <div className="flex justify-between text-sm text-gray-500">
                  <span className="flex items-center gap-1.5">
                    Total Items
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 w-6 p-0 hover:bg-gray-100"
                      onClick={() => setShowItemCounts(!showItemCounts)}
                    >
                      {showItemCounts ? (
                        <EyeOff className="h-3.5 w-3.5 text-gray-600" />
                      ) : (
                        <Eye className="h-3.5 w-3.5 text-gray-600" />
                      )}
                    </Button>
                  </span>
                  <span className="font-medium">
                    {showItemCounts
                      ? calculateTotalSoldItemCount(
                          orderItems.map((item) => ({
                            quantity: item.quantity,
                            packPrice: item.product.packPrice,
                            packQuantity: item.product.packQuantity,
                            halfPackPrice: item.product.halfPackPrice,
                            halfPackQuantity: item.product.halfPackQuantity,
                            bundles: item.product.bundles,
                            piecePrice: item.product.price,
                          })),
                        )
                      : "•••"}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Loyalty Points Panel */}
        <div className="border-b bg-white px-4 py-3 flex-shrink-0">
          {!loyaltyCustomer ? (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide flex items-center gap-1">
                <Star className="h-3.5 w-3.5 text-yellow-500" />
                Loyalty Points
              </p>
              {/* Name combobox */}
              <div className="relative">
                <input
                  type="text"
                  value={loyaltyNameSearch}
                  onChange={(e) => handleLoyaltyNameInput(e.target.value)}
                  onFocus={() => loyaltyNameSearch.trim() && setLoyaltyDropdownOpen(true)}
                  onBlur={() => setTimeout(() => setLoyaltyDropdownOpen(false), 150)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setLoyaltyDropdownOpen(false);
                      setLoyaltyNameSearch("");
                    }
                  }}
                  placeholder="Search customer name..."
                  className="w-full h-8 px-2 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-yellow-400"
                />
                {loyaltySearchLoading && (
                  <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-gray-400">...</span>
                )}
                {loyaltyDropdownOpen && (
                  <div className="absolute z-50 top-full left-0 right-0 mt-1 bg-white border border-gray-200 rounded-md shadow-lg max-h-52 overflow-y-auto">
                    {loyaltySearchResults.length === 0 && !loyaltySearchLoading && (
                      <div className="px-3 py-2 space-y-1">
                        <p className="text-xs text-gray-500">No customer found.</p>
                        <button
                          onMouseDown={(e) => { e.preventDefault(); setRegisterCustomerName(loyaltyNameSearch.trim()); setRegisterCustomerPhone(""); setRegisterCustomerError(""); setShowRegisterCustomerDialog(true); setLoyaltyDropdownOpen(false); }}
                          className="text-xs text-yellow-700 font-medium hover:underline flex items-center gap-1"
                        >
                          <UserPlus className="h-3 w-3" /> Register new customer
                        </button>
                      </div>
                    )}
                    {loyaltySearchResults.map((c) => (
                      <button
                        key={c.id}
                        onMouseDown={(e) => { e.preventDefault(); handleSelectLoyaltyCustomer(c); }}
                        className="w-full text-left px-3 py-2 hover:bg-yellow-50 flex items-center justify-between"
                      >
                        <div>
                          <p className="text-sm font-medium text-gray-900">{c.name}</p>
                          <p className="text-xs text-gray-500">{c.phone}</p>
                        </div>
                        <span className="text-xs font-bold text-yellow-600">{c.totalPoints} pts</span>
                      </button>
                    ))}
                    {loyaltySearchResults.length > 0 && (
                      <div className="border-t px-3 py-1.5">
                        <button
                          onMouseDown={(e) => { e.preventDefault(); setRegisterCustomerName(loyaltyNameSearch.trim()); setRegisterCustomerPhone(""); setRegisterCustomerError(""); setShowRegisterCustomerDialog(true); setLoyaltyDropdownOpen(false); }}
                          className="text-xs text-yellow-700 hover:underline flex items-center gap-1"
                        >
                          <UserPlus className="h-3 w-3" /> Register new customer
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide flex items-center gap-1">
                  <Star className="h-3.5 w-3.5 text-yellow-500" />
                  Loyalty Member
                </p>
                <button
                  onClick={clearLoyaltyCustomer}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="bg-yellow-50 border border-yellow-200 rounded-lg px-3 py-2">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-semibold text-sm text-gray-900">{loyaltyCustomer.name}</p>
                    <p className="text-xs text-gray-500">{loyaltyCustomer.phone}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-lg font-bold text-yellow-600">{loyaltyCustomer.totalPoints}</p>
                    <p className="text-xs text-yellow-700">pts available</p>
                  </div>
                </div>
                {isExchangeSale && (
                  <p className="text-xs text-gray-600 mt-1">
                    Points cannot be used or earned on an exchange.
                  </p>
                )}
                {loyaltyPoints > 0 && orderItems.length > 0 && (
                  <label className="flex items-center gap-2 mt-2 pt-2 border-t border-yellow-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={usePoints}
                      onChange={(e) => setUsePoints(e.target.checked)}
                      className="h-4 w-4 accent-yellow-500 cursor-pointer"
                    />
                    <span className="text-sm font-medium text-yellow-800">
                      Use {loyaltyCustomer.totalPoints} pts
                      <span className="ml-1 text-green-700 font-bold">
                        (−₱{settle(loyaltyPoints).pointsRedeemed.toFixed(2)})
                      </span>
                    </span>
                  </label>
                )}
                {loyaltyCustomer.totalPoints === 0 && (
                  <p className="text-xs text-gray-500 mt-1">No points to redeem yet.</p>
                )}
              </div>
              {pointsToEarn > 0 && (
                <p className="text-xs text-green-700 font-medium text-center">
                  +{pointsToEarn} pts will be earned on this order
                </p>
              )}
            </div>
          )}
        </div>

        {/* Spacer */}
        <div className="flex-1" />

        {/* Payment Methods at Bottom */}
        <div className="border-t bg-white shadow-sm p-6 flex-shrink-0">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-700 uppercase tracking-wide">
                Payment Method
              </h3>
              {canPay && <KeyHint>↑ ↓</KeyHint>}
            </div>
            <div className="grid grid-cols-1 gap-3">
              {PAYMENT_METHODS.map(({ method, label, icon, iconBox, chosen }) => {
                const isNext = orderItems.length > 0 && method === nextPayment;
                return (
                  <Button
                    key={method}
                    variant="outline"
                    className={`flex h-auto items-center justify-between p-4 border-2 ${
                      isNext ? chosen : "hover:border-gray-300"
                    }`}
                    onClick={() => handlePaymentClick(method)}
                    disabled={!canPay}
                  >
                    <div className="flex items-center gap-3">
                      <div className={`flex h-10 w-10 items-center justify-center rounded-lg ${iconBox}`}>
                        {icon}
                      </div>
                      <span className="font-semibold">{label}</span>
                    </div>
                    {isNext && canPay && <KeyHint>Enter</KeyHint>}
                  </Button>
                );
              })}
            </div>
            {orderItems.length > 0 && (
              <Button
                variant="outline"
                className="w-full border-red-300 text-red-600 hover:text-red-700 hover:bg-red-50 hover:border-red-400"
                onClick={openVoidDialog}
              >
                <Ban className="h-4 w-4 mr-2" />
                Void Order
              </Button>
            )}
            {isProcessing && (
              <p className="text-center text-sm text-gray-600">
                Processing payment...
              </p>
            )}
          </div>
        </div>
      </div>

      <ProductSearchDialog
        open={showProductSearch}
        onOpenChange={setShowProductSearch}
        searchIndex={searchIndex}
        loading={!products}
        paused={showQuantityDialog}
        onSelectProduct={addToOrder}
      />

      {/* Quantity Selection Dialog */}
      <Dialog open={showQuantityDialog} onOpenChange={setShowQuantityDialog}>
        <DialogContent
          className="sm:max-w-md max-h-[min(90dvh,90vh)] flex flex-col overflow-hidden gap-3 p-4"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <DialogHeader className="flex-shrink-0 pr-6">
            <DialogTitle>Add Product</DialogTitle>
            <DialogDescription>
              Count packs, half packs, bundles, or pieces. Scan the next item to add this one and continue.
            </DialogDescription>
          </DialogHeader>
          {productToAdd && (() => {
            const priced = withPieceSurcharge(
              productToAdd,
              pieceSurcharge(productToAdd, includeConvenience, includeAddon),
            );
            const hasPack = Boolean(priced.packPrice && priced.packQuantity);
            const hasHalf = Boolean(priced.halfPackPrice && priced.halfPackQuantity);
            const hasConvenience = Boolean(
              (productToAdd.convenienceMarkupPercentage && productToAdd.convenienceMarkupPercentage > 0) ||
              (productToAdd.convenienceMarkup && productToAdd.convenienceMarkup > 0)
            );
            const convenienceText = [
              productToAdd.convenienceMarkupPercentage && productToAdd.convenienceMarkupPercentage > 0
                ? `${productToAdd.convenienceMarkupPercentage}%`
                : "",
              productToAdd.convenienceMarkup && productToAdd.convenienceMarkup > 0
                ? `₱${productToAdd.convenienceMarkup.toFixed(2)}`
                : "",
            ].filter(Boolean).join(" + ");
            return (
            <div className="min-h-0 flex-1 overflow-y-auto space-y-3 pr-1">
              <div>
                <div className="font-semibold text-gray-900">{productToAdd.name}</div>
                <div className="text-sm text-gray-500">SKU: {productToAdd.sku}</div>
              </div>

              {hasConvenience && (
                <label className="flex items-center gap-2 rounded-lg border border-purple-200 bg-purple-50 px-3 py-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeConvenience}
                    onChange={(e) => setIncludeConvenience(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-300 text-purple-600 focus:ring-purple-500"
                  />
                  <span className="font-medium text-gray-800">
                    Convenience markup ({convenienceText})
                  </span>
                  <kbd className="ml-auto px-1.5 py-0.5 bg-white border rounded text-[10px] text-gray-500">C</kbd>
                </label>
              )}

              {productToAdd.addonPrice && productToAdd.addonPrice > 0 && (
                <label className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeAddon}
                    onChange={(e) => setIncludeAddon(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span className="font-medium text-gray-800">
                    Refrigeration (+₱{productToAdd.addonPrice.toFixed(2)})
                  </span>
                  <kbd className="ml-auto px-1.5 py-0.5 bg-white border rounded text-[10px] text-gray-500">Space</kbd>
                </label>
              )}

              <SaleQuantityPicker
                quantity={quantityToAdd}
                onChange={setQuantityToAdd}
                unitPrice={priced.price}
                packPrice={priced.packPrice}
                packQuantity={priced.packQuantity}
                halfPackPrice={priced.halfPackPrice}
                halfPackQuantity={priced.halfPackQuantity}
                bundles={priced.bundles}
              />

              <p className="text-xs text-gray-500">
                ↑↓ pieces
                {hasHalf ? " · ← half pack" : ""}
                {hasPack ? " · → pack" : ""}
                {" · Enter adds · scan continues"}
              </p>
            </div>
            );
          })()}
          <DialogFooter className="flex-shrink-0">
            <Button
              variant="outline"
              onClick={() => {
                setShowQuantityDialog(false);
                setProductToAdd(null);
                setQuantityToAdd("1");
                setIncludeAddon(false);
                setIncludeConvenience(false);
                // Blur barcode input to let global listener handle next scan
                barcodeInputRef.current?.blur();
              }}
            >
              Cancel
            </Button>
            <Button
              onClick={confirmAddToOrder}
              disabled={!quantityToAdd || parseInt(quantityToAdd) <= 0}
            >
              Add to Order
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Product Selection Dialog (Multiple Barcode Matches) */}
      <Dialog open={showProductSelectionDialog} onOpenChange={setShowProductSelectionDialog}>
        <DialogContent className="sm:max-w-3xl max-h-[min(90dvh,90vh)] flex flex-col overflow-hidden gap-3 p-4">
          <DialogHeader className="flex-shrink-0">
            <div className="flex items-center justify-between">
              <div>
                <DialogTitle>Select Product</DialogTitle>
                <DialogDescription>
                  Multiple products found with this barcode. Choose one to add to order.
                </DialogDescription>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="h-8 px-3 flex items-center gap-2 flex-shrink-0"
                onClick={() => setShowItemCounts(!showItemCounts)}
              >
                {showItemCounts ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
                Stock
              </Button>
            </div>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead>SKU</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead className="text-right">Price</TableHead>
                  {showItemCounts && (
                    <TableHead className="text-right">Stock</TableHead>
                  )}
                  <TableHead className="text-center">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {matchingProducts.map((product) => (
                  <TableRow 
                    key={product.id}
                    className={showItemCounts && !hasAvailableStock(product) ? "opacity-50" : ""}
                  >
                    <TableCell className="font-medium">
                      <div>
                        {product.name}
                        {showItemCounts && !hasAvailableStock(product) && (
                          <span className="ml-2 text-xs text-red-600 font-semibold">
                            OUT OF STOCK
                          </span>
                        )}
                        {showItemCounts && hasAvailableStock(product) && matchingProducts.findIndex((p) => hasAvailableStock(p)) === matchingProducts.findIndex((p) => p.id === product.id) && (
                          <span className="ml-2 text-xs text-green-600 font-semibold">
                            ✓ HAS STOCK
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-sm">{product.sku}</TableCell>
                    <TableCell>{product.category}</TableCell>
                    <TableCell className="text-right">
                      <div>
                        <div className="font-semibold">
                          ₱{product.price.toFixed(2)}
                        </div>
                        {product.packPrice && product.packQuantity && (
                          <div className="text-xs text-green-600">
                            ₱{product.packPrice.toFixed(2)}/{product.packQuantity}pc
                          </div>
                        )}
                        {product.halfPackPrice && product.halfPackQuantity && (
                          <div className="text-xs text-indigo-500">
                            ₱{product.halfPackPrice.toFixed(2)}/{product.halfPackQuantity}pc
                          </div>
                        )}
                        {soldBundles(product.bundles).map((bundle) => (
                          <div key={bundle.quantity} className="text-xs text-violet-600">
                            ₱{bundle.price.toFixed(2)}/{bundle.quantity}pc
                          </div>
                        ))}
                      </div>
                    </TableCell>
                    {showItemCounts && (
                      <TableCell className="text-right">
                        <span className={hasAvailableStock(product) ? "text-green-600 font-semibold" : "text-red-600"}>
                          {formatStockQuantity(product)}
                        </span>
                      </TableCell>
                    )}
                    <TableCell className="text-center">
                      <Button
                        size="sm"
                        onClick={() => handleProductSelection(product)}
                        className="h-8"
                        variant={hasAvailableStock(product) ? "default" : "outline"}
                      >
                        <Plus className="h-4 w-4 mr-1" />
                        Add
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <DialogFooter className="flex-shrink-0">
            <Button
              variant="outline"
              onClick={() => {
                setShowProductSelectionDialog(false);
                setMatchingProducts([]);
                barcodeInputRef.current?.blur();
              }}
            >
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cash Payment Dialog */}
      <Dialog open={showCashDialog} onOpenChange={setShowCashDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Cash Payment</DialogTitle>
            <DialogDescription>
              Enter amount received from customer
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="flex justify-between items-center rounded-lg border bg-gray-50 px-3 py-2">
              <span className="text-sm font-medium text-gray-700">Amount Due</span>
              <span className="text-xl font-bold text-gray-900">
                ₱{amountDue.toFixed(2)}
              </span>
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">Amount Received</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">
                  ₱
                </span>
                <Input
                  type="number"
                  value={cashReceived}
                  onChange={(e) => setCashReceived(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.repeat && cashAmount >= amountDue && !isProcessing) {
                      e.preventDefault();
                      handleCheckout(PaymentMethod.CASH);
                    }
                  }}
                  placeholder="0.00"
                  className="pl-7 text-lg h-12"
                  step="0.01"
                  autoFocus
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <Button
                variant="outline"
                onClick={() => handleQuickAmount(Math.ceil(amountDue))}
                className="h-12"
              >
                ₱{Math.ceil(amountDue)}
              </Button>
              <Button
                variant="outline"
                onClick={() => handleQuickAmount(Math.ceil(amountDue / 10) * 10)}
                className="h-12"
              >
                ₱{Math.ceil(amountDue / 10) * 10}
              </Button>
              <Button
                variant="outline"
                onClick={() => handleQuickAmount(Math.ceil(amountDue / 50) * 50)}
                className="h-12"
              >
                ₱{Math.ceil(amountDue / 50) * 50}
              </Button>
            </div>
            {cashAmount >= amountDue && (
              <div className="bg-green-50 border border-green-200 rounded-lg p-4">
                <div className="flex justify-between items-center">
                  <span className="text-green-800 font-medium">Change:</span>
                  <span className="text-green-900 font-bold text-2xl">
                    ₱{change.toFixed(2)}
                  </span>
                </div>
              </div>
            )}
            {cashAmount > 0 && cashAmount < amountDue && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3">
                <p className="text-red-800 text-sm text-center">
                  Insufficient amount. Need ₱{(amountDue - cashAmount).toFixed(2)} more
                </p>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setShowCashDialog(false);
                setCashReceived("");
              }}
            >
              Cancel
            </Button>
            <Button
              onClick={() => handleCheckout(PaymentMethod.CASH)}
              disabled={cashAmount < amountDue || isProcessing}
              className="bg-green-600 hover:bg-green-700"
            >
              {isProcessing ? "Processing..." : "Complete Payment"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Card/E-Wallet Payment Dialog */}
      <Dialog open={showPaymentDialog} onOpenChange={setShowPaymentDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {selectedPaymentMethod === PaymentMethod.CARD ? "Card" : 
               selectedPaymentMethod === PaymentMethod.DIGITAL_WALLET ? "E-Wallet" : 
               "Store Credit"} Payment
            </DialogTitle>
            <DialogDescription>
              Enter customer details (optional) and confirm payment
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-gray-600">Amount Due:</span>
                <span className="font-semibold text-lg">
                  ₱{amountDue.toFixed(2)}
                </span>
              </div>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-sm font-medium text-gray-700 mb-1.5 block">
                  Reference Number <span className="text-red-500">*</span>
                </label>
                <Input
                  type="text"
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      document.getElementById('payment-customer-name')?.focus();
                    }
                  }}
                  placeholder="Enter transaction reference"
                  className="h-10"
                  autoFocus
                />
              </div>
              <div>
                <label className="text-sm font-medium text-gray-700 mb-1.5 block">
                  Customer Name <span className="text-gray-400">(Optional)</span>
                </label>
                <Input
                  id="payment-customer-name"
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      document.getElementById('payment-customer-address')?.focus();
                    }
                  }}
                  placeholder="Enter customer name"
                  className="h-10"
                />
              </div>
              <div>
                <label className="text-sm font-medium text-gray-700 mb-1.5 block">
                  Customer Address <span className="text-gray-400">(Optional)</span>
                </label>
                <Input
                  id="payment-customer-address"
                  type="text"
                  value={customerAddress}
                  onChange={(e) => setCustomerAddress(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && selectedPaymentMethod && referenceNumber.trim() && !isProcessing) {
                      e.preventDefault();
                      handleCheckout(selectedPaymentMethod);
                    }
                  }}
                  placeholder="Enter customer address"
                  className="h-10"
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setShowPaymentDialog(false);
                setSelectedPaymentMethod(null);
                setReferenceNumber("");
              }}
            >
              Cancel
            </Button>
            <Button
              onClick={() => selectedPaymentMethod && handleCheckout(selectedPaymentMethod)}
              disabled={isProcessing || !referenceNumber.trim()}
              className={
                selectedPaymentMethod === PaymentMethod.CARD
                  ? "bg-blue-600 hover:bg-blue-700"
                  : selectedPaymentMethod === PaymentMethod.DIGITAL_WALLET
                  ? "bg-purple-600 hover:bg-purple-700"
                  : "bg-gray-600 hover:bg-gray-700"
              }
            >
              {isProcessing ? "Processing..." : "Complete Payment"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Receipt Dialog */}
      <Dialog open={showReceiptDialog} onOpenChange={setShowReceiptDialog}>
        <DialogContent className="flex max-h-[min(90dvh,90vh)] flex-col overflow-hidden sm:max-w-md">
          <DialogHeader className="shrink-0">
            <DialogTitle>Order Completed</DialogTitle>
            <DialogDescription>
              Print receipt for this transaction
            </DialogDescription>
          </DialogHeader>

          {/* Change Due Banner — pinned above scrollable receipt */}
          {lastReceipt?.change && lastReceipt.change > 0 && (
            <div className="mt-2 shrink-0 rounded-lg border-2 border-green-500 bg-green-100 p-6">
              <div className="text-center">
                <p className="mb-2 text-sm font-semibold uppercase tracking-wide text-green-700">
                  Change Due
                </p>
                <p className="text-5xl font-bold text-green-700">
                  ₱{lastReceipt.change.toFixed(2)}
                </p>
              </div>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto py-4">
            {lastReceipt && (
              <Receipt
                orderNumber={lastReceipt.orderNumber}
                items={lastReceipt.items}
                subtotal={lastReceipt.subtotal}
                taxAmount={lastReceipt.taxAmount}
                discountAmount={lastReceipt.discountAmount}
                totalAmount={lastReceipt.totalAmount}
                paymentMethod={lastReceipt.paymentMethod}
                paymentReference={lastReceipt.paymentReference}
                customerName={lastReceipt.customerName}
                customerAddress={lastReceipt.customerAddress}
                cashReceived={lastReceipt.cashReceived}
                change={lastReceipt.change}
                cashierName={lastReceipt.cashierName}
                terminalName={lastReceipt.terminalName}
                dateTime={lastReceipt.dateTime}
                pointsRedeemed={lastReceipt.pointsRedeemed}
                pointsEarned={lastReceipt.pointsEarned}
                loyaltyCustomerName={lastReceipt.loyaltyCustomerName}
                onPrintComplete={() => {
                  // Optional: close dialog after print
                  // setShowReceiptDialog(false);
                }}
              />
            )}
          </div>
          <DialogFooter className="shrink-0">
            <Button
              variant="outline"
              onClick={() => setShowReceiptDialog(false)}
              className="w-full"
            >
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Void Order PIN Dialog */}
      <Dialog
        open={showVoidPinDialog}
        onOpenChange={(open) => {
          if (!open) {
            setVoidPinEntry("");
            setVoidPinError("");
            setPinAction(null);
            setItemToRemove(null);
          }
          setShowVoidPinDialog(open);
        }}
      >
        <DialogContent className="sm:max-w-xs">
          <DialogHeader>
            <DialogTitle className="text-center">Supervisor Authorization</DialogTitle>
            <DialogDescription className="text-center">
              {pinAction === "removeItem"
                ? "Enter PIN to remove this item from the order"
                : pinAction === "manualOrder"
                ? "Enter PIN to add a manual item"
                : "Enter the 4-digit void PIN to cancel this order"}
            </DialogDescription>
          </DialogHeader>
          <div className="py-2 space-y-5">
            {/* PIN dot display */}
            <div className="flex justify-center gap-3">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className={`w-12 h-12 border-2 rounded-xl flex items-center justify-center text-2xl transition-colors ${
                    i < voidPinEntry.length
                      ? voidPinError
                        ? "border-red-500 bg-red-50 text-red-600"
                        : "border-red-500 bg-red-50 text-red-600"
                      : "border-gray-300 bg-gray-50"
                  }`}
                >
                  {i < voidPinEntry.length ? "●" : ""}
                </div>
              ))}
            </div>

            {voidPinError && (
              <p className="text-center text-sm text-red-600 font-medium animate-pulse">
                {voidPinError}
              </p>
            )}

            {/* Numpad */}
            <div className="grid grid-cols-3 gap-2">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                <Button
                  key={n}
                  variant="outline"
                  className="h-14 text-xl font-semibold hover:bg-gray-100"
                  onClick={() => handleVoidPinInput(n.toString())}
                  disabled={voidPinEntry.length >= 4}
                >
                  {n}
                </Button>
              ))}
              <Button
                variant="outline"
                className="h-14 hover:bg-gray-100"
                onClick={handleVoidPinBackspace}
              >
                <Delete className="h-5 w-5" />
              </Button>
              <Button
                variant="outline"
                className="h-14 text-xl font-semibold hover:bg-gray-100"
                onClick={() => handleVoidPinInput("0")}
                disabled={voidPinEntry.length >= 4}
              >
                0
              </Button>
              <Button
                variant="ghost"
                className="h-14 text-sm text-gray-500 hover:bg-gray-100"
                onClick={() => {
                  setVoidPinEntry("");
                  setVoidPinError("");
                  setPinAction(null);
                  setItemToRemove(null);
                  setShowVoidPinDialog(false);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Manual Item Dialog */}
      <Dialog open={showManualItemDialog} onOpenChange={setShowManualItemDialog}>
        <DialogContent className="sm:max-w-md max-h-[min(90dvh,90vh)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Manual item</DialogTitle>
            <DialogDescription>
              Scan or search a product, or enter a fee that does not touch stock.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-2">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <Input
                  ref={manualItemBarcodeRef}
                  type="text"
                  value={manualItemSearch}
                  onChange={(e) => {
                    setManualItemSearch(e.target.value);
                    setManualItemBarcodeError("");
                    manualSelection.reset();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (!e.repeat) submitManualLookup();
                    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                      e.preventDefault();
                      if (manualItemSearch !== debouncedManualSearch) {
                        setDebouncedManualSearch(manualItemSearch);
                      } else if (e.key === "ArrowDown" && !manualHighlight) {
                        const [first] = manualItemSearchResults;
                        if (first) manualSelection.choose(first);
                      } else {
                        manualSelection.move(e.key === "ArrowDown" ? 1 : -1);
                      }
                    }
                  }}
                  role="combobox"
                  aria-label="Scan barcode or search name"
                  aria-expanded={manualItemSearchResults.length > 0}
                  aria-controls={manualSelection.listId}
                  aria-activedescendant={
                    manualHighlight && manualSelection.rowId(manualHighlight)
                  }
                  autoComplete="off"
                  placeholder="Scan barcode or search name"
                  className={`h-11 pl-9 ${manualItemBarcodeError ? "border-red-400 bg-red-50 focus-visible:ring-red-400" : ""}`}
                />
              </div>
              {manualItemBarcodeError && (
                <p className="text-xs text-red-600">{manualItemBarcodeError}</p>
              )}
              {manualItemRefProduct && (
                <div className="flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-gray-900">
                      {manualItemRefProduct.name}
                    </div>
                    <div className="text-xs text-green-700">
                      {manualItemQuantity || "1"} pc will come off stock
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0"
                    onClick={clearManualProductLink}
                    aria-label="Unlink product"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              )}
              {manualItemSearchResults.length > 0 && (
                <div
                  id={manualSelection.listId}
                  role="listbox"
                  aria-label="Matching products"
                  className="max-h-40 overflow-y-auto rounded-lg border divide-y"
                >
                  {manualItemSearchResults.map((product) => (
                    <button
                      key={product.id}
                      id={manualSelection.rowId(product)}
                      type="button"
                      role="option"
                      aria-selected={product === manualHighlight}
                      onClick={() => useProductReference(product)}
                      onMouseMove={() => {
                        if (product !== manualHighlight) {
                          manualSelection.choose(product);
                        }
                      }}
                      className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left ${
                        product === manualHighlight
                          ? "bg-blue-100"
                          : "hover:bg-gray-50"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium">{product.name}</div>
                        <div className="text-xs text-gray-500">{product.sku}</div>
                      </div>
                      <div className="text-right text-sm font-semibold text-gray-900">
                        ₱{product.price.toFixed(2)}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Name</label>
              <Input
                ref={manualItemNameRef}
                type="text"
                value={manualItemName}
                onChange={(e) => setManualItemName(e.target.value)}
                placeholder="Item or fee name"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    document.getElementById("manual-price-input")?.focus();
                  }
                }}
              />
              {!manualItemRefProduct && (
                <div className="flex flex-wrap gap-2">
                  {["Refrigeration fee", "Service fee"].map((preset) => (
                    <Button
                      key={preset}
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs"
                      onClick={() => setManualItemName(preset)}
                    >
                      {preset}
                    </Button>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Price</label>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setManualItemPriceType("selling")}
                  disabled={manualItemRefSellingPrice === null}
                  className={`flex flex-col items-center justify-center rounded-lg border-2 px-2 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    manualItemPriceType === "selling"
                      ? "border-green-500 bg-green-50 text-green-800"
                      : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  <span className="text-[11px] font-semibold uppercase tracking-wide">Selling</span>
                  <span className="font-bold">
                    {manualItemRefSellingPrice !== null ? `₱${manualItemRefSellingPrice.toFixed(2)}` : "—"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setManualItemPriceType("cost")}
                  disabled={manualItemRefCostPrice === null}
                  className={`flex flex-col items-center justify-center rounded-lg border-2 px-2 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    manualItemPriceType === "cost"
                      ? "border-orange-500 bg-orange-50 text-orange-800"
                      : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  <span className="text-[11px] font-semibold uppercase tracking-wide">Cost</span>
                  <span className="font-bold">
                    {manualItemRefCostPrice !== null ? `₱${manualItemRefCostPrice.toFixed(2)}` : "—"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setManualItemPriceType("custom");
                    setTimeout(() => document.getElementById("manual-price-input")?.focus(), 50);
                  }}
                  className={`flex flex-col items-center justify-center rounded-lg border-2 px-2 py-2 text-sm transition-colors ${
                    manualItemPriceType === "custom"
                      ? "border-blue-500 bg-blue-50 text-blue-800"
                      : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  <span className="text-[11px] font-semibold uppercase tracking-wide">Custom</span>
                  <span className="font-bold">Amount</span>
                </button>
              </div>
              {manualItemPriceType === "custom" && (
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">₱</span>
                  <Input
                    id="manual-price-input"
                    type="number"
                    value={manualItemPrice}
                    onChange={(e) => setManualItemPrice(e.target.value)}
                    placeholder="0.00"
                    className="pl-7"
                    step="0.01"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addManualItem();
                      }
                    }}
                  />
                </div>
              )}
            </div>

            {(() => {
              const manualUnitPrice =
                manualItemPriceType === "selling"
                  ? manualItemRefSellingPrice ?? 0
                  : manualItemPriceType === "cost"
                    ? manualItemRefCostPrice ?? 0
                    : parseFloat(manualItemPrice) || 0;
              const sellByPack = manualItemPriceType === "selling" && manualItemRefProduct;
              return (
                <SaleQuantityPicker
                  quantity={manualItemQuantity}
                  onChange={setManualItemQuantity}
                  unitPrice={manualUnitPrice}
                  packPrice={sellByPack ? manualItemRefProduct?.packPrice : undefined}
                  packQuantity={sellByPack ? manualItemRefProduct?.packQuantity : undefined}
                  halfPackPrice={sellByPack ? manualItemRefProduct?.halfPackPrice : undefined}
                  halfPackQuantity={sellByPack ? manualItemRefProduct?.halfPackQuantity : undefined}
                  bundles={sellByPack ? manualItemRefProduct?.bundles : undefined}
                />
              );
            })()}

            <p className="text-xs text-gray-500">
              {manualItemRefProduct
                ? "Linked products reduce stock at checkout."
                : "A fee with no product does not change inventory."}
            </p>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setShowManualItemDialog(false);
                setManualItemName("");
                setManualItemPrice("");
                setManualItemPriceType("custom");
                setManualItemRefSellingPrice(null);
                setManualItemRefCostPrice(null);
                setManualItemRefProduct(null);
                setManualItemQuantity("1");
                setManualItemSearch("");
                setManualItemBarcodeError("");
              }}
            >
              Cancel
            </Button>
            <Button onClick={addManualItem}>
              Add to Cart
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Register New Loyalty Customer Dialog */}
      <Dialog open={showRegisterCustomerDialog} onOpenChange={(o) => { if (!registerCustomerLoading) setShowRegisterCustomerDialog(o); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserPlus className="h-5 w-5 text-yellow-600" />
              Register Loyalty Customer
            </DialogTitle>
            <DialogDescription>
              Add a new customer to the loyalty program.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <label className="text-sm font-medium text-gray-700 mb-1 block">Full Name *</label>
              <Input
                type="text"
                value={registerCustomerName}
                onChange={(e) => setRegisterCustomerName(e.target.value)}
                placeholder="Customer full name"
                autoFocus
              />
            </div>
            <div>
              <label className="text-sm font-medium text-gray-700 mb-1 block">Phone Number *</label>
              <Input
                type="tel"
                value={registerCustomerPhone}
                onChange={(e) => setRegisterCustomerPhone(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && registerCustomerName.trim() && registerCustomerPhone.trim()) {
                    e.preventDefault();
                    handleRegisterCustomer();
                  }
                }}
                placeholder="e.g. 09171234567"
              />
            </div>
            {registerCustomerError && (
              <p className="text-sm text-red-600">{registerCustomerError}</p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowRegisterCustomerDialog(false)} disabled={registerCustomerLoading}>
              Cancel
            </Button>
            <Button
              className="bg-yellow-500 hover:bg-yellow-600 text-white"
              onClick={handleRegisterCustomer}
              disabled={!registerCustomerName.trim() || !registerCustomerPhone.trim() || registerCustomerLoading}
            >
              {registerCustomerLoading ? "Registering..." : "Register & Continue"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
