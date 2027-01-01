import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  ADJUSTMENT_TYPES,
  BULK_PRICING_RULES,
  FIXED_FORMATS,
  MAX_BUNDLES,
  MAX_PRICE,
  PRICE_FORMAT_GROUPS,
  PRICE_FORMAT_PATTERN,
} from '@pos/shared-utils';
import type {
  AdjustmentType,
  BulkPricingRule,
  PriceFormat,
  PriceFormatGroup,
} from '@pos/shared-utils';

const MONEY = { maxDecimalPlaces: 2 };

export class BulkPriceDto {
  @Matches(PRICE_FORMAT_PATTERN)
  format: PriceFormat;

  /** Price, cost, and new price exactly as the preview showed them. */
  @IsNumber(MONEY)
  expectedPrice: number;

  @ValidateIf((_, value) => value !== null)
  @IsNumber(MONEY)
  expectedCost: number | null;

  @IsNumber(MONEY)
  @Min(0.01)
  @Max(MAX_PRICE)
  newPrice: number;
}

export class BulkProductDto {
  @IsUUID()
  productId: string;

  /** Set when an admin confirmed changing an excluded product. */
  @IsBoolean()
  @IsOptional()
  overrideExclusion?: boolean;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(FIXED_FORMATS.length + MAX_BUNDLES)
  @ArrayUnique((price: BulkPriceDto) => price.format)
  @ValidateNested({ each: true })
  @Type(() => BulkPriceDto)
  prices: BulkPriceDto[];
}

export class ApplyAdjustmentDto {
  /** Made by the page for each confirmation. */
  @IsUUID()
  id: string;

  /** Empty for products without a category. */
  @IsString()
  @MaxLength(255)
  category: string;

  @IsIn(ADJUSTMENT_TYPES)
  type: AdjustmentType;

  @IsNumber(MONEY)
  value: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsIn(PRICE_FORMAT_GROUPS, { each: true })
  formats: PriceFormatGroup[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10_000)
  @ValidateNested({ each: true })
  @Type(() => BulkProductDto)
  products: BulkProductDto[];

  @IsString()
  @MaxLength(1000)
  @IsOptional()
  note?: string;
}

export class BulkPricingRuleDto {
  @IsIn(BULK_PRICING_RULES)
  rule: BulkPricingRule;
}

export class SalesPeriodDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(366)
  days: number;
}
