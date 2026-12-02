import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { createTenantSchema, uuidSchema, type CreateTenantInput } from '@nexus/contracts';
import { Roles } from '../auth/auth.types.js';
import { TenantsService } from './tenants.service.js';

@Controller('v1/tenants')
export class TenantsController {
  constructor(private readonly tenants: TenantsService) {}

  @Post()
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public create(@Body({ schema: createTenantSchema }) body: CreateTenantInput) {
    return this.tenants.create(body);
  }

  @Get()
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public list() {
    return this.tenants.list();
  }

  @Get(':tenantId')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR', 'TENANT_SERVICE')
  public findOne(@Param('tenantId', { schema: uuidSchema }) tenantId: string) {
    return this.tenants.findById(tenantId);
  }
}
