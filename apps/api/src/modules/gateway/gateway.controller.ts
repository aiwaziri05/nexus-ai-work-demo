import { Body, Controller, Headers, HttpCode, Param, Post } from '@nestjs/common';
import {
  executeOperationBodySchema,
  uuidSchema,
  type ExecuteOperationBody,
} from '@nexus/contracts';
import { z } from 'zod';
import { Roles } from '../auth/auth.types.js';
import { GatewayService } from './gateway.service.js';

const operationParamSchema = z
  .string()
  .regex(/^[a-z_]+\.[a-zA-Z0-9_]+$/, 'operation must match <domain>.<action>');

@Controller('v1/tenants/:tenantId/operations')
export class GatewayController {
  constructor(private readonly gateway: GatewayService) {}

  @Post(':operation')
  @HttpCode(200)
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR', 'TENANT_SERVICE')
  public execute(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('operation', { schema: operationParamSchema }) operation: string,
    @Body({ schema: executeOperationBodySchema }) body: ExecuteOperationBody,
    @Headers('x-idempotency-key') idempotencyKey?: string,
    @Headers('x-mock-fault') simulatedFault?: string,
  ) {
    return this.gateway.executeOperation({
      tenantId,
      operation,
      integrationId: body.integrationId,
      payload: body.payload,
      idempotencyKey,
      simulatedFault,
    });
  }
}
