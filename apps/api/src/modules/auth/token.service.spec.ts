import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { TokenService } from './token.service.js';

describe('TokenService', () => {
  const validConfig = new ConfigService({
    SERVICE_JWT_SECRET: 'test-service-jwt-secret-that-is-over-32-bytes-long',
  });

  it('issues and verifies tenant-scoped HS256 bearer tokens', () => {
    const tokens = new TokenService(validConfig);
    const issued = tokens.issueTenantToken({
      subject: 'voice-worker-1',
      role: 'TENANT_SERVICE',
      tenantId: '11111111-1111-4111-8111-111111111111',
      ttlSeconds: 300,
    });

    const principal = tokens.verifyBearerToken(issued.accessToken);
    expect(principal).toEqual({
      subject: 'voice-worker-1',
      role: 'TENANT_SERVICE',
      tenantId: '11111111-1111-4111-8111-111111111111',
      authScheme: 'bearer_jwt',
    });
  });

  it('rejects tampered signatures and short signing keys', () => {
    const tokens = new TokenService(validConfig);
    const issued = tokens.issueTenantToken({
      subject: 'worker',
      role: 'TENANT_SERVICE',
      tenantId: '11111111-1111-4111-8111-111111111111',
      ttlSeconds: 300,
    });

    const tampered = `${issued.accessToken.slice(0, -3)}xxx`;
    expect(() => tokens.verifyBearerToken(tampered)).toThrow();

    const weakConfig = new ConfigService({ SERVICE_JWT_SECRET: 'too-short' });
    expect(() => new TokenService(weakConfig)).toThrow(/32 bytes/);
  });
});
