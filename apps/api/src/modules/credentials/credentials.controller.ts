import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import {
  upsertCredentialSchema,
  uuidSchema,
  type UpsertCredentialInput,
} from '@nexus/contracts';
import { Roles } from '../auth/auth.types.js';
import { CredentialVaultService } from './credential-vault.service.js';

@Controller('v1/tenants/:tenantId/integrations/:integrationId/credentials')
export class CredentialsController {
  constructor(private readonly vault: CredentialVaultService) {}

  @Post()
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public storeCredential(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('integrationId', { schema: uuidSchema }) integrationId: string,
    @Body({ schema: upsertCredentialSchema }) body: UpsertCredentialInput,
  ) {
    return this.vault.storeCredential(tenantId, integrationId, body);
  }

  @Get()
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR')
  public listCredentialMetadata(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('integrationId', { schema: uuidSchema }) integrationId: string,
  ) {
    return this.vault.listMetadata(tenantId, integrationId);
  }
}
