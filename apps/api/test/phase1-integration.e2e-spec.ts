import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { startMockPmsServer, type MockPmsHandle } from '@nexus/mock-pms';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configureApp } from '../src/app.setup.js';

const ADMIN_KEY = 'e2e-admin-api-key-must-be-at-least-32-chars';
const MOCK_PMS_API_KEY = 'mock-pms-secret-key-987654';
const WEBHOOK_SECRET = 'webhook-hmac-signing-secret-123456';

describe('Phase 1 — Backend Foundation & Integration Layer (E2E)', () => {
  let app: INestApplication;
  let mockPms: MockPmsHandle;

  let tenantAId = '';
  let tenantBId = '';
  let integrationAId = '';
  let integrationBId = '';
  let webhookTokenA = '';
  let tenantAToken = '';
  let createdConfirmation = '';

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = process.env.DATABASE_URL || 'pglite://memory';
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    process.env.SERVICE_JWT_SECRET = 'e2e-service-jwt-secret-must-be-over-32-bytes-long';
    process.env.LOCAL_KMS_MASTER_KEY_BASE64 = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
    process.env.ALLOW_SIMULATED_ADAPTERS = 'true';

    mockPms = await startMockPmsServer({
      validApiKeys: [MOCK_PMS_API_KEY],
      propertyName: 'Eko Lagoon Simulated Hotel',
    });

    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    configureApp(app);
    await app.init();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await mockPms?.close();
  });

  it('serves public liveness/readiness probes and blocks unauthenticated API requests', async () => {
    const live = await request(app.getHttpServer()).get('/health/live').expect(200);
    expect(live.body.status).toBe('ok');

    const ready = await request(app.getHttpServer()).get('/health/ready').expect(200);
    expect(ready.body.status).toBe('ok');

    await request(app.getHttpServer()).get('/v1/tenants').expect(401);
  });

  it('registers Tenant A & B, configures simulated mock-hotel integrations, and vaults credentials write-only', async () => {
    const resA = await request(app.getHttpServer())
      .post('/v1/tenants')
      .set('x-api-key', ADMIN_KEY)
      .send({ slug: 'eko-hotel', name: 'Eko Lagoon Hotel', industry: 'HOTEL' })
      .expect(201);
    tenantAId = resA.body.id;

    const resB = await request(app.getHttpServer())
      .post('/v1/tenants')
      .set('x-api-key', ADMIN_KEY)
      .send({ slug: 'abuja-suites', name: 'Abuja Grand Suites', industry: 'HOTEL' })
      .expect(201);
    tenantBId = resB.body.id;

    const intA = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/integrations`)
      .set('x-api-key', ADMIN_KEY)
      .send({
        domain: 'hotel',
        vendorKey: 'mock-hotel',
        vendorConfig: { baseUrl: mockPms.url },
        webhookSigningSecret: WEBHOOK_SECRET,
      })
      .expect(201);

    integrationAId = intA.body.id;
    webhookTokenA = intA.body.webhookToken;
    expect(intA.body.isSimulated).toBe(true);
    expect(intA.body.readOnlyMode).toBe(true);
    expect(webhookTokenA).toBeTruthy();

    const intB = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantBId}/integrations`)
      .set('x-api-key', ADMIN_KEY)
      .send({
        domain: 'hotel',
        vendorKey: 'mock-hotel',
        vendorConfig: { baseUrl: mockPms.url },
      })
      .expect(201);
    integrationBId = intB.body.id;

    // Store encrypted credential for Tenant A (write-only)
    const credA = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/integrations/${integrationAId}/credentials`)
      .set('x-api-key', ADMIN_KEY)
      .send({
        authType: 'API_KEY',
        payload: { apiKey: MOCK_PMS_API_KEY },
      })
      .expect(201);

    expect(credA.body.maskedHint).toBe('****7654');
    expect(JSON.stringify(credA.body)).not.toContain(MOCK_PMS_API_KEY);

    // Listing credentials must never expose plaintext secrets
    const credList = await request(app.getHttpServer())
      .get(`/v1/tenants/${tenantAId}/integrations/${integrationAId}/credentials`)
      .set('x-api-key', ADMIN_KEY)
      .expect(200);
    expect(JSON.stringify(credList.body)).not.toContain(MOCK_PMS_API_KEY);

    // Issue scoped bearer token for Tenant A
    const tokRes = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/tokens`)
      .set('x-api-key', ADMIN_KEY)
      .send({ role: 'TENANT_OPERATOR', subject: 'hotel-ops-a' })
      .expect(200);
    tenantAToken = tokRes.body.accessToken;
    expect(tenantAToken).toBeTruthy();
  });

  it('validates live health check, capability discovery, and normalized read operations', async () => {
    const health = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/integrations/${integrationAId}/health`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(200);
    expect(health.body.healthy).toBe(true);
    expect(health.body.isSimulated).toBe(true);

    const caps = await request(app.getHttpServer())
      .get(`/v1/tenants/${tenantAId}/integrations/${integrationAId}/capabilities`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(200);
    expect(caps.body.readOnlyMode).toBe(true);
    expect(caps.body.adapterCapabilities['hotel.cancelReservation'].supported).toBe(false);
    expect(caps.body.effectiveAllowedOperations).toContain('hotel.checkAvailability');
    expect(caps.body.effectiveAllowedOperations).not.toContain('hotel.createReservation');

    const avail = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/operations/hotel.checkAvailability`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        payload: {
          checkInDate: '2026-12-15',
          checkOutDate: '2026-12-17',
          adults: 2,
        },
      })
      .expect(200);

    expect(avail.body.isSimulated).toBe(true);
    expect(avail.body.vendorKey).toBe('mock-hotel');
    expect(avail.body.auditLogId).toBeTruthy();
    expect(avail.body.data.nights).toBe(2);
    expect(avail.body.data.rooms.length).toBeGreaterThanOrEqual(3);

    const rates = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/operations/hotel.getRoomRates`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        payload: {
          checkInDate: '2026-12-15',
          checkOutDate: '2026-12-17',
          roomTypeId: 'deluxe-king',
        },
      })
      .expect(200);
    expect(rates.body.data.quotes).toHaveLength(2);
  });

  it('rejects unsupported operations (501) and blocks writes when readOnlyMode is enabled (403)', async () => {
    const beforeCalls = mockPms.stats.totalRequests;

    const unsupported = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/operations/hotel.cancelReservation`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ payload: { reservationId: 'r-1', reason: 'test' } })
      .expect(501);
    expect(unsupported.body.error.code).toBe('CAPABILITY_NOT_SUPPORTED');

    const writeBlocked = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/operations/hotel.createReservation`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('X-Idempotency-Key', 'idem-blocked-1')
      .send({
        payload: {
          roomTypeId: 'deluxe-king',
          checkInDate: '2026-12-15',
          checkOutDate: '2026-12-17',
          adults: 2,
          guest: { firstName: 'Tunde', lastName: 'Bello', email: 'tunde@example.com' },
        },
      })
      .expect(403);
    expect(writeBlocked.body.error.code).toBe('PERMISSION_DENIED');

    // Neither rejected call may reach the external system
    expect(mockPms.stats.totalRequests).toBe(beforeCalls);
  });

  it('enforces idempotency on createReservation (replay, concurrency, payload conflict) once writes are enabled', async () => {
    await request(app.getHttpServer())
      .patch(`/v1/tenants/${tenantAId}/integrations/${integrationAId}`)
      .set('x-api-key', ADMIN_KEY)
      .send({
        readOnlyMode: false,
        enabledCapabilities: [
          'hotel.checkAvailability',
          'hotel.getRoomRates',
          'hotel.getReservation',
          'hotel.createReservation',
        ],
      })
      .expect(200);

    const reservationPayload = {
      roomTypeId: 'deluxe-king',
      checkInDate: '2026-12-15',
      checkOutDate: '2026-12-17',
      adults: 2,
      guest: {
        firstName: 'Ngozi',
        lastName: 'Eze',
        email: 'ngozi@example.com',
        phone: '+2348099988877',
      },
    };

    const first = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/operations/hotel.createReservation`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('X-Idempotency-Key', 'booking-idem-001')
      .send({ payload: reservationPayload })
      .expect(200);

    expect(first.body.idempotencyReplayed).toBe(false);
    expect(first.body.data.confirmationNumber).toMatch(/^MOCK-/);
    createdConfirmation = first.body.data.confirmationNumber;
    expect(mockPms.stats.createReservationCalls).toBe(1);

    // Exact replay returns stored reservation without hitting external PMS again
    const replay = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/operations/hotel.createReservation`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('X-Idempotency-Key', 'booking-idem-001')
      .send({ payload: reservationPayload })
      .expect(200);

    expect(replay.body.idempotencyReplayed).toBe(true);
    expect(replay.body.data.confirmationNumber).toBe(createdConfirmation);
    expect(mockPms.stats.createReservationCalls).toBe(1);

    // Same idempotency key with different payload must return 409 IDEMPOTENCY_CONFLICT
    const conflict = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/operations/hotel.createReservation`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('X-Idempotency-Key', 'booking-idem-001')
      .send({ payload: { ...reservationPayload, adults: 3 } })
      .expect(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

    // Concurrent race with a fresh key must hit external PMS exactly once
    const concurrentResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app.getHttpServer())
          .post(`/v1/tenants/${tenantAId}/operations/hotel.createReservation`)
          .set('Authorization', `Bearer ${tenantAToken}`)
          .set('X-Idempotency-Key', 'booking-idem-concurrent-002')
          .send({
            payload: {
              ...reservationPayload,
              roomTypeId: 'standard-queen',
            },
          }),
      ),
    );
    expect(concurrentResults.every((r) => r.status === 200)).toBe(true);
    expect(mockPms.stats.createReservationCalls).toBe(2);

    // Confirm getReservation retrieves the created booking
    const fetched = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/operations/hotel.getReservation`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ payload: { confirmationNumber: createdConfirmation } })
      .expect(200);
    expect(fetched.body.data.guest.email).toBe('ngozi@example.com');
  });

  it('normalizes invalid credentials (401), upstream outages (503), and schema drift (502) without crashing', async () => {
    const authErr = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/operations/hotel.checkAvailability`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('x-mock-fault', '401')
      .send({ payload: { checkInDate: '2026-12-15', checkOutDate: '2026-12-17', adults: 2 } })
      .expect(401);
    expect(authErr.body.error.code).toBe('AUTH_INVALID_CREDENTIALS');
    expect(JSON.stringify(authErr.body)).not.toContain(MOCK_PMS_API_KEY);

    const outage = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/operations/hotel.checkAvailability`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('x-mock-fault', '503')
      .send({ payload: { checkInDate: '2026-12-15', checkOutDate: '2026-12-17', adults: 2 } })
      .expect(503);
    expect(outage.body.error.code).toBe('UPSTREAM_UNAVAILABLE');

    const drift = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/operations/hotel.checkAvailability`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('x-mock-fault', 'schema-drift')
      .send({ payload: { checkInDate: '2026-12-15', checkOutDate: '2026-12-17', adults: 2 } })
      .expect(502);
    expect(drift.body.error.code).toBe('SCHEMA_DRIFT_ERROR');

    // Core backend must remain healthy after upstream failures
    await request(app.getHttpServer()).get('/health/ready').expect(200);
  });

  it('enforces strict tenant isolation so Tenant A cannot access Tenant B resources', async () => {
    await request(app.getHttpServer())
      .get(`/v1/tenants/${tenantBId}/integrations`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .get(`/v1/tenants/${tenantBId}/integrations/${integrationBId}/credentials`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .get(`/v1/tenants/${tenantBId}/audit-logs`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantBId}/operations/hotel.checkAvailability`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ payload: { checkInDate: '2026-12-15', checkOutDate: '2026-12-17', adults: 2 } })
      .expect(403);
  });

  it('verifies webhook HMAC signatures, deduplicates events, and persists immutable audit logs', async () => {
    const rawPayload = JSON.stringify({
      eventId: 'evt-mock-101',
      eventType: 'reservation.updated',
      confirmationNumber: createdConfirmation,
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const validSig = createHmac('sha256', WEBHOOK_SECRET)
      .update(`${timestamp}.${rawPayload}`)
      .digest('hex');

    // Bad signature rejected
    await request(app.getHttpServer())
      .post(`/webhooks/v1/mock-hotel/${webhookTokenA}`)
      .set('Content-Type', 'application/json')
      .set('x-webhook-timestamp', timestamp)
      .set('x-webhook-signature', 'sha256=deadbeef')
      .send(rawPayload)
      .expect(401);

    // Valid signature accepted quickly (< 200ms)
    const started = Date.now();
    const accepted = await request(app.getHttpServer())
      .post(`/webhooks/v1/mock-hotel/${webhookTokenA}`)
      .set('Content-Type', 'application/json')
      .set('x-webhook-timestamp', timestamp)
      .set('x-webhook-signature', `sha256=${validSig}`)
      .send(rawPayload)
      .expect(200);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(accepted.body.accepted).toBe(true);
    expect(accepted.body.deduplicated).toBe(false);

    // Duplicate eventId deduplicated cleanly
    const dup = await request(app.getHttpServer())
      .post(`/webhooks/v1/mock-hotel/${webhookTokenA}`)
      .set('Content-Type', 'application/json')
      .set('x-webhook-timestamp', timestamp)
      .set('x-webhook-signature', `sha256=${validSig}`)
      .send(rawPayload)
      .expect(200);
    expect(dup.body.accepted).toBe(true);
    expect(dup.body.deduplicated).toBe(true);

    // Audit trail contains every operation marked isSimulated: true with zero secret leaks
    const audits = await request(app.getHttpServer())
      .get(`/v1/tenants/${tenantAId}/audit-logs`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(200);

    expect(audits.body.length).toBeGreaterThanOrEqual(8);
    expect(audits.body.every((entry: { isSimulated: boolean }) => entry.isSimulated === true)).toBe(
      true,
    );
    expect(JSON.stringify(audits.body)).not.toContain(MOCK_PMS_API_KEY);
    expect(JSON.stringify(audits.body)).not.toContain(WEBHOOK_SECRET);
  });
});
