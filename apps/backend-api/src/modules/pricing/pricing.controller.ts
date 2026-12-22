import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { UserRole } from '@pos/shared-types';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { TenantGuard } from '../../auth/guards/tenant.guard';
import {
  ChangePricesDto,
  ListPriceChangesDto,
  MarginThresholdsDto,
  RestorePriceDto,
} from './dto/pricing.dto';
import { PricingService } from './pricing.service';

@Controller('pricing')
@UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
@Roles(UserRole.ADMIN, UserRole.MANAGER)
export class PricingController {
  constructor(private readonly service: PricingService) {}

  @Get('products')
  products(@CurrentUser() user: any) {
    return this.service.products(user);
  }

  @Post('products/:id/prices')
  changePrices(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangePricesDto,
    @CurrentUser() user: any,
  ) {
    return this.service.changePrices(id, dto, user);
  }

  @Get('thresholds')
  thresholds(@CurrentUser() user: any) {
    return this.service.thresholds(user);
  }

  @Put('thresholds')
  @Roles(UserRole.ADMIN)
  saveThresholds(@Body() dto: MarginThresholdsDto, @CurrentUser() user: any) {
    return this.service.saveThresholds(dto, user);
  }

  @Get('history')
  history(@Query() filters: ListPriceChangesDto, @CurrentUser() user: any) {
    return this.service.history(filters, user);
  }

  @Post('history/:id/restore')
  @Roles(UserRole.ADMIN)
  restore(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RestorePriceDto,
    @CurrentUser() user: any,
  ) {
    return this.service.restore(id, dto, user);
  }
}
