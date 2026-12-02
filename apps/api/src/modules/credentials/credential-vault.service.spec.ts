import { randomBytes, randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { TenantPrismaClient, createDatabaseHandle } from '@nexus/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseService } from '../database/database.service.js';
import { CredentialVaultService } from './credential-vault.service.js';
import { LocalDevKmsProvider } from './kms.provider.js';

describe('CredentialVaultService', () => {
  let dbClient: TenantPrismaClient;
  let vault: CredentialVaultService;
  let tenantAId = '';
  let tenantBId = '';
  let integrationAId = '';

  beforeAll(async () => {
    const handle = await createDatabaseHandle({ databaseUrl: 'pglite://memory' });
    dbClient = new TenantPrismaClient(handle);

    const masterKey = randomBytes(32).toString('base64');
    const config = new ConfigService({
      LOCAL_KMS_MASTER_KEY_BASE64: masterKey,
    });
    const kms = new LocalDevKmsProvider(config);
    vault = new CredentialVaultService(dbClient as unknown as DatabaseService, kms);

    const [a, b] = await dbClient.runAsSystem(async (prisma) => [
      await prisma.tenant.create({ data: { id: randomUUID(), slug: 'vault-a', name: 'Vault A' } }),
      await prisma.tenant.create({ data: { id: randomUUID(), slug: 'vault-b', name: 'Vault B' } }),
    ]);
    tenantAId = a.id;
    tenantBId = b.id;

    const intA = await dbClient.runInTenantTx(tenantAId, (tx) =>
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
    integrationAId = intA.id;
  }, 30_000);

  afterAll(async () => {
    await dbClient?.close();
  });

  it('encrypts, rotates, and decrypts credentials while never exposing secrets in metadata', async () => {
    const v1 = await vault.storeCredential(tenantAId, integrationAId, {
      authType: 'API_KEY',
      payload: { apiKey: 'super-secret-v1-9988' },
    });
    expect(v1.keyVersion).toBe(1);
    expect(v1.maskedHint).toBe('****9988');
    expect(JSON.stringify(v1)).not.toContain('super-secret-v1-9988');

    const decrypted1 = await vault.decryptActiveCredential(tenantAId, integrationAId);
    expect(decrypted1).toEqual({ apiKey: 'super-secret-v1-9988' });

    // Rotate to v2
    const v2 = await vault.storeCredential(tenantAId, integrationAId, {
      authType: 'API_KEY',
      payload: { apiKey: 'super-secret-v2-7766' },
    });
    expect(v2.keyVersion).toBe(2);
    expect(v2.maskedHint).toBe('****7766');

    const decrypted2 = await vault.decryptActiveCredential(tenantAId, integrationAId);
    expect(decrypted2).toEqual({ apiKey: 'super-secret-v2-7766' });

    const list = await vault.listMetadata(tenantAId, integrationAId);
    expect(list).toHaveLength(2);
    expect(list[0]?.status).toBe('ACTIVE');
    expect(list[1]?.status).toBe('REVOKED');
  });

  it('rejects cross-tenant decryption attempts via AES-256-GCM AAD binding', async () => {
    const rawRow = await dbClient.runInTenantTx(tenantAId, (tx) =>
      tx.credentialRecord.findFirstOrThrow({
        where: { tenantId: tenantAId, integrationId: integrationAId, status: 'ACTIVE' },
      }),
    );

    // Attempting to decrypt Tenant A's ciphertext under Tenant B's ID MUST fail auth tag check
    await expect(vault.decryptRecordPayload(tenantBId, integrationAId, rawRow)).rejects.toMatchObject(
      { code: 'AUTH_INVALID_CREDENTIALS' },
    );
  });
});
