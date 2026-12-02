import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@nexus/database';
import { redactUnknown } from '@nexus/integration-sdk';
import { getCorrelationId } from '../../common/correlation-id.js';
import { AuditService } from '../audit/audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import { WebhookQueueService } from './webhook-queue.service.js';

export interface IngestWebhookParams {
  vendorKey: string;
  tenantWebhookToken: string;
  rawBody: Buffer;
  parsedBody: Record<string, unknown>;
  signatureHeader?: string;
  timestampHeader?: string;
}

function sha256Hex(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

function safeHexEqual(aHex: string, bHex: string): boolean {
  const bufA = Buffer.from(aHex, 'utf8');
  const bufB = Buffer.from(bHex, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

@Injectable()
export class WebhooksService {
  constructor(
    private readonly db: DatabaseService,
    private readonly queue: WebhookQueueService,
    private readonly audit: AuditService,
  ) {}

  public async ingest(params: IngestWebhookParams): Promise<{
    accepted: boolean;
    deduplicated: boolean;
    webhookEventId?: string;
    queueBackend?: 'bullmq' | 'in_memory';
  }> {
    const startedAt = Date.now();
    const tokenHash = sha256Hex(params.tenantWebhookToken);

    const integration = await this.db.runAsSystem((prisma) =>
      prisma.integration.findFirst({
        where: {
          webhookTokenHash: tokenHash,
          vendorKey: params.vendorKey,
        },
      }),
    );

    if (!integration) {
      throw new UnauthorizedException('Invalid webhook endpoint token');
    }

    // If HMAC signing secret is configured, enforce raw-body HMAC-SHA256 + 5-min replay window
    if (integration.webhookSecretHash) {
      if (!params.signatureHeader) {
        throw new UnauthorizedException('Missing webhook HMAC signature');
      }
      if (params.timestampHeader) {
        const tsSec = Number(params.timestampHeader);
        const nowSec = Math.floor(Date.now() / 1000);
        if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > 300) {
          throw new UnauthorizedException('Webhook timestamp outside 5-minute replay window');
        }
      }
      const signingInput = params.timestampHeader
        ? Buffer.concat([Buffer.from(`${params.timestampHeader}.`, 'utf8'), params.rawBody])
        : params.rawBody;
      const expectedSig = createHmac('sha256', integration.webhookSecretHash)
        .update(signingInput)
        .digest('hex');

      const cleanedProvided = params.signatureHeader.replace(/^sha256=/i, '').trim();
      if (!safeHexEqual(expectedSig, cleanedProvided)) {
        throw new UnauthorizedException('Invalid webhook HMAC signature');
      }
    }

    const payloadSha256 = sha256Hex(params.rawBody);
    const vendorEventId =
      typeof params.parsedBody.eventId === 'string' && params.parsedBody.eventId.length > 0
        ? params.parsedBody.eventId
        : typeof params.parsedBody.id === 'string' && params.parsedBody.id.length > 0
          ? params.parsedBody.id
          : payloadSha256;

    const eventType =
      typeof params.parsedBody.eventType === 'string' && params.parsedBody.eventType.length > 0
        ? params.parsedBody.eventType
        : typeof params.parsedBody.type === 'string' && params.parsedBody.type.length > 0
          ? params.parsedBody.type
          : 'unknown';

    const webhookEventId = randomUUID();
    const sanitizedPayload = redactUnknown(params.parsedBody) as Prisma.InputJsonValue;

    try {
      await this.db.runInTenantTx(integration.tenantId, (tx) =>
        tx.webhookEvent.create({
          data: {
            id: webhookEventId,
            tenantId: integration.tenantId,
            integrationId: integration.id,
            vendorEventId,
            eventType,
            payloadSha256,
            sanitizedPayload,
          },
        }),
      );
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return { accepted: true, deduplicated: true };
      }
      throw err;
    }

    const correlationId = getCorrelationId();
    const { backend } = await this.queue.enqueue({
      webhookEventId,
      tenantId: integration.tenantId,
      integrationId: integration.id,
      vendorKey: integration.vendorKey,
      eventType,
      correlationId,
      payload: params.parsedBody,
    });

    await this.audit.record({
      tenantId: integration.tenantId,
      integrationId: integration.id,
      correlationId,
      operation: `webhook.${eventType}`,
      vendorKey: integration.vendorKey,
      isSimulated: integration.isSimulated,
      outcome: 'WEBHOOK_RECEIVED',
      latencyMs: Date.now() - startedAt,
      metadata: { vendorEventId, queueBackend: backend },
    });

    return {
      accepted: true,
      deduplicated: false,
      webhookEventId,
      queueBackend: backend,
    };
  }

  public async listForTenant(tenantId: string, limit = 50) {
    return this.db.runInTenantTx(tenantId, async (tx) => {
      const rows = await tx.webhookEvent.findMany({
        where: { tenantId },
        orderBy: { receivedAt: 'desc' },
        take: Math.min(Math.max(1, limit), 200),
      });
      return rows.map((row) => ({
        id: row.id,
        integrationId: row.integrationId,
        vendorEventId: row.vendorEventId,
        eventType: row.eventType,
        status: row.status,
        attempts: row.attempts,
        receivedAt: row.receivedAt.toISOString(),
        processedAt: row.processedAt ? row.processedAt.toISOString() : null,
      }));
    });
  }
}
