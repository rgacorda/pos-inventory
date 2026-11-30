import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class VarianceCountItemDto {
  @IsUUID()
  productId: string;

  @IsInt()
  @Min(0)
  countedQuantity: number;

  /**
   * Stock on screen when this count was entered, including a negative
   * quantity. Stored only for a new count. A product that already has a
   * pending count keeps its original baseline.
   */
  @IsOptional()
  @IsInt()
  systemQuantity?: number;
}

export class SaveInventoryVarianceDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => VarianceCountItemDto)
  items: VarianceCountItemDto[];
}

export class UpdateVarianceWindowDto {
  /** YYYY-MM-DD, or null together with endDate to close counting. */
  @ValidateIf((_, value) => value !== null)
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  startDate: string | null;

  /** YYYY-MM-DD, or null together with startDate to close counting. */
  @ValidateIf((_, value) => value !== null)
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  endDate: string | null;
}

export class SummaryImportItemDto {
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  sku: string;

  @IsInt()
  @Min(0)
  @Max(1000000)
  quantity: number;
}

export class ApplySummaryImportDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => SummaryImportItemDto)
  items: SummaryImportItemDto[];
}

export class ApplyInventoryVarianceDto {
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  productIds?: string[];

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  skipProductIds?: string[];
}
