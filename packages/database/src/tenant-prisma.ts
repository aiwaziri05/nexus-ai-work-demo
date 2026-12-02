import type { Prisma } from './generated/prisma/client.js';
import type { DatabaseHandle } from './client.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PrismaTransactionClient = Prisma.TransactionClient;

export class TenantPrismaClient {
  private readonly enforceRoleSwitch: boolean;

  constructor(
    private readonly handle: DatabaseHandle,
    options: { enforceRoleSwitch?: boolean } = {},
  ) {
    // Switch to non-superuser app_runtime role inside tenant transactions so PostgreSQL FORCE RLS
    // is always active even when connecting via an owner/superuser URL (e.g., PGlite or local Postgres).
    this.enforceRoleSwitch = options.enforceRoleSwitch ?? true;
  }

  public get driver(): 'pg' | 'pglite' {
    return this.handle.driver;
  }

  /**
   * Executes system-level operations (tenant provisioning, webhook token resolution, health checks).
   * Must NEVER be used for unscoped tenant-facing queries.
   */
  public async runAsSystem<T>(fn: (prisma: DatabaseHandle['prisma']) => Promise<T>): Promise<T> {
    return fn(this.handle.prisma);
  }

  /**
   * Executes tenant-scoped queries inside an interactive PostgreSQL transaction with:
   * 1. Strict UUID validation on tenantId
   * 2. Non-superuser `app_runtime` role enforcement
   * 3. Transaction-local `app.current_tenant_id` GUC (`set_config(..., true)`)
   *
   * This ensures PostgreSQL FORCE ROW LEVEL SECURITY isolates every query and prevents
   * cross-tenant leakage across pooled connections.
   */
  public async runInTenantTx<T>(
    tenantId: string,
    fn: (tx: PrismaTransactionClient) => Promise<T>,
  ): Promise<T> {
    if (!UUID_REGEX.test(tenantId)) {
      throw new Error(`Invalid tenantId UUID: ${tenantId}`);
    }

    return this.handle.prisma.$transaction(async (tx) => {
      if (this.enforceRoleSwitch) {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE app_runtime`);
      }
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
      return fn(tx);
    });
  }

  public async ping(): Promise<boolean> {
    await this.handle.prisma.$queryRaw`SELECT 1`;
    return true;
  }

  public async close(): Promise<void> {
    await this.handle.close();
  }
}
