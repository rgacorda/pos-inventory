"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Separator } from "@/components/ui/separator";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  ShoppingCart,
  Package,
  Receipt,
  ScanBarcode,
  LogOut,
  RefreshCw,
  AlertCircle,
  Settings,
  Wifi,
  WifiOff,
  Printer,
  Eye,
  EyeOff,
  Delete,
} from "lucide-react";
import { useTodaysOrders } from "@/hooks/useDatabase";
import { useOnlineStatus } from "@/hooks/useOnlineStatus";
import { useState, useEffect, useMemo } from "react";
import { dbHelpers, ReceiptPaperSize } from "@/lib/db";
import { syncService, apiClient } from "@/lib/api-client";
import {
  showSuccessToast,
  showErrorToast,
  SUCCESS_MESSAGES,
  ERROR_MESSAGES,
} from "@/lib/toast-utils";
import { TestPrinterDialog } from "@/components/test-printer-dialog";
import { formatCurrency } from "@pos/shared-utils";
import { OrderStatus } from "@pos/shared-types";
import {
  getCurrentCashier,
  getTodaysLoggedInCashiers,
  recordLoggedInCashier,
  SessionCashier,
} from "@/lib/session-cashiers";

export function Sidebar() {
  const pathname = usePathname();
  const todaysOrders = useTodaysOrders();
  const isOnline = useOnlineStatus();
  const [failedCount, setFailedCount] = useState({
    failed: 0,
    pending: 0,
    total: 0,
  });
  const [isRetrying, setIsRetrying] = useState(false);
  const [terminalId, setTerminalId] = useState<string>("");
  const [newTerminalId, setNewTerminalId] = useState<string>("");
  const [isTerminalDialogOpen, setIsTerminalDialogOpen] = useState(false);
  const [availableTerminals, setAvailableTerminals] = useState<any[]>([]);
  const [isLoadingTerminals, setIsLoadingTerminals] = useState(false);
  const [showSales, setShowSales] = useState(false);
  const [hideTimeout, setHideTimeout] = useState<NodeJS.Timeout | null>(null);
  const [newVoidPin, setNewVoidPin] = useState<string>("");
  const [voidPinSaved, setVoidPinSaved] = useState(false);
  const [voidPinError, setVoidPinError] = useState<string>("");
  const [paperSize, setPaperSize] = useState<ReceiptPaperSize>("80mm");
  const [roundUpAmountDue, setRoundUpAmountDue] = useState(true);
  const [loggedInCashiers, setLoggedInCashiers] = useState<SessionCashier[]>([]);
  const [currentCashierId, setCurrentCashierId] = useState<string | null>(null);

  useEffect(() => {
    const refreshCashiers = () => {
      const current = getCurrentCashier();
      if (current) recordLoggedInCashier(current);
      setCurrentCashierId(current?.id ?? null);
      setLoggedInCashiers(getTodaysLoggedInCashiers());
    };
    refreshCashiers();
    const interval = setInterval(refreshCashiers, 10000);
    return () => clearInterval(interval);
  }, []);

  const salesByCashier = useMemo(() => {
    const byId = new Map<string, { id: string; name: string; total: number }>();

    for (const cashier of loggedInCashiers) {
      byId.set(cashier.id, { id: cashier.id, name: cashier.name, total: 0 });
    }

    for (const order of todaysOrders ?? []) {
      if (order.status === OrderStatus.VOID) continue;
      const id = order.cashierId || "unknown";
      const existing = byId.get(id);
      const name = existing?.name || order.cashierName || "Unknown";
      byId.set(id, {
        id,
        name,
        total: (existing?.total ?? 0) + (Number(order.totalAmount) || 0),
      });
    }

    const cashiers = Array.from(byId.values()).sort((a, b) => {
      if (a.id === currentCashierId) return -1;
      if (b.id === currentCashierId) return 1;
      return a.name.localeCompare(b.name);
    });

    const total = cashiers.reduce((sum, cashier) => sum + cashier.total, 0);
    return { cashiers, total };
  }, [todaysOrders, loggedInCashiers, currentCashierId]);

  // Check for failed items on mount and periodically
  useEffect(() => {
    const checkFailedItems = async () => {
      const counts = await dbHelpers.getFailedItemsCount();
      setFailedCount(counts);
    };

    checkFailedItems();
    const interval = setInterval(checkFailedItems, 10000); // Check every 10 seconds

    return () => clearInterval(interval);
  }, []);

  // Also refresh counts when todaysOrders changes (e.g., after voiding)
  useEffect(() => {
    const refreshCounts = async () => {
      const counts = await dbHelpers.getFailedItemsCount();
      setFailedCount(counts);
    };
    
    if (todaysOrders !== null) {
      refreshCounts();
    }
  }, [todaysOrders]);

  // Load terminal ID on mount
  useEffect(() => {
    const loadTerminalId = async () => {
      const id = await dbHelpers.getTerminalId();
      setTerminalId(id || "Not Set");
      setNewTerminalId(id || "");
    };
    loadTerminalId();
  }, []);

  // Load receipt printer paper size and round-up setting on mount
  useEffect(() => {
    const loadDeviceSettings = async () => {
      setPaperSize(await dbHelpers.getPaperSize());
      setRoundUpAmountDue(await dbHelpers.getRoundUpAmountDue());
    };
    loadDeviceSettings();
  }, []);

  // Fetch available terminals when dialog opens and online
  useEffect(() => {
    if (isTerminalDialogOpen && isOnline) {
      const fetchTerminals = async () => {
        setIsLoadingTerminals(true);
        try {
          const terminals = await apiClient.getTerminals();
          setAvailableTerminals(terminals);
        } catch (error) {
          console.error("Failed to fetch terminals:", error);
          showErrorToast(ERROR_MESSAGES.LOAD_FAILED("terminals"), {
            description: "Unable to fetch available terminals from server.",
          });
        } finally {
          setIsLoadingTerminals(false);
        }
      };
      fetchTerminals();
    }
  }, [isTerminalDialogOpen, isOnline]);

  const handleRetrySync = async () => {
    setIsRetrying(true);
    try {
      const success = await syncService.retryFailedSync();
      const counts = await dbHelpers.getFailedItemsCount();
      setFailedCount(counts);
      if (!success) {
        showErrorToast(ERROR_MESSAGES.SYNC_FAILED("transactions"), {
          description: "Unable to sync. Check your connection and try again.",
        });
      } else if (counts.failed > 0) {
        showErrorToast(ERROR_MESSAGES.SYNC_FAILED("transactions"), {
          description: `${counts.failed} transaction${counts.failed === 1 ? "" : "s"} still could not sync.`,
        });
      } else {
        showSuccessToast(SUCCESS_MESSAGES.SYNCED("Transactions"), {
          description: "All pending and failed transactions have been synced.",
        });
      }
    } catch (error) {
      showErrorToast("Sync Error", {
        description: "An error occurred while retrying sync.",
      });
    } finally {
      setIsRetrying(false);
    }
  };

  const handleSaveTerminalId = async () => {
    if (!newTerminalId.trim()) {
      showErrorToast(ERROR_MESSAGES.REQUIRED_FIELD("Terminal ID"), {
        description: "Please enter a valid terminal ID.",
      });
      return;
    }
    try {
      await dbHelpers.setTerminalId(newTerminalId.trim());
      setTerminalId(newTerminalId.trim());
      setIsTerminalDialogOpen(false);
      showSuccessToast(SUCCESS_MESSAGES.UPDATED("Terminal ID"), {
        description: `Terminal ID set to: ${newTerminalId.trim()}`,
      });
    } catch (error) {
      showErrorToast(ERROR_MESSAGES.UPDATE_FAILED("terminal ID"), {
        description: "Unable to update terminal ID.",
      });
    }
  };

  const handleSaveVoidPin = async () => {
    if (newVoidPin.length !== 4) {
      setVoidPinError("PIN must be exactly 4 digits.");
      return;
    }
    try {
      await dbHelpers.setVoidPin(newVoidPin);
      setNewVoidPin("");
      setVoidPinError("");
      setVoidPinSaved(true);
      setTimeout(() => setVoidPinSaved(false), 3000);
    } catch {
      setVoidPinError("Failed to save PIN. Try again.");
    }
  };

  const handleSelectPaperSize = async (size: ReceiptPaperSize) => {
    if (size === paperSize) return;
    try {
      await dbHelpers.setPaperSize(size);
      setPaperSize(size);
      showSuccessToast(SUCCESS_MESSAGES.UPDATED("Receipt printer"), {
        description: `Receipts will now print on ${size} paper.`,
      });
    } catch (error) {
      showErrorToast(ERROR_MESSAGES.UPDATE_FAILED("printer paper size"), {
        description: "Unable to update receipt printer setting.",
      });
    }
  };

  const handleToggleRoundUpAmountDue = async (enabled: boolean) => {
    if (enabled === roundUpAmountDue) return;
    try {
      await dbHelpers.setRoundUpAmountDue(enabled);
      setRoundUpAmountDue(enabled);
      showSuccessToast(SUCCESS_MESSAGES.UPDATED("Amount due rounding"), {
        description: enabled
          ? "The amount due will round up to the next peso."
          : "Customers will be charged the exact amount due.",
      });
    } catch (error) {
      showErrorToast(ERROR_MESSAGES.UPDATE_FAILED("amount due rounding"), {
        description: "Unable to update round-up setting.",
      });
    }
  };

  const toggleSalesVisibility = () => {
    // Clear existing timeout
    if (hideTimeout) {
      clearTimeout(hideTimeout);
    }

    // Toggle visibility
    setShowSales(!showSales);

    // Set auto-hide timeout only when showing
    if (!showSales) {
      const timeout = setTimeout(() => {
        setShowSales(false);
      }, 3000); // Hide after 3 seconds
      setHideTimeout(timeout);
    }
  };

  // Cleanup timeout on unmount
  useEffect(() => {
    return () => {
      if (hideTimeout) {
        clearTimeout(hideTimeout);
      }
    };
  }, [hideTimeout]);

  // Keyboard support for the void PIN numpad when the settings dialog is open
  useEffect(() => {
    if (!isTerminalDialogOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Skip if user is focused on a text input (e.g. terminal ID field)
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;

      if (e.key >= "0" && e.key <= "9") {
        setNewVoidPin((prev) => {
          if (prev.length >= 4) return prev;
          setVoidPinError("");
          setVoidPinSaved(false);
          return prev + e.key;
        });
      } else if (e.key === "Backspace" || e.key === "Delete") {
        setNewVoidPin((prev) => prev.slice(0, -1));
        setVoidPinError("");
      } else if (e.key === "Enter") {
        // Trigger save — handled via handleSaveVoidPin which reads current state
        document.getElementById("void-pin-set-btn")?.click();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isTerminalDialogOpen]);

  // Reset PIN entry when settings dialog closes
  useEffect(() => {
    if (!isTerminalDialogOpen) {
      setNewVoidPin("");
      setVoidPinError("");
      setVoidPinSaved(false);
    }
  }, [isTerminalDialogOpen]);

  return (
    <div className="flex w-64 flex-col border-r bg-white">
      <div className="border-b p-4">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-semibold text-gray-800">🏪 AR-POS</h2>
          <div className="flex items-center gap-1.5">
            {isOnline ? (
              <Wifi className="h-4 w-4 text-green-600" />
            ) : (
              <WifiOff className="h-4 w-4 text-red-600" />
            )}
            <span
              className={`text-xs font-medium ${isOnline ? "text-green-600" : "text-red-600"}`}
            >
              {isOnline ? "Online" : "Offline"}
            </span>
          </div>
        </div>
        <div className="flex items-center justify-between text-xs">
          <div className="flex-1 min-w-0">
            <p className="text-gray-500 mb-0.5">Terminal:</p>
            <p className="text-gray-900 font-mono font-medium truncate">
              {terminalId}
            </p>
          </div>
          <Dialog
            open={isTerminalDialogOpen}
            onOpenChange={setIsTerminalDialogOpen}
          >
            <DialogTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0 ml-2 flex-shrink-0"
              >
                <Settings className="h-4 w-4" />
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Settings</DialogTitle>
                <DialogDescription>
                  {isOnline
                    ? "Select a registered terminal and configure this device."
                    : "Enter a terminal ID manually (Offline mode) and configure this device."}
                </DialogDescription>
              </DialogHeader>
              <div className="py-4">
                {!isOnline ? (
                  <div className="space-y-3">
                    <div className="flex items-center gap-2 text-xs text-amber-600 bg-amber-50 p-2 rounded">
                      <WifiOff className="h-4 w-4" />
                      <span>Offline: Manual entry only</span>
                    </div>
                    <Input
                      placeholder="e.g., TERMINAL-001"
                      value={newTerminalId}
                      onChange={(e) => setNewTerminalId(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          handleSaveTerminalId();
                        }
                      }}
                    />
                  </div>
                ) : isLoadingTerminals ? (
                  <div className="text-center text-gray-500 py-4">
                    Loading terminals...
                  </div>
                ) : availableTerminals.length === 0 ? (
                  <div className="space-y-3">
                    <div className="text-center text-gray-500 py-4">
                      <p className="text-sm mb-2">No terminals registered</p>
                      <p className="text-xs">
                        Please contact administrator to register terminals
                      </p>
                    </div>
                    <div className="text-xs text-gray-600">
                      <p className="mb-2">Or enter manually:</p>
                      <Input
                        placeholder="e.g., TERMINAL-001"
                        value={newTerminalId}
                        onChange={(e) => setNewTerminalId(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            handleSaveTerminalId();
                          }
                        }}
                      />
                    </div>
                  </div>
                ) : (
                  <Select
                    value={newTerminalId}
                    onValueChange={setNewTerminalId}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select a terminal" />
                    </SelectTrigger>
                    <SelectContent>
                      {availableTerminals.map((terminal) => (
                        <SelectItem
                          key={terminal.id}
                          value={terminal.terminalId}
                        >
                          {terminal.terminalId}
                          {terminal.location && ` - ${terminal.location}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
              <div className="pt-2">
                <Separator className="mb-4" />
                <p className="text-sm font-medium text-gray-700 mb-1">
                  Receipt Printer
                </p>
                <p className="text-xs text-gray-500 mb-3">
                  Choose your thermal printer&apos;s paper size. This stays
                  saved on this device until you change it again.
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    variant={paperSize === "58mm" ? "default" : "outline"}
                    className="h-14 flex flex-col items-center justify-center gap-0.5"
                    onClick={() => handleSelectPaperSize("58mm")}
                  >
                    <span className="text-sm font-semibold">58mm</span>
                    <span className="text-[10px] opacity-80">
                      Narrow roll
                    </span>
                  </Button>
                  <Button
                    type="button"
                    variant={paperSize === "80mm" ? "default" : "outline"}
                    className="h-14 flex flex-col items-center justify-center gap-0.5"
                    onClick={() => handleSelectPaperSize("80mm")}
                  >
                    <span className="text-sm font-semibold">80mm</span>
                    <span className="text-[10px] opacity-80">Wide roll</span>
                  </Button>
                </div>
              </div>

              <div className="pt-2">
                <Separator className="mb-4" />
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-700 mb-1">
                      Round up amount due
                    </p>
                    <p className="text-xs text-gray-500">
                      Round only the final amount due up to the next whole
                      peso. Extra cents are added to one item so line totals
                      still match. Default is on.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={roundUpAmountDue}
                    aria-label="Round up amount due"
                    onClick={() => handleToggleRoundUpAmountDue(!roundUpAmountDue)}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors ${
                      roundUpAmountDue ? "bg-blue-600" : "bg-gray-300"
                    }`}
                  >
                    <span
                      className={`pointer-events-none absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                        roundUpAmountDue ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </button>
                </div>
              </div>

              <div className="pt-2">
                <Separator className="mb-4" />
                <p className="text-sm font-medium text-gray-700 mb-1">Change Void PIN</p>
                <p className="text-xs text-gray-500 mb-3">
                  4-digit PIN required to void orders at the POS (default: 0000).
                  Use numpad or keyboard digits.
                </p>

                {/* PIN dot indicators */}
                <div className="flex justify-center gap-3 mb-3">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className={`w-10 h-10 border-2 rounded-lg flex items-center justify-center text-xl transition-colors ${
                        i < newVoidPin.length
                          ? voidPinSaved
                            ? "border-green-500 bg-green-50 text-green-600"
                            : "border-blue-500 bg-blue-50 text-blue-600"
                          : "border-gray-300 bg-gray-50"
                      }`}
                    >
                      {i < newVoidPin.length ? "●" : ""}
                    </div>
                  ))}
                </div>

                {voidPinError && (
                  <p className="text-xs text-red-600 text-center mb-2">{voidPinError}</p>
                )}
                {voidPinSaved && (
                  <p className="text-xs text-green-600 text-center mb-2">✓ Void PIN updated</p>
                )}

                {/* Numpad */}
                <div className="grid grid-cols-3 gap-1.5">
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                    <Button
                      key={n}
                      variant="outline"
                      size="sm"
                      className="h-10 text-base font-semibold"
                      disabled={newVoidPin.length >= 4}
                      onClick={() => {
                        if (newVoidPin.length < 4) {
                          setNewVoidPin((prev) => prev + n.toString());
                          setVoidPinError("");
                          setVoidPinSaved(false);
                        }
                      }}
                    >
                      {n}
                    </Button>
                  ))}
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-10"
                    onClick={() => {
                      setNewVoidPin((prev) => prev.slice(0, -1));
                      setVoidPinError("");
                    }}
                  >
                    <Delete className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-10 text-base font-semibold"
                    disabled={newVoidPin.length >= 4}
                    onClick={() => {
                      if (newVoidPin.length < 4) {
                        setNewVoidPin((prev) => prev + "0");
                        setVoidPinError("");
                        setVoidPinSaved(false);
                      }
                    }}
                  >
                    0
                  </Button>
                  <Button
                    id="void-pin-set-btn"
                    size="sm"
                    className="h-10 text-xs bg-blue-600 hover:bg-blue-700 text-white"
                    disabled={newVoidPin.length !== 4}
                    onClick={handleSaveVoidPin}
                  >
                    Set PIN
                  </Button>
                </div>
              </div>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => setIsTerminalDialogOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  onClick={handleSaveTerminalId}
                  disabled={!newTerminalId}
                >
                  Save
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <nav className="flex-1 p-4">
        <div className="space-y-2">
          <Link href="/">
            <div
              className={`flex items-center gap-3 rounded-lg p-3 transition-colors ${
                pathname === "/"
                  ? "border-l-4 border-gray-900 bg-gray-50 text-gray-900 font-medium"
                  : "hover:bg-gray-100 text-gray-700 border-l-4 border-transparent"
              }`}
            >
              <ShoppingCart className="h-5 w-5" />
              <span className="text-sm">Point of Sale</span>
            </div>
          </Link>
          <Link href="/transactions">
            <div
              className={`flex items-center gap-3 rounded-lg p-3 transition-colors ${
                pathname === "/transactions"
                  ? "border-l-4 border-gray-900 bg-gray-50 text-gray-900 font-medium"
                  : "hover:bg-gray-100 text-gray-700 border-l-4 border-transparent"
              }`}
            >
              <Receipt className="h-5 w-5" />
              <span className="text-sm">Transactions</span>
            </div>
          </Link>
          <Link href="/scan">
            <div
              className={`flex items-center gap-3 rounded-lg p-3 transition-colors ${
                pathname === "/scan"
                  ? "border-l-4 border-gray-900 bg-gray-50 text-gray-900 font-medium"
                  : "hover:bg-gray-100 text-gray-700 border-l-4 border-transparent"
              }`}
            >
              <ScanBarcode className="h-5 w-5" />
              <span className="text-sm">Scan Receipt</span>
            </div>
          </Link>
          <Link href="/products">
            <div
              className={`flex items-center gap-3 rounded-lg p-3 transition-colors ${
                pathname === "/products"
                  ? "border-l-4 border-gray-900 bg-gray-50 text-gray-900 font-medium"
                  : "hover:bg-gray-100 text-gray-700 border-l-4 border-transparent"
              }`}
            >
              <Package className="h-5 w-5" />
              <span className="text-sm">Manual Items</span>
            </div>
          </Link>
        </div>
      </nav>

      <div className="border-t p-4">
        {/* Sync Status - Only show for errors, not pending */}
        {failedCount.failed > 0 && (
          <div className="mb-4">
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 mb-2">
              <div className="flex items-start gap-2 mb-2">
                <AlertCircle className="h-4 w-4 text-red-600 mt-0.5" />
                <div className="flex-1">
                  <p className="text-xs font-medium text-red-900">
                    {failedCount.failed} Failed Sync
                    {failedCount.failed > 1 ? "s" : ""}
                  </p>
                  <p className="text-xs text-red-700 mt-0.5">
                    Transactions need to be retried
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                onClick={handleRetrySync}
                disabled={isRetrying}
                className="w-full bg-red-600 hover:bg-red-700 text-white"
              >
                {isRetrying ? (
                  <>
                    <RefreshCw className="h-3 w-3 mr-1 animate-spin" />
                    Syncing...
                  </>
                ) : (
                  <>
                    <RefreshCw className="h-3 w-3 mr-1" />
                    Retry Sync
                  </>
                )}
              </Button>
            </div>
          </div>
        )}

        {/* Today's sales by logged-in cashier, then the terminal total */}
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 mb-3">
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs font-medium text-blue-700">Today&apos;s Sales</p>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 w-6 p-0 hover:bg-blue-100"
              onClick={toggleSalesVisibility}
            >
              {showSales ? (
                <EyeOff className="h-3.5 w-3.5 text-blue-600" />
              ) : (
                <Eye className="h-3.5 w-3.5 text-blue-600" />
              )}
            </Button>
          </div>
          <div className="max-h-36 space-y-1.5 overflow-y-auto">
            {salesByCashier.cashiers.map((cashier) => (
              <div
                key={cashier.id}
                className="flex items-center justify-between gap-2"
              >
                <p className="text-xs text-blue-800 truncate">
                  {cashier.name}
                  {cashier.id === currentCashierId ? " (You)" : ""}
                </p>
                <p className="text-sm font-semibold text-blue-900 shrink-0">
                  {showSales ? formatCurrency(cashier.total) : "••••"}
                </p>
              </div>
            ))}
          </div>
          <div className="mt-2 border-t border-blue-200 pt-2 flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-blue-800">Total</p>
            <p className="text-lg font-semibold text-blue-900">
              {showSales ? formatCurrency(salesByCashier.total) : "••••••"}
            </p>
          </div>
        </div>

        {/* Test Printer */}
        <TestPrinterDialog>
          <div className="hover:bg-gray-100 hover:text-gray-900 flex cursor-pointer items-center gap-3 rounded-lg p-3 text-gray-700 transition-colors mb-2">
            <Printer className="h-5 w-5" />
            <span className="text-sm">Test Printer</span>
          </div>
        </TestPrinterDialog>

        <div
          onClick={() => {
            apiClient.logout();
            window.location.href = "/login";
          }}
          className="hover:bg-gray-100 hover:text-gray-900 flex cursor-pointer items-center gap-3 rounded-lg p-3 text-gray-700 transition-colors"
        >
          <LogOut className="h-5 w-5" />
          <span className="text-sm">Logout</span>
        </div>
      </div>
    </div>
  );
}
