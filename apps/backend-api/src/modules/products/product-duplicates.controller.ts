import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { UserRole } from '@pos/shared-types';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { TenantGuard } from '../../auth/guards/tenant.guard';
import { DuplicateProductsDto } from './dto/product-duplicates.dto';
import { ProductDuplicatesService } from './product-duplicates.service';

/** Possible duplicates in Review. Admin only, like archiving a product. */
@Controller('product-duplicates')
@UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
@Roles(UserRole.ADMIN)
export class ProductDuplicatesController {
  constructor(private readonly service: ProductDuplicatesService) {}

  @Get()
  find(@CurrentUser() user: any) {
    return this.service.find(user);
  }

  @Post('different')
  @HttpCode(HttpStatus.NO_CONTENT)
  markDifferent(@Body() dto: DuplicateProductsDto, @CurrentUser() user: any) {
    return this.service.markDifferent(dto, user);
  }

  @Post('keep-together')
  @HttpCode(HttpStatus.NO_CONTENT)
  keepTogether(@Body() dto: DuplicateProductsDto, @CurrentUser() user: any) {
    return this.service.keepTogether(dto, user);
  }

  @Post('compare-again')
  @HttpCode(HttpStatus.NO_CONTENT)
  compareAgain(@Body() dto: DuplicateProductsDto, @CurrentUser() user: any) {
    return this.service.compareAgain(dto, user);
  }
}
