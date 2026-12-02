import { Controller, Get, Param, Query } from '@nestjs/common';
import { uuidSchema } from '@nexus/contracts';
import { z } from 'zod';
import { Roles } from '../auth/auth.types.js';
import { AuditService } from './audit.service.js';

const limitSchema = z.coerce.number().int().min(1).max(200).default(50);

@Controller('v1/tenants/:tenantId/audit-logs')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR')
  public list(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Query('limit', { schema: limitSchema }) limit: number,
  ) {
    return this.audit.listForTenant(tenantId, limit);
  }
}
