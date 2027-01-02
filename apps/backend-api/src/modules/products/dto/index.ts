import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsString,
  IsNumber,
  IsEnum,
  IsOptional,
  IsInt,
  IsBoolean,
  IsISO8601,
  Matches,
  Max,
  Min,
  IsUUID,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ProductStatus } from '@pos/shared-types';
import { MAX_BUNDLE_QUANTITY, MAX_BUNDLES, MAX_PRICE } from '@pos/shared-utils';

export class ProductBundleDto {
  @IsInt()
  @Min(2)
  @Max(MAX_BUNDLE_QUANTITY)
  quantity: number;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_PRICE)
  price: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  markupPercentage?: number | null;

  @IsNumber()
  @Min(0)
  @IsOptional()
  markupFixed?: number | null;
}

export class CreateProductDto {
  @IsString()
  sku: string;

  @IsString()
  name: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  category?: string;

  @IsNumber()
  @Min(0)
  price: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  packPrice?: number;

  @IsInt()
  @Min(0)
  @IsOptional()
  packQuantity?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  packMarkupPercentage?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  packMarkupFixed?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  halfPackPrice?: number;

  @IsInt()
  @Min(0)
  @IsOptional()
  halfPackQuantity?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  halfPackMarkupPercentage?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  halfPackMarkupFixed?: number;

  /** Replaces all of them. */
  @IsArray()
  @ArrayMaxSize(MAX_BUNDLES)
  @ArrayUnique((bundle: ProductBundleDto) => bundle.quantity)
  @ValidateNested({ each: true })
  @Type(() => ProductBundleDto)
  @IsOptional()
  bundles?: ProductBundleDto[];

  @IsNumber()
  @Min(0)
  @IsOptional()
  cost?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  markupPercentage?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  markupFixed?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  addonPrice?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  convenienceMarkupPercentage?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  convenienceMarkup?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  taxRate?: number;

  @IsInt()
  @Min(0)
  @IsOptional()
  stockQuantity?: number;

  @IsBoolean()
  @IsOptional()
  infiniteStock?: boolean;

  @IsBoolean()
  @IsOptional()
  isPromo?: boolean;

  /** Last day of the promo. */
  @Transform(({ value }) => (value === '' ? null : value))
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  @IsOptional()
  promoEndsOn?: string | null;

  @IsInt()
  @Min(0)
  @IsOptional()
  lowStockThreshold?: number;

  @IsString()
  @IsOptional()
  barcode?: string;

  @IsString()
  @IsOptional()
  imageUrl?: string;

  @IsEnum(ProductStatus)
  @IsOptional()
  status?: ProductStatus;

  @IsUUID()
  @IsOptional()
  organizationId?: string;

  @Transform(({ value }) => (value === '' ? null : value))
  @ValidateIf((_, value) => value != null && value !== '')
  @IsUUID()
  @IsOptional()
  supplierId?: string | null;
}

/** Prices the form was opened with. */
export class ExpectedPricingDto {
  @IsNumber()
  @IsOptional()
  cost?: number | null;

  @IsNumber()
  @IsOptional()
  price?: number | null;

  @IsNumber()
  @IsOptional()
  packPrice?: number | null;

  @IsNumber()
  @IsOptional()
  halfPackPrice?: number | null;

  @IsArray()
  @ArrayMaxSize(MAX_BUNDLES)
  @ValidateNested({ each: true })
  @Type(() => ProductBundleDto)
  @IsOptional()
  bundles?: ProductBundleDto[];
}

export class UpdateProductDto {
  /** When sent, the save is refused if one of these changed since. */
  @IsOptional()
  @ValidateNested()
  @Type(() => ExpectedPricingDto)
  expected?: ExpectedPricingDto;

  @IsString()
  @IsOptional()
  sku?: string;

  @IsString()
  @IsOptional()
  name?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  category?: string;

  @IsNumber()
  @Min(0)
  @IsOptional()
  price?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  packPrice?: number;

  @IsInt()
  @Min(0)
  @IsOptional()
  packQuantity?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  packMarkupPercentage?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  packMarkupFixed?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  halfPackPrice?: number;

  @IsInt()
  @Min(0)
  @IsOptional()
  halfPackQuantity?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  halfPackMarkupPercentage?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  halfPackMarkupFixed?: number;

  /** Replaces all of them. */
  @IsArray()
  @ArrayMaxSize(MAX_BUNDLES)
  @ArrayUnique((bundle: ProductBundleDto) => bundle.quantity)
  @ValidateNested({ each: true })
  @Type(() => ProductBundleDto)
  @IsOptional()
  bundles?: ProductBundleDto[];

  @IsNumber()
  @Min(0)
  @IsOptional()
  cost?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  markupPercentage?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  markupFixed?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  addonPrice?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  convenienceMarkupPercentage?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  convenienceMarkup?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  taxRate?: number;

  @IsInt()
  @Min(0)
  @IsOptional()
  stockQuantity?: number;

  @IsBoolean()
  @IsOptional()
  infiniteStock?: boolean;

  @IsBoolean()
  @IsOptional()
  isPromo?: boolean;

  /** Last day of the promo. */
  @Transform(({ value }) => (value === '' ? null : value))
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  @IsOptional()
  promoEndsOn?: string | null;

  @IsInt()
  @Min(0)
  @IsOptional()
  lowStockThreshold?: number;

  @IsString()
  @IsOptional()
  barcode?: string;

  @IsString()
  @IsOptional()
  imageUrl?: string;

  @IsEnum(ProductStatus)
  @IsOptional()
  status?: ProductStatus;

  @Transform(({ value }) => (value === '' ? null : value))
  @ValidateIf((_, value) => value != null && value !== '')
  @IsUUID()
  @IsOptional()
  supplierId?: string | null;
}
