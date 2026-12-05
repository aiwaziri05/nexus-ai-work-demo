import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import {
  answerCallSchema,
  completeCallSchema,
  createSipRouteSchema,
  initiateTransferSchema,
  resolveSipDispatchSchema,
  startCallSessionSchema,
  uuidSchema,
  type AnswerCallInput,
  type CompleteCallInput,
  type CreateSipRouteInput,
  type InitiateTransferInput,
  type ResolveSipDispatchInput,
  type StartCallSessionInput,
} from '@nexus/contracts';
import { Roles } from '../auth/auth.types.js';
import { CallsService } from './calls.service.js';

@Controller('v1/tenants/:tenantId')
export class CallsController {
  constructor(private readonly calls: CallsService) {}

  @Post('sip-routes')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public createSipRoute(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Body({ schema: createSipRouteSchema }) body: CreateSipRouteInput,
  ) {
    return this.calls.createSipRoute(tenantId, body);
  }

  @Put('sip-routes')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public upsertSipRoute(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Body({ schema: createSipRouteSchema }) body: CreateSipRouteInput,
  ) {
    return this.calls.upsertSipRouteForTenant(tenantId, body);
  }

  @Delete('sip-routes/:routeId')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public deleteSipRoute(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('routeId', { schema: uuidSchema }) routeId: string,
  ) {
    return this.calls.deleteSipRoute(tenantId, routeId);
  }

  @Get('sip-routes')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'TENANT_OPERATOR', 'TENANT_SERVICE')
  public listSipRoutes(@Param('tenantId', { schema: uuidSchema }) tenantId: string) {
    return this.calls.listSipRoutes(tenantId);
  }

  @Post('calls')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_SERVICE')
  public startCall(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Body({ schema: startCallSessionSchema }) body: StartCallSessionInput,
  ) {
    return this.calls.startCall(tenantId, body);
  }

  @Get('calls')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'TENANT_OPERATOR', 'TENANT_SERVICE')
  public listCalls(@Param('tenantId', { schema: uuidSchema }) tenantId: string) {
    return this.calls.listCalls(tenantId);
  }

  @Get('calls/:callId')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'TENANT_OPERATOR', 'TENANT_SERVICE')
  public getCall(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('callId', { schema: uuidSchema }) callId: string,
  ) {
    return this.calls.getCall(tenantId, callId);
  }

  @Get('calls/:callId/transcript')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR')
  public getTranscript(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('callId', { schema: uuidSchema }) callId: string,
  ) {
    return this.calls.getDecryptedTranscript(tenantId, callId);
  }

  @Post('calls/:callId/answer')
  @HttpCode(200)
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_SERVICE')
  public answerCall(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('callId', { schema: uuidSchema }) callId: string,
    @Body({ schema: answerCallSchema }) body: AnswerCallInput,
  ) {
    return this.calls.answerCall(tenantId, callId, body);
  }

  @Post('calls/:callId/transfer')
  @HttpCode(200)
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_SERVICE')
  public initiateTransfer(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('callId', { schema: uuidSchema }) callId: string,
    @Body({ schema: initiateTransferSchema }) body: InitiateTransferInput,
  ) {
    return this.calls.initiateTransfer(tenantId, callId, body);
  }

  @Post('calls/:callId/complete')
  @HttpCode(200)
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_SERVICE')
  public completeCall(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('callId', { schema: uuidSchema }) callId: string,
    @Body({ schema: completeCallSchema }) body: CompleteCallInput,
  ) {
    return this.calls.completeCall(tenantId, callId, body);
  }

  @Get('callbacks')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'TENANT_OPERATOR')
  public listCallbacks(@Param('tenantId', { schema: uuidSchema }) tenantId: string) {
    return this.calls.listCallbackTickets(tenantId);
  }
}

@Controller('v1/telephony/dispatch')
export class TelephonyDispatchController {
  constructor(private readonly calls: CallsService) {}

  @Post('resolve')
  @HttpCode(200)
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_SERVICE')
  public resolveDid(@Body({ schema: resolveSipDispatchSchema }) body: ResolveSipDispatchInput) {
    return this.calls.resolveInboundDid(body);
  }
}
