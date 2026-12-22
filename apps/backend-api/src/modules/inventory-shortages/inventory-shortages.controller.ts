import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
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
  ListShortagesDto,
  ResolveShortageDto,
  ShortageActionDto,
  ShortageNoteDto,
} from './dto/inventory-shortage.dto';
import { InventoryShortagesService } from './inventory-shortages.service';

@Controller('inventory-shortages')
@UseGuards(JwtAuthGuard, RolesGuard, TenantGuard)
@Roles(UserRole.ADMIN, UserRole.MANAGER)
export class InventoryShortagesController {
  constructor(private readonly service: InventoryShortagesService) {}

  @Get()
  list(@Query() filters: ListShortagesDto, @CurrentUser() user: any) {
    return this.service.list(filters, user);
  }

  @Get('pending-count')
  pendingCount(@CurrentUser() user: any) {
    return this.service.pendingCount(user);
  }

  @Post(':id/acknowledge')
  acknowledge(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ShortageActionDto,
    @CurrentUser() user: any,
  ) {
    return this.service.acknowledge(id, dto.note, user);
  }

  @Post(':id/resolve')
  resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResolveShortageDto,
    @CurrentUser() user: any,
  ) {
    return this.service.resolve(id, dto, user);
  }

  @Post(':id/dismiss')
  @Roles(UserRole.ADMIN)
  dismiss(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ShortageActionDto,
    @CurrentUser() user: any,
  ) {
    return this.service.dismiss(id, dto.note, user);
  }

  @Post(':id/notes')
  addNote(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ShortageNoteDto,
    @CurrentUser() user: any,
  ) {
    return this.service.addNote(id, dto.note, user);
  }
}
