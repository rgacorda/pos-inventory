"use client";

import { useState, type FormEvent } from "react";
import type { MarginThresholds } from "@pos/shared-utils";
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
import { apiClient } from "@/lib/api-client";
import {
  ERROR_MESSAGES,
  showErrorFromException,
  showSuccessToast,
} from "@/lib/toast-utils";

const FIELDS: Array<{ key: keyof MarginThresholds; label: string }> = [
  { key: "critical", label: "Critical below (%)" },
  { key: "low", label: "Low below (%)" },
  { key: "good", label: "Good from (%)" },
];

/** Mounted while open, so it always starts from the saved limits. */
export function MarginThresholdsDialog({
  thresholds,
  onClose,
  onSaved,
}: {
  thresholds: MarginThresholds;
  onClose: () => void;
  onSaved: (next: MarginThresholds) => void;
}) {
  const [values, setValues] = useState({
    critical: String(thresholds.critical),
    low: String(thresholds.low),
    good: String(thresholds.good),
  });
  const [saving, setSaving] = useState(false);
  const next = {
    critical: Number(values.critical),
    low: Number(values.low),
    good: Number(values.good),
  };
  const valid =
    next.critical > 0 && next.critical < next.low && next.low < next.good && next.good <= 99;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      onSaved(await apiClient.saveMarginThresholds(next));
      showSuccessToast("Margin levels saved");
      onClose();
    } catch (error) {
      showErrorFromException(error, ERROR_MESSAGES.UPDATE_FAILED("margin levels"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Margin levels</DialogTitle>
            <DialogDescription>
              These set the colours and filters for everyone in the store. They do
              not change any price.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-3">
            {FIELDS.map(({ key, label }) => (
              <div key={key} className="space-y-2">
                <Label htmlFor={`margin-${key}`}>{label}</Label>
                <Input
                  id={`margin-${key}`}
                  type="number"
                  step="0.01"
                  min="0.01"
                  max="99"
                  required
                  value={values[key]}
                  onChange={(event) =>
                    setValues({ ...values, [key]: event.target.value })
                  }
                />
              </div>
            ))}
          </div>
          {!valid ? (
            <p className="text-sm text-red-600">
              Each limit has to be higher than the one before it.
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !valid}>
              {saving ? "Saving…" : "Save levels"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
