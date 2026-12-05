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

  /**
   * Low-latency SSE turn stream for `apps/voice-worker`.
   * Streams Gemini text deltas and real `tool_start` signals directly to Murf TTS
   * so time-to-first-audio drops from multi-second blocking waits to sub-second streaming.
   */
  @Post('sessions/:sessionId/turns/stream')
  @HttpCode(200)
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR', 'TENANT_SERVICE')
  public processTurnStream(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Param('sessionId', { schema: uuidSchema }) sessionId: string,
    @Body({ schema: sessionTurnInputSchema }) body: SessionTurnInput,
    @Headers('x-mock-fault') simulatedFault?: string,
  ): Response {
    const encoder = new TextEncoder();
    const orchestration = this.orchestration;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        const sendEvent = (event: string, data: unknown) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          } catch {
            closed = true;
          }
        };

        try {
          const result = await orchestration.processTurn(
            tenantId,
            sessionId,
            body,
            simulatedFault,
            (ev) => {
              if (ev.type === 'delta') {
                sendEvent('delta', { text: ev.text });
              } else if (ev.type === 'tool_start') {
                sendEvent('tool_start', { toolName: ev.toolName, operation: ev.operation });
              }
            },
          );
          sendEvent('done', result);
        } catch (err) {
          sendEvent('error', {
            message: err instanceof Error ? err.message : 'Orchestration turn failed',
          });
        } finally {
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // ignore already closed
            }
          }
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  }
}
