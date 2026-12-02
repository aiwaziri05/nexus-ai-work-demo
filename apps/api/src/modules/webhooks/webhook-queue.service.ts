import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MewsHotelAdapter } from '@nexus/adapter-mews';
import { WebhookStatus } from '@nexus/database';
import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { AuditService } from '../audit/audit.service.js';
import { CredentialVaultService } from '../credentials/credential-vault.service.js';
import { DatabaseService } from '../database/database.service.js';
import { AdapterRegistryService } from '../integrations/adapter-registry.service.js';

export interface WebhookJobData {
  webhookEventId: string;
  tenantId: string;
  integrationId: string;
  vendorKey: string;
  eventType: string;
  correlationId: string;
  payload: Record<string, unknown>;
}

@Injectable()
export class WebhookQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WebhookQueueService.name);
  private redisConnection: Redis | null = null;
  private queue: Queue<WebhookJobData> | null = null;
  private worker: Worker<WebhookJobData> | null = null;
  private readonly inMemoryProcessed: WebhookJobData[] = [];

  constructor(
    private readonly config: ConfigService,
    private readonly db: DatabaseService,
    private readonly adapters: AdapterRegistryService,
    private readonly vault: CredentialVaultService,
    private readonly audit: AuditService,
  ) {}

  public async onModuleInit(): Promise<void> {
    const redisUrl = this.config.get<string>('REDIS_URL');
    const isTest = this.config.get<string>('NODE_ENV') === 'test';

    if (!redisUrl || isTest) {
      return;
    }

    this.redisConnection = new Redis(redisUrl, {
      maxRetriesPerRequest: null,
      lazyConnect: true,
    });

    this.queue = new Queue<WebhookJobData>('webhook-events', {
      connection: this.redisConnection,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 1_000 },
        removeOnComplete: 1_000,
        removeOnFail: 5_000,
      },
    });

    this.worker = new Worker<WebhookJobData>(
      'webhook-events',
      async (job: Job<WebhookJobData>) => {
        await this.processWebhookJob(job.data);
      },
      { connection: this.redisConnection },
    );

    this.worker.on('failed', (job, err) => {
      this.logger.warn(
        `Webhook job ${job?.id ?? 'unknown'} failed (attempt ${job?.attemptsMade ?? 0}): ${err.message}`,
      );
    });
  }

  public async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close().catch(() => undefined);
    }
    if (this.queue) {
      await this.queue.close().catch(() => undefined);
    }
    if (this.redisConnection) {
      await this.redisConnection.quit().catch(() => undefined);
    }
  }

  public async enqueue(jobData: WebhookJobData): Promise<{ backend: 'bullmq' | 'in_memory' }> {
    await this.db.runInTenantTx(jobData.tenantId, (tx) =>
      tx.webhookEvent.update({
        where: { id: jobData.webhookEventId },
        data: { status: WebhookStatus.QUEUED },
      }),
    );

    if (this.queue) {
      await this.queue.add(`webhook:${jobData.vendorKey}`, jobData, {
        jobId: jobData.webhookEventId,
      });
      return { backend: 'bullmq' };
    }

    queueMicrotask(() => {
      void this.processWebhookJob(jobData).catch((err: unknown) => {
        this.logger.error(
          `In-memory webhook worker failed for ${jobData.webhookEventId}: ${err instanceof Error ? err.message : 'unknown'}`,
        );
      });
    });

    return { backend: 'in_memory' };
  }

  public getInMemoryProcessedCount(): number {
    return this.inMemoryProcessed.length;
  }

  private async processWebhookJob(jobData: WebhookJobData): Promise<void> {
    await this.db.runInTenantTx(jobData.tenantId, (tx) =>
      tx.webhookEvent.update({
        where: { id: jobData.webhookEventId },
        data: {
          status: WebhookStatus.PROCESSING,
          attempts: { increment: 1 },
        },
      }),
    );

    try {
      // Mews General Webhooks carry lightweight IDs only (and do not use HMAC headers on Connector API).
      // Security & accuracy rule: always re-fetch authoritative state from the vendor API over TLS.
      if (jobData.vendorKey === 'mews') {
        await this.reconcileMewsWebhook(jobData);
      }

      this.inMemoryProcessed.push(jobData);

      await this.db.runInTenantTx(jobData.tenantId, (tx) =>
        tx.webhookEvent.update({
          where: { id: jobData.webhookEventId },
          data: {
            status: WebhookStatus.PROCESSED,
            processedAt: new Date(),
            lastError: null,
          },
        }),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Webhook processing error';
      await this.db.runInTenantTx(jobData.tenantId, (tx) =>
        tx.webhookEvent.update({
          where: { id: jobData.webhookEventId },
          data: {
            status: WebhookStatus.FAILED_DLQ,
            lastError: msg,
          },
        }),
      );
      throw err;
    }
  }

  private async reconcileMewsWebhook(jobData: WebhookJobData): Promise<void> {
    const reservationIds = MewsHotelAdapter.extractWebhookReservationIds(jobData.payload);
    if (reservationIds.length === 0) {
      return;
    }

    const integration = await this.db.runInTenantTx(jobData.tenantId, (tx) =>
      tx.integration.findFirst({
        where: { id: jobData.integrationId, tenantId: jobData.tenantId },
      }),
    );
    if (!integration) {
      return;
    }

    const adapter = this.adapters.resolve(integration.domain, integration.vendorKey);
    if (!(adapter instanceof MewsHotelAdapter)) {
      return;
    }

    const credential = await this.vault.decryptActiveCredential(
      jobData.tenantId,
      jobData.integrationId,
    );
    const vendorConfig =
      integration.vendorConfig && typeof integration.vendorConfig === 'object'
        ? (integration.vendorConfig as Record<string, unknown>)
        : {};

    for (const reservationId of reservationIds) {
      const started = Date.now();
      const authoritative = await adapter.getReservationById(
        reservationId,
        credential as never,
        vendorConfig as never,
        {
          tenantId: jobData.tenantId,
          integrationId: jobData.integrationId,
          correlationId: jobData.correlationId,
          timeoutMs: 8_000,
        },
      );

      await this.audit.record({
        tenantId: jobData.tenantId,
        integrationId: jobData.integrationId,
        correlationId: jobData.correlationId,
        operation: 'webhook.authoritative_fetch',
        vendorKey: adapter.vendorKey,
        isSimulated: adapter.isSimulated,
        outcome: 'SUCCESS',
        latencyMs: Date.now() - started,
        metadata: {
          reservationId,
          found: Boolean(authoritative),
          authoritativeStatus: authoritative?.status ?? null,
          confirmationNumber: authoritative?.confirmationNumber ?? null,
        },
      });
    }
  }
}
