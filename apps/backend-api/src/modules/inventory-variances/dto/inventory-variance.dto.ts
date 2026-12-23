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
   * quantity. Counting a product again replaces its earlier baseline.
   */
  @IsOptional()
  @IsInt()
  systemQuantity?: number;

  /** The time the server sent with that stock number. */
  @IsOptional()
  @IsDateString()
  stockReadAt?: string;

  /** How long ago the count was entered. A duration needs no matching clocks. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(30 * 24 * 60 * 60 * 1000)
  countedAgoMs?: number;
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

  /** The "Stock at count" printed next to it. */
  @IsInt({ message: 'Refresh this page, then upload the PDF again' })
  stockAtCount: number;
}

export class ApplySummaryImportDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => SummaryImportItemDto)
  items: SummaryImportItemDto[];

  /** When the PDF was printed, as returned by the preview. */
  @IsDateString(
    {},
    { message: 'Refresh this page, then upload the PDF again' },
  )
  printedAt: string;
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
