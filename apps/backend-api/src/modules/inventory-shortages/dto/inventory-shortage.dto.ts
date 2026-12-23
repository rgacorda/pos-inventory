import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { SHORTAGE_STATUSES } from '../../../entities/inventory-shortage.entity';
import type { ShortageStatus } from '../../../entities/inventory-shortage.entity';

export class ListShortagesDto {
  @IsISO8601()
  @IsOptional()
  startDate?: string;

  @IsISO8601()
  @IsOptional()
  endDate?: string;

  @IsIn(SHORTAGE_STATUSES)
  @IsOptional()
  status?: ShortageStatus;

  @IsUUID()
  @IsOptional()
  cashierId?: string;

  /** Matches product name, SKU, barcode, or order number. */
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

export class ShortageNoteDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  note: string;
}

export class ShortageActionDto {
  @IsString()
  @MaxLength(1000)
  @IsOptional()
  note?: string;
}

export class ResolveShortageDto extends ShortageActionDto {
  /** Also take the units still open off current stock. */
  @IsBoolean()
  @IsOptional()
  deductStock?: boolean;

  /** Units an admin counted on the shelf. Stock is corrected to match. */
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  @IsOptional()
  countedQuantity?: number;

  /** Stock the screen showed while counting. Later sales stay taken off. */
  @ValidateIf((dto: ResolveShortageDto) => dto.countedQuantity != null)
  @IsInt()
  @Min(0)
  systemQuantity?: number;

  /** The time the server sent with that stock number. */
  @IsISO8601()
  @IsOptional()
  stockReadAt?: string;

  /** How long ago that stock was read, so no clocks have to agree. */
  @IsInt()
  @Min(0)
  @Max(24 * 60 * 60 * 1000)
  @IsOptional()
  countedAgoMs?: number;
}
