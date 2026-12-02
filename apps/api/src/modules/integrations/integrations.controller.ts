import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  createIntegrationSchema,
  updateIntegrationSchema,
  uuidSchema,
  type CreateIntegrationInput,
  type UpdateIntegrationInput,
} from '@nexus/contracts';
import { Roles } from '../auth/auth.types.js';
import { AdapterRegistryService } from './adapter-registry.service.js';
import { IntegrationsService } from './integrations.service.js';

@Controller('v1/tenants/:tenantId/integrations')
export class IntegrationsController {
  constructor(
    private readonly integrations: IntegrationsService,
    private readonly registry: AdapterRegistryService,
  ) {}

  @Get('catalog')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR')
  public listAdapterCatalog() {
    return this.registry.listRegistered();
  }

  @Post()
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public create(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Body({ schema: createIntegrationSchema }) body: CreateIntegrationInput,
  ) {
    return this.integrations.create(tenantId, body);
  }

  @Get()
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR', 'TENANT_SERVICE')
  public list(@Param('tenantId', { schema: uuidSchema }) tenantId: string) {
    return this.integrations.listForTenant(tenantId);
  }

  @Get(':integrationId')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR', 'TENANT_SERVICE')
  public getOne(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('integrationId', { schema: uuidSchema }) integrationId: string,
  ) {
    return this.integrations.getForTenant(tenantId, integrationId);
  }

  @Patch(':integrationId')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public update(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('integrationId', { schema: uuidSchema }) integrationId: string,
    @Body({ schema: updateIntegrationSchema }) body: UpdateIntegrationInput,
  ) {
    return this.integrations.update(tenantId, integrationId, body);
  }

  @Get(':integrationId/capabilities')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR', 'TENANT_SERVICE')
  public capabilities(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('integrationId', { schema: uuidSchema }) integrationId: string,
  ) {
    return this.integrations.discoverCapabilities(tenantId, integrationId);
  }

  @Post(':integrationId/health')
  @HttpCode(200)
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR')
  public healthCheck(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('integrationId', { schema: uuidSchema }) integrationId: string,
    @Headers('x-mock-fault') simulatedFault?: string,
  ) {
    return this.integrations.runHealthCheck(tenantId, integrationId, simulatedFault);
  }
}
