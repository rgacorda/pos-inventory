"use client";

import { useState } from "react";
import { apiClient } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ERROR_MESSAGES,
  showErrorFromException,
  showSuccessToast,
  SUCCESS_MESSAGES,
} from "@/lib/toast-utils";

const EMPTY = { name: "", contactNumber: "", email: "" };

/** Adds a supplier on top of the product form. */
export function CreateSupplierDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Reloads the suppliers and selects this one. */
  onCreated: (supplierId: string) => Promise<void>;
}) {
  const [form, setForm] = useState(EMPTY);

  const handleCreate = async () => {
    if (!form.name.trim()) {
      showErrorFromException(new Error("Supplier name is required"), "Validation Error");
      return;
    }

    try {
      const saved = await apiClient.createSupplier(form);
      showSuccessToast(SUCCESS_MESSAGES.CREATED("Supplier"));
      await onCreated(saved.id);
      onOpenChange(false);
      setForm(EMPTY);
    } catch (error) {
      showErrorFromException(error, ERROR_MESSAGES.CREATE_FAILED("supplier"));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add New Supplier</DialogTitle>
          <DialogDescription>
            Quickly add a supplier without leaving this page. You can fill in
            more details later from the Suppliers page.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-4">
          <div className="space-y-2">
            <Label>Supplier Name *</Label>
            <Input
              value={form.name}
              onChange={(e) =>
                setForm({ ...form, name: e.target.value })
              }
              placeholder="Enter supplier name"
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label>Contact Number</Label>
            <Input
              value={form.contactNumber}
              onChange={(e) =>
                setForm({ ...form, contactNumber: e.target.value })
              }
              placeholder="Optional"
            />
          </div>
          <div className="space-y-2">
            <Label>Email</Label>
            <Input
              type="email"
              value={form.email}
              onChange={(e) =>
                setForm({ ...form, email: e.target.value })
              }
              placeholder="Optional"
            />
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              onOpenChange(false);
              setForm(EMPTY);
            }}
          >
            Cancel
          </Button>
          <Button onClick={handleCreate}>Add Supplier</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
