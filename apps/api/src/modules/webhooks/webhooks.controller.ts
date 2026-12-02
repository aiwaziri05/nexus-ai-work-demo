import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import { uuidSchema } from '@nexus/contracts';
import { z } from 'zod';
import { Public, Roles, type AuthenticatedRequest } from '../auth/auth.types.js';
import { WebhooksService } from './webhooks.service.js';

const webhookBodySchema = z.record(z.string(), z.unknown());

@Controller()
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Post('webhooks/v1/:vendorKey/:tenantWebhookToken')
  @Public()
  @HttpCode(200)
  public ingest(
    @Param('vendorKey') vendorKey: string,
    @Param('tenantWebhookToken') tenantWebhookToken: string,
    @Body({ schema: webhookBodySchema }) body: Record<string, unknown>,
    @Req() req: AuthenticatedRequest,
    @Headers('x-webhook-signature') signatureHeader?: string,
    @Headers('x-webhook-timestamp') timestampHeader?: string,
  ) {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(body), 'utf8');
    return this.webhooks.ingest({
      vendorKey,
      tenantWebhookToken,
      rawBody,
      parsedBody: body,
      signatureHeader,
      timestampHeader,
    });
  }

  @Get('v1/tenants/:tenantId/webhooks')
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER', 'TENANT_OPERATOR')
  public listForTenant(@Param('tenantId', { schema: uuidSchema }) tenantId: string) {
    return this.webhooks.listForTenant(tenantId);
  }
}
