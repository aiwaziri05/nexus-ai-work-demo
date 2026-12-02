import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  createAgentConfigSchema,
  sessionTurnInputSchema,
  startSessionSchema,
  updateAgentConfigSchema,
  uuidSchema,
  type CreateAgentConfigInput,
  type SessionTurnInput,
  type StartSessionInput,
  type UpdateAgentConfigInput,
} from '@nexus/contracts';
import { Roles } from '../auth/auth.types.js';
import { OrchestrationService } from './orchestration.service.js';

@Controller('v1/tenants/:tenantId')
export class OrchestrationController {
  constructor(private readonly orchestration: OrchestrationService) {}

  @Post('agents')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public createAgent(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Body({ schema: createAgentConfigSchema }) body: CreateAgentConfigInput,
  ) {
    return this.orchestration.createAgentConfig(tenantId, body);
  }

  @Get('agents')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR', 'TENANT_SERVICE')
  public listAgents(@Param('tenantId', { schema: uuidSchema }) tenantId: string) {
    return this.orchestration.listAgentConfigs(tenantId);
  }

  @Patch('agents/:agentId')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public updateAgent(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('agentId', { schema: uuidSchema }) agentId: string,
    @Body({ schema: updateAgentConfigSchema }) body: UpdateAgentConfigInput,
  ) {
    return this.orchestration.updateAgentConfig(tenantId, agentId, body);
  }

  @Post('sessions')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR', 'TENANT_SERVICE')
  public startSession(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Body({ schema: startSessionSchema }) body: StartSessionInput,
  ) {
    return this.orchestration.startSession(tenantId, body);
  }

  @Get('sessions/:sessionId')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR', 'TENANT_SERVICE')
  public getSession(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('sessionId', { schema: uuidSchema }) sessionId: string,
  ) {
    return this.orchestration.getSession(tenantId, sessionId);
  }

  @Post('sessions/:sessionId/turns')
  @HttpCode(200)
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR', 'TENANT_SERVICE')
  public processTurn(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('sessionId', { schema: uuidSchema }) sessionId: string,
    @Body({ schema: sessionTurnInputSchema }) body: SessionTurnInput,
    @Headers('x-mock-fault') simulatedFault?: string,
  ) {
    return this.orchestration.processTurn(tenantId, sessionId, body, simulatedFault);
  }
}
