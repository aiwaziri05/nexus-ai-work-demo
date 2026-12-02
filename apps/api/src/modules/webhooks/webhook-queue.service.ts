import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WebhookStatus } from '@nexus/database';
import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { DatabaseService } from '../database/database.service.js';

export interface WebhookJobData {
  webhookEventId: string;
  tenantId: string;
  integrationId: string;
  vendorKey: string;
  eventType: string;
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

    // Async non-blocking in-process dispatch when running offline/test without Redis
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
      // Phase 1 baseline: record validated event transition.
      // Phase 2 adds vendor-specific authoritative re-fetch handlers (e.g. Mews reservations/getAll).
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
}
