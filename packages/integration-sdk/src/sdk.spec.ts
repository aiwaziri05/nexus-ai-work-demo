import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { IntegrationError } from '@nexus/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CircuitBreakerRegistry,
  InMemorySlidingWindowRateLimiter,
  VendorHttpClient,
  assertRateLimit,
  redactString,
  redactUnknown,
} from './index.js';

describe('@nexus/integration-sdk', () => {
  let baseUrl = '';
  let flaky429Calls = 0;
  let writeTimeoutCalls = 0;

  const server = createServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', count: 3 }));
      return;
    }
    if (req.url === '/schema-drift') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ unexpected: true }));
      return;
    }
    if (req.url === '/auth-fail') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid API key super-secret' }));
      return;
    }
    if (req.url === '/flaky-429') {
      flaky429Calls += 1;
      if (flaky429Calls === 1) {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '0' });
        res.end(JSON.stringify({ message: 'Slow down' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', count: flaky429Calls }));
      return;
    }
    if (req.url === '/slow-write') {
      writeTimeoutCalls += 1;
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'ok', count: 1 }));
        }
      }, 700);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  const okSchema = z.object({ status: z.literal('ok'), count: z.number() });
  const client = new VendorHttpClient();

  it('validates responses and propagates correlation IDs', async () => {
    const result = await client.request({
      url: `${baseUrl}/ok`,
      method: 'GET',
      responseSchema: okSchema,
      correlationId: 'corr-1',
      timeoutMs: 2_000,
      operationMode: 'read',
    });
    expect(result.data).toEqual({ status: 'ok', count: 3 });
    expect(result.retryCount).toBe(0);
  });

  it('fails fast with SCHEMA_DRIFT_ERROR on malformed upstream payload', async () => {
    await expect(
      client.request({
        url: `${baseUrl}/schema-drift`,
        method: 'GET',
        responseSchema: okSchema,
        correlationId: 'corr-2',
        timeoutMs: 2_000,
        operationMode: 'read',
      }),
    ).rejects.toMatchObject({ code: 'SCHEMA_DRIFT_ERROR', httpStatus: 502 });
  });

  it('normalizes 401 without echoing raw vendor body', async () => {
    await expect(
      client.request({
        url: `${baseUrl}/auth-fail`,
        method: 'GET',
        responseSchema: okSchema,
        correlationId: 'corr-3',
        timeoutMs: 2_000,
        operationMode: 'read',
      }),
    ).rejects.toMatchObject({
      code: 'AUTH_INVALID_CREDENTIALS',
      httpStatus: 401,
      retryable: false,
    });
  });

  it('retries 429 respecting Retry-After and succeeds', async () => {
    flaky429Calls = 0;
    const result = await client.request({
      url: `${baseUrl}/flaky-429`,
      method: 'GET',
      responseSchema: okSchema,
      correlationId: 'corr-4',
      timeoutMs: 2_000,
      operationMode: 'read',
      baseBackoffMs: 10,
    });
    expect(result.data.count).toBe(2);
    expect(result.retryCount).toBe(1);
  });

  it('never auto-retries a write operation after timeout', async () => {
    writeTimeoutCalls = 0;
    await expect(
      client.request({
        url: `${baseUrl}/slow-write`,
        method: 'POST',
        body: { room: 'deluxe' },
        responseSchema: okSchema,
        correlationId: 'corr-5',
        timeoutMs: 250,
        operationMode: 'write',
        maxRetries: 2,
      }),
    ).rejects.toMatchObject({
      code: 'UPSTREAM_TIMEOUT',
      httpStatus: 504,
      retryable: false,
    });
    expect(writeTimeoutCalls).toBeLessThanOrEqual(1);
  });

  it('opens circuit breaker after threshold and recovers after cooldown', () => {
    let now = 1_000;
    const cb = new CircuitBreakerRegistry({ failureThreshold: 2, cooldownMs: 5_000, now: () => now });
    cb.recordFailure('int-1');
    expect(cb.getState('int-1')).toBe('CLOSED');
    cb.recordFailure('int-1');
    expect(cb.getState('int-1')).toBe('OPEN');
    expect(() => cb.assertAllowed('int-1')).toThrow(IntegrationError);

    now += 5_000;
    expect(cb.getState('int-1')).toBe('HALF_OPEN');
    cb.assertAllowed('int-1');
    cb.recordSuccess('int-1');
    expect(cb.getState('int-1')).toBe('CLOSED');
  });

  it('enforces sliding-window rate limits', async () => {
    let now = 10_000;
    const limiter = new InMemorySlidingWindowRateLimiter(() => now);
    await assertRateLimit(limiter, 'k1', 2, 1_000);
    await assertRateLimit(limiter, 'k1', 2, 1_000);
    await expect(assertRateLimit(limiter, 'k1', 2, 1_000)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      httpStatus: 429,
    });
    now += 1_001;
    await expect(assertRateLimit(limiter, 'k1', 2, 1_000)).resolves.toBeUndefined();
  });

  it('redacts sensitive keys and bearer tokens recursively', () => {
    const clean = redactUnknown(
      {
        apiKey: 'secret-123',
        nested: { authorization: 'Bearer abc.def.ghi', ok: 'safe' },
      },
      ['secret-123'],
    );
    expect(clean).toEqual({
      apiKey: '[REDACTED]',
      nested: { authorization: '[REDACTED]', ok: 'safe' },
    });
    expect(redactString('Failed with Bearer tok_999 and my-key', ['my-key'])).toBe(
      'Failed with Bearer [REDACTED] and [REDACTED]',
    );
  });
});
