import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  adminAuditLogQuerySchema,
  adminCallsQuerySchema,
  adminLoginSchema,
  createAdminUserSchema,
  createAgentConfigSchema,
  createIntegrationSchema,
  createTenantSchema,
  updateAgentConfigSchema,
  updateIntegrationSchema,
  updateTenantSchema,
  upsertCredentialSchema,
  upsertSubscriptionSchema,
  uuidSchema,
  type AdminAuditLogQuery,
  type AdminCallsQuery,
  type AdminLoginInput,
  type CreateAdminUserInput,
  type CreateAgentConfigInput,
  type CreateIntegrationInput,
  type CreateTenantInput,
  type UpdateAgentConfigInput,
  type UpdateIntegrationInput,
  type UpdateTenantInput,
  type UpsertCredentialInput,
  type UpsertSubscriptionInput,
} from '@nexus/contracts';
import type { Request } from 'express';
import {
  CurrentPrincipal,
  Public,
  Roles,
  type AuthPrincipal,
} from '../auth/auth.types.js';
import { AdminService } from './admin.service.js';

@Controller('admin/v1')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Post('auth/login')
  @Public()
  @HttpCode(200)
  public login(@Body({ schema: adminLoginSchema }) body: AdminLoginInput, @Req() req: Request) {
    return this.admin.login(body, req.ip);
  }

  @Get('auth/me')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER')
  public me(@CurrentPrincipal() principal: AuthPrincipal) {
    return this.admin.getCurrentStaffProfile(principal);
  }

  @Get('users')
  @Roles('SUPER_ADMIN')
  public listUsers() {
    return this.admin.listAdminUsers();
  }

  @Post('users')
  @Roles('SUPER_ADMIN')
  public createUser(
    @Body({ schema: createAdminUserSchema }) body: CreateAdminUserInput,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Req() req: Request,
  ) {
    return this.admin.createAdminUser(body, { principal, ipAddress: req.ip });
  }

  // 1. Overview & Analytics
  @Get('overview')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER')
  public overview() {
    return this.admin.getOverview();
  }

  // 2. Client & Tenant Management
  @Get('tenants')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER')
  public listTenants() {
    return this.admin.listTenantsDetailed();
  }

  @Post('tenants')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public createTenant(
    @Body({ schema: createTenantSchema }) body: CreateTenantInput,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Req() req: Request,
  ) {
    return this.admin.createTenantAudited(body, { principal, ipAddress: req.ip });
  }

  @Patch('tenants/:tenantId')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public updateTenant(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Body({ schema: updateTenantSchema }) body: UpdateTenantInput,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Req() req: Request,
  ) {
    return this.admin.updateTenantAudited(tenantId, body, { principal, ipAddress: req.ip });
  }

  // 3. Integration Management
  @Get('tenants/:tenantId/integrations')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER')
  public listTenantIntegrations(@Param('tenantId', { schema: uuidSchema }) tenantId: string) {
    return this.admin.listTenantIntegrationsWithMeta(tenantId);
  }

  @Post('tenants/:tenantId/integrations')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public createIntegration(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Body({ schema: createIntegrationSchema }) body: CreateIntegrationInput,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Req() req: Request,
  ) {
    return this.admin.createIntegrationAudited(tenantId, body, { principal, ipAddress: req.ip });
  }

  @Patch('tenants/:tenantId/integrations/:integrationId')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public updateIntegration(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('integrationId', { schema: uuidSchema }) integrationId: string,
    @Body({ schema: updateIntegrationSchema }) body: UpdateIntegrationInput,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Req() req: Request,
  ) {
    return this.admin.updateIntegrationAudited(tenantId, integrationId, body, {
      principal,
      ipAddress: req.ip,
    });
  }

  @Post('tenants/:tenantId/integrations/:integrationId/credentials')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public vaultCredentials(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('integrationId', { schema: uuidSchema }) integrationId: string,
    @Body({ schema: upsertCredentialSchema }) body: UpsertCredentialInput,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Req() req: Request,
  ) {
    return this.admin.vaultCredentialsAudited(tenantId, integrationId, body, {
      principal,
      ipAddress: req.ip,
    });
  }

  @Post('tenants/:tenantId/integrations/:integrationId/test-connection')
  @HttpCode(200)
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT')
  public testConnection(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('integrationId', { schema: uuidSchema }) integrationId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Req() req: Request,
  ) {
    return this.admin.testIntegrationConnectionAudited(tenantId, integrationId, {
      principal,
      ipAddress: req.ip,
    });
  }

  // 4. AI Agent Configuration
  @Get('tenants/:tenantId/agents')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER')
  public listAgents(@Param('tenantId', { schema: uuidSchema }) tenantId: string) {
    return this.admin.listTenantAgents(tenantId);
  }

  @Post('tenants/:tenantId/agents')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public createAgent(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Body({ schema: createAgentConfigSchema }) body: CreateAgentConfigInput,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Req() req: Request,
  ) {
    return this.admin.createAgentAudited(tenantId, body, { principal, ipAddress: req.ip });
  }

  @Patch('tenants/:tenantId/agents/:agentId')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public updateAgent(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('agentId', { schema: uuidSchema }) agentId: string,
    @Body({ schema: updateAgentConfigSchema }) body: UpdateAgentConfigInput,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Req() req: Request,
  ) {
    return this.admin.updateAgentAudited(tenantId, agentId, body, {
      principal,
      ipAddress: req.ip,
    });
  }

  // 5. Call Monitoring & History
  @Get('calls')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER')
  public listCalls(@Query({ schema: adminCallsQuerySchema }) query: AdminCallsQuery) {
    return this.admin.listCallsCrossTenant(query);
  }

  @Get('tenants/:tenantId/calls/:callId/timeline')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER')
  public getCallTimeline(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('callId', { schema: uuidSchema }) callId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
  ) {
    return this.admin.getCallTimeline(tenantId, callId, principal.role);
  }

  // 6. Usage & Cost Tracking
  @Get('usage/overview')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'FINANCE_VIEWER')
  public usageOverview() {
    return this.admin.getUsageOverview();
  }

  // 7. Subscription & Revenue Management
  @Get('subscriptions')
  @Roles('SUPER_ADMIN', 'FINANCE_VIEWER')
  public listSubscriptions() {
    return this.admin.listSubscriptions();
  }

  @Put('tenants/:tenantId/subscription')
  @Roles('SUPER_ADMIN')
  public upsertSubscription(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Body({ schema: upsertSubscriptionSchema }) body: UpsertSubscriptionInput,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Req() req: Request,
  ) {
    return this.admin.upsertSubscriptionAudited(tenantId, body, {
      principal,
      ipAddress: req.ip,
    });
  }

  // 8. Integration Health Monitoring
  @Get('health/integrations')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT')
  public integrationHealth() {
    return this.admin.getIntegrationHealthOverview();
  }

  // 9. Support & Operational Logs
  @Get('logs/audit')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT')
  public auditLogs(@Query({ schema: adminAuditLogQuerySchema }) query: AdminAuditLogQuery) {
    return this.admin.getIntegrationAuditLogs(query);
  }

  @Get('logs/admin-audit')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER')
  public adminAuditLogs(@Query({ schema: adminAuditLogQuerySchema }) query: AdminAuditLogQuery) {
    return this.admin.getAdminAuditLogs(query);
  }

  @Get('logs/webhooks')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT')
  public webhookLogs(@Query({ schema: adminAuditLogQuerySchema }) query: AdminAuditLogQuery) {
    return this.admin.getWebhookLogs(query.tenantId, query.limit);
  }

  @Post('tenants/:tenantId/webhooks/:webhookId/replay')
  @HttpCode(200)
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT')
  public replayWebhook(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('webhookId', { schema: uuidSchema }) webhookId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Req() req: Request,
  ) {
    return this.admin.replayWebhookAudited(tenantId, webhookId, {
      principal,
      ipAddress: req.ip,
    });
  }
}
