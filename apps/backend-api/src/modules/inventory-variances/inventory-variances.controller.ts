import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { UserRole } from '@pos/shared-types';
import { InventoryVariancesService } from './inventory-variances.service';
import {
  ApplyInventoryVarianceDto,
  ApplySummaryImportDto,
  SaveInventoryVarianceDto,
  UpdateVarianceWindowDto,
} from './dto/inventory-variance.dto';

@Controller('inventory-variances')
@UseGuards(JwtAuthGuard, RolesGuard)
export class InventoryVariancesController {
  constructor(private readonly inventoryVariancesService: InventoryVariancesService) {}

  @Get('window')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.CASHIER)
  getWindow(@CurrentUser() user: any) {
    return this.inventoryVariancesService.getWindow(user);
  }

  @Put('window')
  @Roles(UserRole.ADMIN)
  updateWindow(@CurrentUser() user: any, @Body() dto: UpdateVarianceWindowDto) {
    return this.inventoryVariancesService.updateWindow(
      user,
      dto.startDate,
      dto.endDate,
    );
  }

  @Get('stock/:productId')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.CASHIER)
  liveStock(@CurrentUser() user: any, @Param('productId') productId: string) {
    return this.inventoryVariancesService.liveStock(user, productId);
  }

  @Get()
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.CASHIER)
  getWorksheet(@CurrentUser() user: any) {
    return this.inventoryVariancesService.getWorksheet(user);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.CASHIER)
  saveCounts(@CurrentUser() user: any, @Body() dto: SaveInventoryVarianceDto) {
    return this.inventoryVariancesService.saveCounts(user, dto.items);
  }

  @Post('check')
  @Roles(UserRole.ADMIN)
  check(@CurrentUser() user: any, @Body() dto: ApplyInventoryVarianceDto) {
    return this.inventoryVariancesService.check(user, dto.productIds);
  }

  @Post('apply')
  @Roles(UserRole.ADMIN)
  apply(@CurrentUser() user: any, @Body() dto: ApplyInventoryVarianceDto) {
    return this.inventoryVariancesService.apply(user, dto.productIds, dto.skipProductIds);
  }

  @Post('summary-import/preview')
  @Roles(UserRole.ADMIN)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 8 * 1024 * 1024 } }),
  )
  previewSummaryImport(
    @CurrentUser() user: any,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('Choose the variance summary PDF');
    }
    const isPdf =
      file.mimetype === 'application/pdf' ||
      file.originalname.toLowerCase().endsWith('.pdf') ||
      file.buffer.subarray(0, 4).toString() === '%PDF';
    if (!isPdf) {
      throw new BadRequestException('Choose the variance summary PDF');
    }
    return this.inventoryVariancesService.previewSummaryImport(user, file.buffer);
  }

  @Post('summary-import')
  @Roles(UserRole.ADMIN)
  applySummaryImport(
    @CurrentUser() user: any,
    @Body() dto: ApplySummaryImportDto,
  ) {
    return this.inventoryVariancesService.applySummaryImport(
      user,
      dto.items,
      new Date(dto.printedAt),
    );
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.CASHIER)
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: any, @Param('id') id: string) {
    return this.inventoryVariancesService.remove(id, user);
  }
}
