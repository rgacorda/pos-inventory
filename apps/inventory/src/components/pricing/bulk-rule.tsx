"use client";

import { useState } from "react";
import { IconDots, IconLock } from "@tabler/icons-react";
import type { BulkPricingRule } from "@pos/shared-utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { apiClient, type PricingProduct } from "@/lib/api-client";
import {
  ERROR_MESSAGES,
  showErrorFromException,
  showSuccessToast,
} from "@/lib/toast-utils";

const RULES: Record<BulkPricingRule, { label: string; saved: string }> = {
  INCLUDED: { label: "Included", saved: "is included in bulk changes" },
  EXCLUDED: {
    label: "Excluded, unless added back",
    saved: "is excluded from bulk changes",
  },
  PROTECTED: { label: "Protect price", saved: "has a protected price" },
};

/** Shown next to the name of products a bulk change leaves alone. */
export function BulkRuleBadge({ rule }: { rule: BulkPricingRule }) {
  if (rule === "INCLUDED") return null;
  return rule === "PROTECTED" ? (
    <Badge title="Bulk changes never touch this price">
      <IconLock aria-hidden /> Protected
    </Badge>
  ) : (
    <Badge variant="outline" title="Left out of bulk changes">
      Excluded
    </Badge>
  );
}

export function BulkRuleMenu({
  product,
  onChanged,
}: {
  product: PricingProduct;
  onChanged: (rule: BulkPricingRule) => void;
}) {
  const [saving, setSaving] = useState(false);

  async function change(rule: BulkPricingRule) {
    if (rule === product.bulkPricing) return;
    setSaving(true);
    try {
      await apiClient.setBulkPricingRule(product.id, rule);
      onChanged(rule);
      showSuccessToast(`${product.name} ${RULES[rule].saved}`);
    } catch (error) {
      showErrorFromException(error, ERROR_MESSAGES.UPDATE_FAILED("product"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          className="size-8"
          disabled={saving}
          aria-label={`Bulk price changes for ${product.name}`}
        >
          <IconDots />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Bulk price changes</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={product.bulkPricing}
          onValueChange={(value) => change(value as BulkPricingRule)}
        >
          {Object.entries(RULES).map(([rule, { label }]) => (
            <DropdownMenuRadioItem key={rule} value={rule}>
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
