import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TenantPrismaClient, createDatabaseHandle } from './index.js';

describe('@nexus/database PostgreSQL RLS & constraints', () => {
  let db: TenantPrismaClient;
  let tenantAId = '';
  let tenantBId = '';
  let integrationAId = '';
  let integrationBId = '';

  beforeAll(async () => {
    const handle = await createDatabaseHandle({ databaseUrl: 'pglite://memory' });
    db = new TenantPrismaClient(handle);

    const [tenantA, tenantB] = await db.runAsSystem(async (prisma) => {
      const a = await prisma.tenant.create({
        data: { id: randomUUID(), slug: 'hotel-alpha', name: 'Hotel Alpha' },
      });
      const b = await prisma.tenant.create({
        data: { id: randomUUID(), slug: 'hotel-beta', name: 'Hotel Beta' },
      });
      return [a, b];
    });

    tenantAId = tenantA.id;
    tenantBId = tenantB.id;

    const intA = await db.runInTenantTx(tenantAId, (tx) =>
      tx.integration.create({
        data: {
          id: randomUUID(),
          tenantId: tenantAId,
          domain: 'hotel',
          vendorKey: 'mock-hotel',
          isSimulated: true,
        },
      }),
    );

    const intB = await db.runInTenantTx(tenantBId, (tx) =>
      tx.integration.create({
        data: {
          id: randomUUID(),
          tenantId: tenantBId,
          domain: 'hotel',
          vendorKey: 'mock-hotel',
          isSimulated: true,
        },
      }),
    );

    integrationAId = intA.id;
    integrationBId = intB.id;
  }, 60_000);

  afterAll(async () => {
    await db?.close();
  });

  it('enforces PostgreSQL FORCE RLS so Tenant A cannot read Tenant B integrations', async () => {
    const visibleToA = await db.runInTenantTx(tenantAId, (tx) => tx.integration.findMany());
    expect(visibleToA).toHaveLength(1);
    expect(visibleToA[0]?.id).toBe(integrationAId);

    const crossTenantLookup = await db.runInTenantTx(tenantAId, (tx) =>
      tx.integration.findUnique({ where: { id: integrationBId } }),
    );
    expect(crossTenantLookup).toBeNull();
  });

  it('blocks inserting rows with a mismatched tenantId under RLS WITH CHECK', async () => {
    await expect(
      db.runInTenantTx(tenantAId, (tx) =>
        tx.integrationHealthCheck.create({
          data: {
            id: randomUUID(),
            tenantId: tenantBId,
            integrationId: integrationBId,
            healthy: true,
            latencyMs: 12,
          },
        }),
      ),
    ).rejects.toThrow();
  });

  it('enforces append-only privileges on integration_audit_logs under app_runtime role', async () => {
    const created = await db.runInTenantTx(tenantAId, (tx) =>
      tx.integrationAuditLog.create({
        data: {
          id: randomUUID(),
          tenantId: tenantAId,
          integrationId: integrationAId,
          correlationId: 'corr-rls-1',
          operation: 'hotel.checkAvailability',
          vendorKey: 'mock-hotel',
          isSimulated: true,
          outcome: 'SUCCESS',
          latencyMs: 42,
        },
      }),
    );

    // UPDATE must fail under app_runtime role
    await expect(
      db.runInTenantTx(tenantAId, (tx) =>
        tx.integrationAuditLog.update({
          where: { id: created.id },
          data: { outcome: 'TAMPERED' },
        }),
      ),
    ).rejects.toThrow();

    // DELETE must fail under app_runtime role
    await expect(
      db.runInTenantTx(tenantAId, (tx) =>
        tx.integrationAuditLog.delete({ where: { id: created.id } }),
      ),
    ).rejects.toThrow();
  });

  it('enforces unique composite constraints on idempotency_keys and webhook_events', async () => {
    await db.runInTenantTx(tenantAId, (tx) =>
      tx.idempotencyKey.create({
        data: {
          id: randomUUID(),
          tenantId: tenantAId,
          operation: 'hotel.createReservation',
          idempotencyKey: 'idem-1',
          requestHash: 'hash-a',
          expiresAt: new Date(Date.now() + 60_000),
        },
      }),
    );

    await expect(
      db.runInTenantTx(tenantAId, (tx) =>
        tx.idempotencyKey.create({
          data: {
            id: randomUUID(),
            tenantId: tenantAId,
            operation: 'hotel.createReservation',
            idempotencyKey: 'idem-1',
            requestHash: 'hash-a',
            expiresAt: new Date(Date.now() + 60_000),
          },
        }),
      ),
    ).rejects.toThrow();

    await db.runInTenantTx(tenantAId, (tx) =>
      tx.webhookEvent.create({
        data: {
          id: randomUUID(),
          tenantId: tenantAId,
          integrationId: integrationAId,
          vendorEventId: 'evt-100',
          eventType: 'reservation.created',
          payloadSha256: 'abc',
        },
      }),
    );

    await expect(
      db.runInTenantTx(tenantAId, (tx) =>
        tx.webhookEvent.create({
          data: {
            id: randomUUID(),
            tenantId: tenantAId,
            integrationId: integrationAId,
            vendorEventId: 'evt-100',
            eventType: 'reservation.created',
            payloadSha256: 'abc',
          },
        }),
      ),
    ).rejects.toThrow();
  });

  it('enforces RLS isolation and append-only immutability on Phase 5 usage_records', async () => {
    const usageA = await db.runInTenantTx(tenantAId, (tx) =>
      tx.usageRecord.create({
        data: {
          id: randomUUID(),
          tenantId: tenantAId,
          metricType: 'TELEPHONY_SECONDS',
          quantity: 60,
          unit: 'seconds',
          unitCostUsdMicros: 250,
          totalCostUsdMicros: 15_000,
          provider: 'livekit-sip',
        },
      }),
    );

    // Tenant B must NOT see Tenant A's usage records
    const visibleToB = await db.runInTenantTx(tenantBId, (tx) => tx.usageRecord.findMany());
    expect(visibleToB).toHaveLength(0);

    // UPDATE must fail under app_runtime role (append-only billing ledger)
    await expect(
      db.runInTenantTx(tenantAId, (tx) =>
        tx.usageRecord.update({
          where: { id: usageA.id },
          data: { quantity: 0 },
        }),
      ),
    ).rejects.toThrow();

    // DELETE must fail under app_runtime role
    await expect(
      db.runInTenantTx(tenantAId, (tx) => tx.usageRecord.delete({ where: { id: usageA.id } })),
    ).rejects.toThrow();
  });

  it('enforces append-only immutability on Phase 6 admin_audit_logs under app_runtime role', async () => {
    const auditEntry = await db.runInTenantTx(tenantAId, (tx) =>
      tx.adminAuditLog.create({
        data: {
          id: randomUUID(),
          actorSubject: 'fde@nexus.local',
          actorRole: 'FDE_ENGINEER',
          targetTenantId: tenantAId,
          action: 'CREDENTIAL_ROTATED',
          resourceType: 'credential_record',
          redactedDiff: { maskedHint: '****1234' },
        },
      }),
    );

    await expect(
      db.runInTenantTx(tenantAId, (tx) =>
        tx.adminAuditLog.update({
          where: { id: auditEntry.id },
          data: { action: 'TAMPERED' },
        }),
      ),
    ).rejects.toThrow();

    await expect(
      db.runInTenantTx(tenantAId, (tx) =>
        tx.adminAuditLog.delete({ where: { id: auditEntry.id } }),
      ),
    ).rejects.toThrow();
  });
});
