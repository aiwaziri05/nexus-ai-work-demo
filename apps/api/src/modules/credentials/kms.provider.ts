import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface KmsProvider {
  readonly kmsKeyId: string;
  wrapKey(plaintextDek: Buffer): Promise<Buffer>;
  unwrapKey(encryptedDek: Buffer): Promise<Buffer>;
}

export const KMS_PROVIDER = Symbol('KMS_PROVIDER');

/**
 * Local development / CI envelope KMS provider wrapping DEKs with a 256-bit AES-GCM master key.
 * Production deployments swap this token for an AWS/GCP Cloud KMS provider implementing KmsProvider.
 */
@Injectable()
export class LocalDevKmsProvider implements KmsProvider {
  public readonly kmsKeyId = 'local-dev-kms-v1';
  private readonly masterKey: Buffer;

  constructor(config: ConfigService) {
    const encoded = config.get<string>('LOCAL_KMS_MASTER_KEY_BASE64');
    if (!encoded) {
      throw new Error('LOCAL_KMS_MASTER_KEY_BASE64 is required when KMS_PROVIDER=local');
    }
    const decoded = Buffer.from(encoded, 'base64');
    if (decoded.length !== 32) {
      throw new Error(
        `LOCAL_KMS_MASTER_KEY_BASE64 must decode to exactly 32 bytes (received ${decoded.length})`,
      );
    }
    this.masterKey = decoded;
  }

  public async wrapKey(plaintextDek: Buffer): Promise<Buffer> {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintextDek), cipher.final()]);
    const authTag = cipher.getAuthTag();
    // Wire format: [12-byte IV][16-byte AuthTag][Ciphertext]
    return Buffer.concat([iv, authTag, ciphertext]);
  }

  public async unwrapKey(encryptedDek: Buffer): Promise<Buffer> {
    if (encryptedDek.length <= 28) {
      throw new Error('Corrupted wrapped DEK buffer');
    }
    const iv = encryptedDek.subarray(0, 12);
    const authTag = encryptedDek.subarray(12, 28);
    const ciphertext = encryptedDek.subarray(28);
    const decipher = createDecipheriv('aes-256-gcm', this.masterKey, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }
}
