import { format, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ProductFormData } from "@/lib/product-form";

type PromoFormData = Pick<
  ProductFormData,
  "isPromo" | "promoEndsOn" | "infiniteStock"
>;

interface PromoFieldsProps {
  idPrefix?: string;
  form: PromoFormData;
  onChange: (fields: Partial<PromoFormData>) => void;
}

/** When a promo product ends, besides when it is sold out. */
export function PromoLastDay({
  idPrefix = "",
  form,
  onChange,
}: PromoFieldsProps) {
  const id = `${idPrefix}promoEndsOn`;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>
        Last day of the promo{form.infiniteStock ? " *" : " (optional)"}
      </Label>
      <Input
        id={id}
        type="date"
        className="w-48"
        min={format(new Date(), "yyyy-MM-dd")}
        value={form.promoEndsOn}
        onChange={(e) => onChange({ promoEndsOn: e.target.value })}
        required={form.infiniteStock}
      />
      <p className="text-xs text-muted-foreground">
        {form.infiniteStock
          ? "Unlimited stock never runs out, so the promo needs a last day."
          : "It is still sold on this day. Leave it empty to sell until the stock runs out."}
      </p>
    </div>
  );
}

/** Turns a saved product into a promo, or back into a regular product. */
export function PromoFields({
  idPrefix = "",
  form,
  onChange,
}: PromoFieldsProps) {
  const promoId = `${idPrefix}isPromo`;
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2">
        <Checkbox
          id={promoId}
          checked={form.isPromo}
          onCheckedChange={(checked) => onChange({ isPromo: checked === true })}
        />
        <div>
          <Label htmlFor={promoId}>Promo product</Label>
          <p className="text-xs text-muted-foreground">
            Sold for a while only. It is archived automatically when its stock
            runs out or its last day is over.
          </p>
        </div>
      </div>
      {form.isPromo && (
        <div className="pl-6">
          <PromoLastDay idPrefix={idPrefix} form={form} onChange={onChange} />
        </div>
      )}
    </div>
  );
}

export function PromoBadge({
  product,
}: {
  product: { isPromo?: boolean; promoEndsOn?: string | null };
}) {
  if (!product.isPromo) return null;
  return (
    <Badge variant="secondary" className="ml-2">
      {product.promoEndsOn
        ? `Promo until ${format(parseISO(product.promoEndsOn), "MMM d, yyyy")}`
        : "Promo"}
    </Badge>
  );
}
