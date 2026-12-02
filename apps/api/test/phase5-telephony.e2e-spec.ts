import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { startMockPmsServer, type MockPmsHandle } from '@nexus/mock-pms';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configureApp } from '../src/app.setup.js';

const ADMIN_KEY = 'phase5-telephony-admin-key-at-least-32-bytes';

describe('Phase 5 — Telephony / SIP Dispatch, Call Lifecycle, Human Handoff & Usage Metering (E2E)', () => {
  let app: INestApplication;
  let mockPms: MockPmsHandle;
  let tenantAId = '';
  let tenantBId = '';
  let tenantAToken = '';
  let tenantBToken = '';
  let agentAId = '';

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = process.env.DATABASE_URL || 'pglite://memory';
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    process.env.SERVICE_JWT_SECRET = 'phase5-jwt-secret-must-be-at-least-32-bytes-long';
    process.env.LOCAL_KMS_MASTER_KEY_BASE64 = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
    process.env.ALLOW_SIMULATED_ADAPTERS = 'true';

    mockPms = await startMockPmsServer({
      validApiKeys: ['phase5-pms-key'],
      propertyName: 'Lagoon Grand Hotel (Simulated)',
    });

    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    configureApp(app);
    await app.init();

    // Register Tenant A (Lagos hotel with 14-day transcript retention) & Tenant B
    const tA = await request(app.getHttpServer())
      .post('/v1/tenants')
      .set('x-api-key', ADMIN_KEY)
      .send({
        slug: 'phase5-lagoon-hotel',
        name: 'Lagoon Grand Hotel Lagos',
        timezone: 'Africa/Lagos',
        retentionPolicy: { transcriptTtlDays: 14, auditRetentionDays: 365 },
      })
      .expect(201);
    tenantAId = tA.body.id;

    const tB = await request(app.getHttpServer())
      .post('/v1/tenants')
      .set('x-api-key', ADMIN_KEY)
      .send({ slug: 'phase5-other-hotel', name: 'Other Hotel Abuja', timezone: 'Africa/Lagos' })
      .expect(201);
    tenantBId = tB.body.id;

    // Configure mock PMS integration + credentials for Tenant A
    const intRes = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/integrations`)
      .set('x-api-key', ADMIN_KEY)
      .send({
        domain: 'hotel',
        vendorKey: 'mock-hotel',
        readOnlyMode: true,
        vendorConfig: { baseUrl: mockPms.url },
      })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/integrations/${intRes.body.id}/credentials`)
      .set('x-api-key', ADMIN_KEY)
      .send({ authType: 'API_KEY', payload: { apiKey: 'phase5-pms-key' } })
      .expect(201);

    // Configure Tenant A AI Voice Agent (mock LLM for deterministic E2E)
    const agentRes = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/agents`)
      .set('x-api-key', ADMIN_KEY)
      .send({
        name: 'Lagoon SIP Receptionist',
        llmProvider: 'mock',
        llmModel: 'mock-deterministic-v1',
        murfVoiceId: 'Judith',
        murfSttModel: 'finch_global_1.0',
        escalationPhone: '+2348009998888',
        consentDisclosure: 'This call is assisted by Lagoon Grand AI and may be recorded.',
        greetingText: 'Welcome to Lagoon Grand Hotel!',
      })
      .expect(201);
    agentAId = agentRes.body.id;

    // Issue tenant-scoped service JWTs
    const tokA = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/tokens`)
      .set('x-api-key', ADMIN_KEY)
      .send({ role: 'TENANT_SERVICE', subject: 'voice-worker-a', ttlSeconds: 3600 })
      .expect(200);
    tenantAToken = tokA.body.accessToken;

    const tokB = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantBId}/tokens`)
      .set('x-api-key', ADMIN_KEY)
      .send({ role: 'TENANT_SERVICE', subject: 'voice-worker-b', ttlSeconds: 3600 })
      .expect(200);
    tenantBToken = tokB.body.accessToken;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await mockPms?.close();
  });

  it('registers SIP DID routes, rejects duplicates, and resolves inbound DID to tenant + agent', async () => {
    const route = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/sip-routes`)
      .set('x-api-key', ADMIN_KEY)
      .send({
        didNumber: '+2342018881234',
        agentConfigId: agentAId,
        sipTrunkId: 'ST_lagos_inbound_1',
        transferMode: 'SIP_REFER',
        escalationPhone: '+2348009998888',
        recordingConsentRequired: true,
      })
      .expect(201);

    expect(route.body.didNumber).toBe('+2342018881234');
    expect(route.body.transferMode).toBe('SIP_REFER');

    // Duplicate DID across tenants must be rejected with 409 Conflict
    await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantBId}/sip-routes`)
      .set('x-api-key', ADMIN_KEY)
      .send({ didNumber: '+2342018881234' })
      .expect(409);

    // Inbound LiveKit SIP dispatch resolution
    const resolved = await request(app.getHttpServer())
      .post('/v1/telephony/dispatch/resolve')
      .set('x-api-key', ADMIN_KEY)
      .send({ toNumber: '+2342018881234', fromNumber: '+2348012345678' })
      .expect(200);

    expect(resolved.body.tenantId).toBe(tenantAId);
    expect(resolved.body.agentConfigId).toBe(agentAId);
    expect(resolved.body.callerMasked).toBe('+23480****5678');
    expect(resolved.body.murfVoiceId).toBe('Judith');
    expect(resolved.body.recordingConsentRequired).toBe(true);
    expect(resolved.body.consentDisclosure).toContain('Lagoon Grand AI');
  });

  it('runs full SIP call lifecycle (RINGING -> ACTIVE -> PMS read -> COMPLETED), encrypts transcript, and meters usage idempotently', async () => {
    // 1. Bootstrap SIP_PHONE orchestration session
    const sessionRes = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/sessions`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ channel: 'SIP_PHONE' })
      .expect(201);
    const sessionId = sessionRes.body.sessionId;

    // 2. Start call in RINGING state with raw caller number (must be masked!)
    const started = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/calls`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        sessionId,
        channel: 'SIP_PHONE',
        livekitRoomName: 'sip-call-lagos-001',
        sipCallId: 'SCL_1001',
        sipParticipantIdentity: 'sip_+2348012345678',
        didNumber: '+2342018881234',
        callerNumber: '+2348012345678',
      })
      .expect(201);

    const callId = started.body.id;
    expect(started.body.status).toBe('RINGING');
    expect(started.body.callerMasked).toBe('+23480****5678');

    // Illegal RINGING -> COMPLETED transition must be rejected (400)
    await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/calls/${callId}/complete`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ finalStatus: 'COMPLETED' })
      .expect(400);

    // 3. Answer call & record mandatory consent announcement
    const answered = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/calls/${callId}/answer`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ consentAnnounced: true, consentAcknowledged: true })
      .expect(200);

    expect(answered.body.status).toBe('ACTIVE');
    expect(answered.body.consentAnnounced).toBe(true);
    expect(answered.body.answeredAt).not.toBeNull();

    // 4. Execute a grounded availability turn against PMS
    const turn = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/sessions/${sessionId}/turns`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ message: 'Check room availability from 2026-12-20 to 2026-12-22 for 2 adults' })
      .expect(200);
    expect(turn.body.toolInvocations.length).toBeGreaterThanOrEqual(1);

    // 5. Complete call with redacted encrypted transcript & metered usage
    const completed = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/calls/${callId}/complete`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        finalStatus: 'COMPLETED',
        outcomeTag: 'RESOLVED',
        summary: 'Guest inquired about room availability for Dec 20-22.',
        durationSeconds: 95,
        transcript: [
          { role: 'assistant', text: 'Welcome to Lagoon Grand Hotel!' },
          { role: 'user', text: 'Check room availability from 2026-12-20 to 2026-12-22' },
        ],
        latencySummary: { sttFinalP50Ms: 280, ttsTtfbP50Ms: 310, totalTurns: 1 },
        usage: {
          telephonySeconds: 95,
          murfSttSeconds: 18.5,
          murfTtsChars: 240,
        },
      })
      .expect(200);

    expect(completed.body.alreadyFinalized).toBe(false);
    expect(completed.body.call.status).toBe('COMPLETED');
    expect(completed.body.call.hasEncryptedTranscript).toBe(true);
    expect(completed.body.call.transcriptExpiresAt).not.toBeNull();
    expect(completed.body.usage.items).toHaveLength(6);
    expect(completed.body.usage.totalCostUsdMicros).toBeGreaterThan(0);

    // 6. Idempotent duplicate completeCall must NOT double-bill or throw!
    const replay = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/calls/${callId}/complete`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ finalStatus: 'COMPLETED', durationSeconds: 95 })
      .expect(200);

    expect(replay.body.alreadyFinalized).toBe(true);
    expect(replay.body.usage.totalCostUsdMicros).toBe(completed.body.usage.totalCostUsdMicros);

    // 7. Decrypt transcript (authorized admin/operator role) & enforce cross-tenant isolation
    const transcriptRes = await request(app.getHttpServer())
      .get(`/v1/tenants/${tenantAId}/calls/${callId}/transcript`)
      .set('x-api-key', ADMIN_KEY)
      .expect(200);
    expect(transcriptRes.body.transcript).toHaveLength(2);
    expect(transcriptRes.body.transcript[0].text).toContain('Lagoon Grand Hotel');

    // Tenant B token cannot read Tenant A's calls or usage (403)
    await request(app.getHttpServer())
      .get(`/v1/tenants/${tenantAId}/calls/${callId}`)
      .set('Authorization', `Bearer ${tenantBToken}`)
      .expect(403);
  });

  it('executes SIP REFER human transfer and creates CallbackTicket automatically on carrier transfer failure', async () => {
    // Call 1: Successful SIP_REFER transfer
    const c1 = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/calls`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        channel: 'SIP_PHONE',
        livekitRoomName: 'sip-call-xfer-ok',
        didNumber: '+2342018881234',
        callerNumber: '+2348099911122',
      })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/calls/${c1.body.id}/answer`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ consentAnnounced: true, consentAcknowledged: true })
      .expect(200);

    const xferOk = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/calls/${c1.body.id}/transfer`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ reason: 'USER_REQUESTED_HUMAN' })
      .expect(200);

    expect(xferOk.body.transferred).toBe(true);
    expect(xferOk.body.transferMode).toBe('SIP_REFER');
    expect(xferOk.body.call.status).toBe('TRANSFERRING');
    expect(xferOk.body.call.transferTargetMasked).toBe('+23480****8888');

    const c1Done = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/calls/${c1.body.id}/complete`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ finalStatus: 'COMPLETED', durationSeconds: 42 })
      .expect(200);
    expect(c1Done.body.call.transferStatus).toBe('COMPLETED');

    // Call 2: Carrier rejects transfer -> automatic CallbackTicket fallback
    const c2 = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/calls`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        channel: 'SIP_PHONE',
        livekitRoomName: 'sip-call-xfer-fail',
        didNumber: '+2342018881234',
        callerNumber: '+2348077766655',
      })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/calls/${c2.body.id}/answer`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ consentAnnounced: true, consentAcknowledged: true })
      .expect(200);

    const xferFail = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/calls/${c2.body.id}/transfer`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        reason: 'UPSTREAM_PMS_OUTAGE',
        transferMode: 'WARM_BRIDGE',
        simulateTransferFailure: true,
      })
      .expect(200);

    expect(xferFail.body.transferred).toBe(false);
    expect(xferFail.body.call.transferStatus).toBe('FAILED_CALLBACK');
    expect(xferFail.body.call.outcomeTag).toBe('CALLBACK_SCHEDULED');
    expect(xferFail.body.callbackTicket).not.toBeNull();
    expect(xferFail.body.callbackTicket.status).toBe('OPEN');

    // Mid-call abrupt hangup cleanup -> ABANDONED
    const c2Done = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantAId}/calls/${c2.body.id}/complete`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ finalStatus: 'ABANDONED', durationSeconds: 25 })
      .expect(200);
    expect(c2Done.body.call.status).toBe('ABANDONED');

    // Verify callback tickets list & tenant usage summary aggregation
    const callbacks = await request(app.getHttpServer())
      .get(`/v1/tenants/${tenantAId}/callbacks`)
      .set('x-api-key', ADMIN_KEY)
      .expect(200);
    expect(callbacks.body.length).toBeGreaterThanOrEqual(1);

    const summary = await request(app.getHttpServer())
      .get(`/v1/tenants/${tenantAId}/usage/summary`)
      .set('x-api-key', ADMIN_KEY)
      .expect(200);

    expect(summary.body.totalCalls).toBe(3);
    expect(summary.body.totalDurationSeconds).toBe(95 + 42 + 25);
    expect(summary.body.byMetric.TELEPHONY_SECONDS.quantity).toBe(162);
    expect(summary.body.totalCostUsdMicros).toBeGreaterThan(0);
  });
});
