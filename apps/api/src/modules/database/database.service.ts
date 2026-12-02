import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  TenantPrismaClient,
  createDatabaseHandle,
  type DatabaseHandle,
  type PrismaTransactionClient,
} from '@nexus/database';

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private client: TenantPrismaClient | null = null;

  constructor(private readonly config: ConfigService) {}

  public async onModuleInit(): Promise<void> {
    if (this.client) {
      return;
    }
    const databaseUrl = this.config.get<string>('DATABASE_URL') ?? 'pglite://memory';
    const handle = await createDatabaseHandle({ databaseUrl });
    this.client = new TenantPrismaClient(handle);
  }

  public async onModuleDestroy(): Promise<void> {
    if (this.client) {
      await this.client.close();
      this.client = null;
    }
  }

  private requireClient(): TenantPrismaClient {
    if (!this.client) {
      throw new Error('DatabaseService is not initialized yet');
    }
    return this.client;
  }

  public runAsSystem<T>(fn: (prisma: DatabaseHandle['prisma']) => Promise<T>): Promise<T> {
    return this.requireClient().runAsSystem(fn);
  }

  public runInTenantTx<T>(
    tenantId: string,
    fn: (tx: PrismaTransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.requireClient().runInTenantTx(tenantId, fn);
  }

  public ping(): Promise<boolean> {
    return this.requireClient().ping();
  }
}
