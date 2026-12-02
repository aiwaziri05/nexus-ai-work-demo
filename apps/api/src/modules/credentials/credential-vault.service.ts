import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { IntegrationError, type UpsertCredentialInput } from '@nexus/contracts';
import { CredentialStatus } from '@nexus/database';
import { DatabaseService } from '../database/database.service.js';
import { KMS_PROVIDER, type KmsProvider } from './kms.provider.js';

export interface CredentialMetadata {
  id: string;
  integrationId: string;
  authType: string;
  keyVersion: number;
  maskedHint: string;
  kmsKeyId: string;
  status: string;
  expiresAt: string | null;
  rotatedAt: string;
}

export interface EncryptedBlobEnvelope {
  encryptedPayload: Uint8Array<ArrayBuffer>;
  encryptedDek: Uint8Array<ArrayBuffer>;
  iv: Uint8Array<ArrayBuffer>;
  authTag: Uint8Array<ArrayBuffer>;
  kmsKeyId: string;
}

function buildMaskedHint(payload: Record<string, unknown>): string {
  const firstSecret = Object.values(payload).find(
    (v): v is string => typeof v === 'string' && v.length > 0,
  );
  if (!firstSecret) {
    return '****';
  }
  if (firstSecret.length <= 4) {
    return '****';
  }
  return `****${firstSecret.slice(-4)}`;
}

function buildAad(tenantId: string, integrationId: string, keyVersion: number): Buffer {
  return Buffer.from(`${tenantId}:${integrationId}:${keyVersion}`, 'utf8');
}

@Injectable()
export class CredentialVaultService {
  constructor(
    private readonly db: DatabaseService,
    @Inject(KMS_PROVIDER) private readonly kms: KmsProvider,
  ) {}

  /**
   * Envelope-encrypts a vendor credential payload using a fresh 256-bit DEK and AES-256-GCM
   * with tenant-bound AAD (`tenantId:integrationId:keyVersion`). Rotates any previous ACTIVE version.
   * Never returns plaintext secret material.
   */
  public async storeCredential(
    tenantId: string,
    integrationId: string,
    input: UpsertCredentialInput,
  ): Promise<CredentialMetadata> {
    return this.db.runInTenantTx(tenantId, async (tx) => {
      const integration = await tx.integration.findFirst({
        where: { id: integrationId, tenantId },
      });
      if (!integration) {
        throw new NotFoundException('Integration not found for tenant');
      }

      const latest = await tx.credentialRecord.findFirst({
        where: { integrationId, tenantId },
        orderBy: { keyVersion: 'desc' },
      });
      const nextVersion = (latest?.keyVersion ?? 0) + 1;

      const dek = randomBytes(32);
      const iv = randomBytes(12);
      const aad = buildAad(tenantId, integrationId, nextVersion);
      const plaintext = Buffer.from(JSON.stringify(input.payload), 'utf8');

      const cipher = createCipheriv('aes-256-gcm', dek, iv);
      cipher.setAAD(aad);
      const encryptedPayload = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const authTag = cipher.getAuthTag();

      const encryptedDek = await this.kms.wrapKey(dek);
      dek.fill(0);
      plaintext.fill(0);

      await tx.credentialRecord.updateMany({
        where: { integrationId, tenantId, status: CredentialStatus.ACTIVE },
        data: { status: CredentialStatus.REVOKED },
      });

      const created = await tx.credentialRecord.create({
        data: {
          id: randomUUID(),
          tenantId,
          integrationId,
          authType: input.authType,
          encryptedPayload: new Uint8Array(encryptedPayload),
          encryptedDek: new Uint8Array(encryptedDek),
          kmsKeyId: this.kms.kmsKeyId,
          iv: new Uint8Array(iv),
          authTag: new Uint8Array(authTag),
          keyVersion: nextVersion,
          maskedHint: buildMaskedHint(input.payload),
          expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
          status: CredentialStatus.ACTIVE,
        },
      });

      return {
        id: created.id,
        integrationId: created.integrationId,
        authType: created.authType,
        keyVersion: created.keyVersion,
        maskedHint: created.maskedHint,
        kmsKeyId: created.kmsKeyId,
        status: created.status,
        expiresAt: created.expiresAt ? created.expiresAt.toISOString() : null,
        rotatedAt: created.rotatedAt.toISOString(),
      };
    });
  }

  /**
   * Lists write-only credential metadata (never exposes encrypted bytes or plaintext secrets).
   */
  public async listMetadata(
    tenantId: string,
    integrationId: string,
  ): Promise<CredentialMetadata[]> {
    return this.db.runInTenantTx(tenantId, async (tx) => {
      const rows = await tx.credentialRecord.findMany({
        where: { tenantId, integrationId },
        orderBy: { keyVersion: 'desc' },
      });

      return rows.map((row) => ({
        id: row.id,
        integrationId: row.integrationId,
        authType: row.authType,
        keyVersion: row.keyVersion,
        maskedHint: row.maskedHint,
        kmsKeyId: row.kmsKeyId,
        status: row.status,
        expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
        rotatedAt: row.rotatedAt.toISOString(),
      }));
    });
  }

  /**
   * Just-in-time in-memory decryption for outbound adapter execution.
   * Cryptographically verifies AAD (`tenantId:integrationId:keyVersion`) to defeat cross-tenant tampering.
   */
  public async decryptActiveCredential(
    tenantId: string,
    integrationId: string,
  ): Promise<Record<string, unknown>> {
    const record = await this.db.runInTenantTx(tenantId, (tx) =>
      tx.credentialRecord.findFirst({
        where: { tenantId, integrationId, status: CredentialStatus.ACTIVE },
        orderBy: { keyVersion: 'desc' },
      }),
    );

    if (!record) {
      throw new IntegrationError({
        code: 'AUTH_INVALID_CREDENTIALS',
        message: 'No active integration credential configured',
        retryable: false,
      });
    }

    if (record.expiresAt && record.expiresAt.getTime() <= Date.now()) {
      throw new IntegrationError({
        code: 'AUTH_EXPIRED_TOKEN',
        message: 'Integration credential has expired',
        retryable: false,
      });
    }

    return this.decryptRecordPayload(tenantId, integrationId, record);
  }

  public async decryptRecordPayload(
    tenantId: string,
    integrationId: string,
    record: {
      encryptedPayload: Uint8Array;
      encryptedDek: Uint8Array;
      iv: Uint8Array;
      authTag: Uint8Array;
      keyVersion: number;
    },
  ): Promise<Record<string, unknown>> {
    const dek = await this.kms.unwrapKey(Buffer.from(record.encryptedDek));
    try {
      const decipher = createDecipheriv('aes-256-gcm', dek, Buffer.from(record.iv));
      decipher.setAAD(buildAad(tenantId, integrationId, record.keyVersion));
      decipher.setAuthTag(Buffer.from(record.authTag));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(record.encryptedPayload)),
        decipher.final(),
      ]);
      return JSON.parse(plaintext.toString('utf8')) as Record<string, unknown>;
    } catch {
      throw new IntegrationError({
        code: 'AUTH_INVALID_CREDENTIALS',
        message: 'Credential integrity verification failed',
        retryable: false,
      });
    } finally {
      dek.fill(0);
    }
  }

  /**
   * Envelope-encrypts arbitrary tenant-scoped sensitive JSON (e.g., redacted call transcripts)
   * using a fresh 256-bit DEK and AES-256-GCM bound to `${tenantId}:${scopeId}` AAD.
   */
  public async encryptTenantBlob(
    tenantId: string,
    scopeId: string,
    payload: unknown,
  ): Promise<EncryptedBlobEnvelope> {
    const dek = randomBytes(32);
    const iv = randomBytes(12);
    const aad = Buffer.from(`${tenantId}:${scopeId}:blob`, 'utf8');
    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');

    try {
      const cipher = createCipheriv('aes-256-gcm', dek, iv);
      cipher.setAAD(aad);
      const encryptedPayload = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const authTag = cipher.getAuthTag();
      const encryptedDek = await this.kms.wrapKey(dek);

      return {
        encryptedPayload: Uint8Array.from(encryptedPayload),
        encryptedDek: Uint8Array.from(encryptedDek),
        iv: Uint8Array.from(iv),
        authTag: Uint8Array.from(authTag),
        kmsKeyId: this.kms.kmsKeyId,
      };
    } finally {
      dek.fill(0);
      plaintext.fill(0);
    }
  }

  public async decryptTenantBlob<T = unknown>(
    tenantId: string,
    scopeId: string,
    envelope: {
      encryptedPayload: Uint8Array;
      encryptedDek: Uint8Array;
      iv: Uint8Array;
      authTag: Uint8Array;
    },
  ): Promise<T> {
    const dek = await this.kms.unwrapKey(Buffer.from(envelope.encryptedDek));
    try {
      const decipher = createDecipheriv('aes-256-gcm', dek, Buffer.from(envelope.iv));
      decipher.setAAD(Buffer.from(`${tenantId}:${scopeId}:blob`, 'utf8'));
      decipher.setAuthTag(Buffer.from(envelope.authTag));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(envelope.encryptedPayload)),
        decipher.final(),
      ]);
      return JSON.parse(plaintext.toString('utf8')) as T;
    } catch {
      throw new IntegrationError({
        code: 'AUTH_INVALID_CREDENTIALS',
        message: 'Encrypted blob integrity verification failed',
        retryable: false,
      });
    } finally {
      dek.fill(0);
    }
  }
}
