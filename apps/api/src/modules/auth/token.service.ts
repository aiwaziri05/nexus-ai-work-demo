import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthPrincipal, PrincipalRole } from './auth.types.js';

interface JwtPayload {
  sub: string;
  role: PrincipalRole;
  tenantId?: string;
  aud: string;
  iat: number;
  exp: number;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(`${padded}${'='.repeat(padLen)}`, 'base64');
}

@Injectable()
export class TokenService {
  private readonly secret: Buffer;
  private readonly audience = 'nexus-core-api';

  constructor(config: ConfigService) {
    const rawSecret = config.get<string>('SERVICE_JWT_SECRET');
    if (!rawSecret || Buffer.byteLength(rawSecret, 'utf8') < 32) {
      throw new Error('SERVICE_JWT_SECRET must be at least 32 bytes for HS256 signing');
    }
    this.secret = Buffer.from(rawSecret, 'utf8');
  }

  public issueTenantToken(params: {
    subject: string;
    role: 'TENANT_SERVICE' | 'TENANT_OPERATOR';
    tenantId: string;
    ttlSeconds: number;
  }): { accessToken: string; expiresAt: string } {
    const nowSec = Math.floor(Date.now() / 1000);
    const expSec = nowSec + params.ttlSeconds;

    const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = base64UrlEncode(
      JSON.stringify({
        sub: params.subject,
        role: params.role,
        tenantId: params.tenantId,
        aud: this.audience,
        iat: nowSec,
        exp: expSec,
      } satisfies JwtPayload),
    );

    const signingInput = `${header}.${payload}`;
    const signature = base64UrlEncode(
      createHmac('sha256', this.secret).update(signingInput).digest(),
    );

    return {
      accessToken: `${signingInput}.${signature}`,
      expiresAt: new Date(expSec * 1000).toISOString(),
    };
  }

  public issueAdminToken(params: {
    subject: string;
    role: 'SUPER_ADMIN' | 'FDE_ENGINEER' | 'OPS_SUPPORT' | 'FINANCE_VIEWER';
    ttlSeconds: number;
  }): { accessToken: string; expiresAt: string } {
    const nowSec = Math.floor(Date.now() / 1000);
    const expSec = nowSec + params.ttlSeconds;

    const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = base64UrlEncode(
      JSON.stringify({
        sub: params.subject,
        role: params.role,
        aud: this.audience,
        iat: nowSec,
        exp: expSec,
      } satisfies JwtPayload),
    );

    const signingInput = `${header}.${payload}`;
    const signature = base64UrlEncode(
      createHmac('sha256', this.secret).update(signingInput).digest(),
    );

    return {
      accessToken: `${signingInput}.${signature}`,
      expiresAt: new Date(expSec * 1000).toISOString(),
    };
  }

  public verifyBearerToken(token: string): AuthPrincipal {
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new UnauthorizedException('Malformed bearer token');
    }
    const [headerB64, payloadB64, signatureB64] = parts as [string, string, string];
    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedSig = createHmac('sha256', this.secret).update(signingInput).digest();
    const providedSig = base64UrlDecode(signatureB64);

    if (
      expectedSig.length !== providedSig.length ||
      !timingSafeEqual(expectedSig, providedSig)
    ) {
      throw new UnauthorizedException('Invalid bearer token signature');
    }

    let payload: JwtPayload;
    try {
      payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as JwtPayload;
    } catch {
      throw new UnauthorizedException('Invalid bearer token payload');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== this.audience || !payload.exp || payload.exp <= nowSec) {
      throw new UnauthorizedException('Bearer token expired or invalid audience');
    }

    return {
      subject: payload.sub,
      role: payload.role,
      tenantId: payload.tenantId,
      authScheme: 'bearer_jwt',
    };
  }
}
