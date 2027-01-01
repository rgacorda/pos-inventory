import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  FIXED_FORMATS,
  MAX_BUNDLES,
  MAX_PRICE,
  PRICE_FORMAT_GROUPS,
  PRICE_FORMAT_PATTERN,
} from '@pos/shared-utils';
import type { PriceFormat, PriceFormatGroup } from '@pos/shared-utils';
import { PRICE_CHANGE_METHODS } from '../../../entities/price-change.entity';
import type { PriceChangeMethod } from '../../../entities/price-change.entity';

const MONEY = { maxDecimalPlaces: 2 };

export class PriceEditDto {
  @Matches(PRICE_FORMAT_PATTERN)
  format: PriceFormat;

  /** The price on screen when it was edited. */
  @IsNumber(MONEY)
  expectedPrice: number;

  @IsNumber(MONEY)
  @Min(0.01)
  @Max(MAX_PRICE)
  newPrice: number;
}

class ProductPricesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(FIXED_FORMATS.length + MAX_BUNDLES)
  @ValidateNested({ each: true })
  @Type(() => PriceEditDto)
  changes: PriceEditDto[];

  /** The unit cost the new margins were worked out from. */
  @IsNumber(MONEY)
  expectedCost: number;
}

export class ChangePricesDto extends ProductPricesDto {
  @IsString()
  @MaxLength(1000)
  @IsOptional()
  note?: string;
}

export class ListedProductPricesDto extends ProductPricesDto {
  @IsUUID()
  productId: string;
}

export class ChangeAllPricesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10_000)
  @ArrayUnique((item: ListedProductPricesDto) => item.productId)
  @ValidateNested({ each: true })
  @Type(() => ListedProductPricesDto)
  products: ListedProductPricesDto[];

  /** Saved with every price. */
  @IsString()
  @MaxLength(1000)
  @IsOptional()
  note?: string;
}

export class RestorePriceDto {
  /** The current price shown when the restore was confirmed. */
  @IsNumber(MONEY)
  expectedPrice: number;

  @IsString()
  @MaxLength(1000)
  @IsOptional()
  note?: string;
}

export class MarginThresholdsDto {
  @IsNumber(MONEY)
  @Min(0.01)
  @Max(99)
  critical: number;

  @IsNumber(MONEY)
  @Min(0.01)
  @Max(99)
  low: number;

  @IsNumber(MONEY)
  @Min(0.01)
  @Max(99)
  good: number;
}

export class ListPriceChangesDto {
  @IsISO8601()
  @IsOptional()
  startDate?: string;

  @IsISO8601()
  @IsOptional()
  endDate?: string;

  @IsIn(PRICE_CHANGE_METHODS)
  @IsOptional()
  method?: PriceChangeMethod;

  /** BUNDLE is every bundle size. */
  @IsIn(PRICE_FORMAT_GROUPS)
  @IsOptional()
  format?: PriceFormatGroup;

  @IsUUID()
  @IsOptional()
  productId?: string;

  /** Every price changed in one save or one bulk adjustment. */
  @IsUUID()
  @IsOptional()
  batchId?: string;

  /** Matches product name, SKU, category, or the person. */
  @IsString()
  @MaxLength(200)
  @IsOptional()
  search?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  page?: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit?: number;
}
