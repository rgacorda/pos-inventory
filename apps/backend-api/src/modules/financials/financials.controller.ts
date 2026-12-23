import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { requireOrganizationId } from '../../common/organization-scope';
import { UserRole } from '@pos/shared-types';
import { FinancialsService } from './financials.service';

/** Everything on the Reports page, and the below-cost sales in Review. */
@Controller('financials')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.MANAGER)
export class FinancialsController {
  constructor(private readonly financialsService: FinancialsService) {}

  @Get('report')
  getReport(
    @CurrentUser() user: any,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.financialsService.getReport(
      requireOrganizationId(user),
      startDate,
      endDate,
    );
  }

  @Get('products')
  getProducts(
    @CurrentUser() user: any,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.financialsService.getProducts(
      requireOrganizationId(user),
      startDate,
      endDate,
    );
  }

  @Get('activity')
  getActivity(
    @CurrentUser() user: any,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.financialsService.getActivity(
      requireOrganizationId(user),
      startDate,
      endDate,
    );
  }

  @Get('problems')
  getProblems(
    @CurrentUser() user: any,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.financialsService.getProblems(
      requireOrganizationId(user),
      startDate,
      endDate,
    );
  }
}
