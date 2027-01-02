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

/** Makes a product temporary. The server archives it when the promo is over. */
export function PromoFields({
  idPrefix = "",
  form,
  onChange,
}: {
  idPrefix?: string;
  form: PromoFormData;
  onChange: (fields: Partial<PromoFormData>) => void;
}) {
  const promoId = `${idPrefix}isPromo`;
  const lastDayId = `${idPrefix}promoEndsOn`;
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
        <div className="space-y-2 pl-6">
          <Label htmlFor={lastDayId}>
            Last day of the promo{form.infiniteStock ? " *" : " (optional)"}
          </Label>
          <Input
            id={lastDayId}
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
