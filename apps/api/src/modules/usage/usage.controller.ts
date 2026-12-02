import { Controller, Get, Param, Query } from '@nestjs/common';
import {
  usageSummaryQuerySchema,
  uuidSchema,
  type UsageSummaryQuery,
} from '@nexus/contracts';
import { Roles } from '../auth/auth.types.js';
import { UsageService } from './usage.service.js';

@Controller('v1/tenants/:tenantId')
export class UsageController {
  constructor(private readonly usage: UsageService) {}

  @Get('usage/summary')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER', 'TENANT_OPERATOR')
  public getTenantSummary(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Query({ schema: usageSummaryQuerySchema }) query: UsageSummaryQuery,
  ) {
    return this.usage.getTenantUsageSummary(tenantId, query);
  }

  @Get('calls/:callId/usage')
  @Roles(
    'SUPER_ADMIN',
    'FDE_ENGINEER',
    'OPS_SUPPORT',
    'FINANCE_VIEWER',
    'TENANT_OPERATOR',
    'TENANT_SERVICE',
  )
  public getCallUsage(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('callId', { schema: uuidSchema }) callId: string,
  ) {
    return this.usage.getCallUsage(tenantId, callId);
  }
}
