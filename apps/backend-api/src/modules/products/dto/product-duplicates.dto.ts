import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsOptional,
  IsUUID,
} from 'class-validator';

export class DuplicateProductsDto {
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(1000)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  productIds: string[];

  /** Only the pairs with this product. Every pair when left out. */
  @IsUUID()
  @IsOptional()
  productId?: string;
}
