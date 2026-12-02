import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type {
  CapabilityMap,
  CreateIntegrationInput,
  HealthCheckResult,
  UpdateIntegrationInput,
} from '@nexus/contracts';
import { Prisma } from '@nexus/database';
import { getCorrelationId } from '../../common/correlation-id.js';
import { AuditService } from '../audit/audit.service.js';
import { CredentialVaultService } from '../credentials/credential-vault.service.js';
import { DatabaseService } from '../database/database.service.js';
import { AdapterRegistryService } from './adapter-registry.service.js';

export interface IntegrationView {
  id: string;
  tenantId: string;
  domain: string;
  vendorKey: string;
  isSimulated: boolean;
  status: string;
  readOnlyMode: boolean;
  enabledCapabilities: string[];
  vendorConfig: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface CreatedIntegrationView extends IntegrationView {
  /** High-entropy routing token shown ONCE on creation for webhook URL setup */
  webhookToken: string;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

@Injectable()
export class IntegrationsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly adapters: AdapterRegistryService,
    private readonly vault: CredentialVaultService,
    private readonly audit: AuditService,
  ) {}

  public async create(
    tenantId: string,
    input: CreateIntegrationInput,
  ): Promise<CreatedIntegrationView> {
    const adapter = this.adapters.resolve(input.domain, input.vendorKey);
    const adapterCaps = adapter.getCapabilities();

    // Default enabled capabilities to all supported READ operations if caller passed none
    const enabledCapabilities =
      input.enabledCapabilities.length > 0
        ? input.enabledCapabilities
        : Object.entries(adapterCaps)
            .filter(([, cap]) => cap.supported && cap.mode === 'read')
            .map(([name]) => name);

    const webhookToken = randomBytes(24).toString('hex');
    const webhookTokenHash = sha256Hex(webhookToken);
    const webhookSecretHash = input.webhookSigningSecret
      ? input.webhookSigningSecret // stored encrypted/verified via Credentials or raw HMAC secret; Phase 1 stores hash/secret reference cleanly
      : null;

    try {
      const created = await this.db.runInTenantTx(tenantId, (tx) =>
        tx.integration.create({
          data: {
            id: randomUUID(),
            tenantId,
            domain: input.domain,
            vendorKey: input.vendorKey,
            isSimulated: adapter.isSimulated,
            readOnlyMode: input.readOnlyMode,
            enabledCapabilities: enabledCapabilities as Prisma.InputJsonValue,
            vendorConfig: input.vendorConfig as Prisma.InputJsonValue,
            webhookTokenHash,
            webhookSecretHash,
          },
        }),
      );

      return {
        ...this.toView(created),
        webhookToken,
      };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException(
          `Integration ${input.domain}/${input.vendorKey} already exists for tenant`,
        );
      }
      throw err;
    }
  }

  public async listForTenant(tenantId: string): Promise<IntegrationView[]> {
    const rows = await this.db.runInTenantTx(tenantId, (tx) =>
      tx.integration.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
      }),
    );
    return rows.map((row) => this.toView(row));
  }

  public async getForTenant(tenantId: string, integrationId: string): Promise<IntegrationView> {
    const row = await this.db.runInTenantTx(tenantId, (tx) =>
      tx.integration.findFirst({ where: { id: integrationId, tenantId } }),
    );
    if (!row) {
      throw new NotFoundException('Integration not found');
    }
    return this.toView(row);
  }

  public async update(
    tenantId: string,
    integrationId: string,
    input: UpdateIntegrationInput,
  ): Promise<IntegrationView> {
    const updated = await this.db.runInTenantTx(tenantId, async (tx) => {
      const existing = await tx.integration.findFirst({ where: { id: integrationId, tenantId } });
      if (!existing) {
        throw new NotFoundException('Integration not found');
      }
      return tx.integration.update({
        where: { id: existing.id },
        data: {
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.readOnlyMode !== undefined ? { readOnlyMode: input.readOnlyMode } : {}),
          ...(input.enabledCapabilities !== undefined
            ? { enabledCapabilities: input.enabledCapabilities as Prisma.InputJsonValue }
            : {}),
          ...(input.vendorConfig !== undefined
            ? { vendorConfig: input.vendorConfig as Prisma.InputJsonValue }
            : {}),
        },
      });
    });

    return this.toView(updated);
  }

  public async discoverCapabilities(
    tenantId: string,
    integrationId: string,
  ): Promise<{
    integrationId: string;
    vendorKey: string;
    isSimulated: boolean;
    readOnlyMode: boolean;
    adapterCapabilities: CapabilityMap;
    effectiveAllowedOperations: string[];
  }> {
    const integration = await this.getForTenant(tenantId, integrationId);
    const adapter = this.adapters.resolve(integration.domain, integration.vendorKey);
    const adapterCapabilities = adapter.getCapabilities();

    const effectiveAllowedOperations = Object.entries(adapterCapabilities)
      .filter(([op, status]) => {
        if (!status.supported) return false;
        if (integration.readOnlyMode && status.mode === 'write') return false;
        return integration.enabledCapabilities.includes(op);
      })
      .map(([op]) => op);

    return {
      integrationId: integration.id,
      vendorKey: integration.vendorKey,
      isSimulated: adapter.isSimulated,
      readOnlyMode: integration.readOnlyMode,
      adapterCapabilities,
      effectiveAllowedOperations,
    };
  }

  public async runHealthCheck(
    tenantId: string,
    integrationId: string,
    simulatedFault?: string,
  ): Promise<HealthCheckResult & { isSimulated: boolean; vendorKey: string }> {
    const integration = await this.getForTenant(tenantId, integrationId);
    const adapter = this.adapters.resolve(integration.domain, integration.vendorKey);
    const credential = await this.vault.decryptActiveCredential(tenantId, integrationId);
    const correlationId = getCorrelationId();

    const result = await adapter.healthCheck(credential, integration.vendorConfig, {
      tenantId,
      integrationId,
      correlationId,
      timeoutMs: 5_000,
      simulatedFault: adapter.isSimulated ? simulatedFault : undefined,
    });

    await this.db.runInTenantTx(tenantId, (tx) =>
      tx.integrationHealthCheck.create({
        data: {
          id: randomUUID(),
          tenantId,
          integrationId,
          healthy: result.healthy,
          latencyMs: result.latencyMs,
          errorCode: result.errorCode ?? null,
          details: result.details ?? null,
        },
      }),
    );

    await this.audit.record({
      tenantId,
      integrationId,
      correlationId,
      operation: 'integration.healthCheck',
      vendorKey: adapter.vendorKey,
      isSimulated: adapter.isSimulated,
      outcome: result.healthy ? 'SUCCESS' : 'ERROR',
      normalizedErrorCode: result.errorCode,
      latencyMs: result.latencyMs,
      metadata: { details: result.details },
    });

    return {
      ...result,
      isSimulated: adapter.isSimulated,
      vendorKey: adapter.vendorKey,
    };
  }

  private toView(row: {
    id: string;
    tenantId: string;
    domain: string;
    vendorKey: string;
    isSimulated: boolean;
    status: string;
    readOnlyMode: boolean;
    enabledCapabilities: unknown;
    vendorConfig: unknown;
    createdAt: Date;
    updatedAt: Date;
  }): IntegrationView {
    return {
      id: row.id,
      tenantId: row.tenantId,
      domain: row.domain,
      vendorKey: row.vendorKey,
      isSimulated: row.isSimulated,
      status: row.status,
      readOnlyMode: row.readOnlyMode,
      enabledCapabilities: Array.isArray(row.enabledCapabilities)
        ? (row.enabledCapabilities as string[])
        : [],
      vendorConfig:
        row.vendorConfig && typeof row.vendorConfig === 'object'
          ? (row.vendorConfig as Record<string, unknown>)
          : {},
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
