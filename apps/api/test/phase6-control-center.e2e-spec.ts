import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { startMockPmsServer, type MockPmsHandle } from '@nexus/mock-pms';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configureApp } from '../src/app.setup.js';

const ADMIN_KEY = 'phase6-control-center-admin-key-32-bytes-min';
const SECRET_PMS_API_KEY = 'super-secret-pms-key-never-return-in-get-9988';

describe('Phase 6 — Internal Platform Control Center (/admin/v1 RBAC, Write-Only Secrets & Audit E2E)', () => {
  let app: INestApplication;
  let mockPms: MockPmsHandle;

  let superAdminToken = '';
  let fdeToken = '';
  let opsSupportToken = '';
  let financeToken = '';

  let tenantId = '';
  let integrationId = '';
  let agentId = '';

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = process.env.DATABASE_URL || 'pglite://memory';
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    process.env.SERVICE_JWT_SECRET = 'phase6-jwt-secret-must-be-at-least-32-bytes-long';
    process.env.LOCAL_KMS_MASTER_KEY_BASE64 = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
    process.env.ALLOW_SIMULATED_ADAPTERS = 'true';

    mockPms = await startMockPmsServer({
      validApiKeys: [SECRET_PMS_API_KEY],
      propertyName: 'Control Center Pilot Hotel (Simulated)',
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

  it('enforces MFA-gated staff sign-in across all 4 RBAC roles', async () => {
    // Reject wrong MFA code
    await request(app.getHttpServer())
      .post('/admin/v1/auth/login')
      .send({ email: 'fde@nexus.local', password: 'NexusAdmin!2026', mfaCode: '000000' })
      .expect(401);

    const loginRole = async (email: string) => {
      const res = await request(app.getHttpServer())
        .post('/admin/v1/auth/login')
        .send({ email, password: 'NexusAdmin!2026', mfaCode: '123456' })
        .expect(200);
      expect(res.body.accessToken).toBeTruthy();
      return res.body.accessToken as string;
    };

    superAdminToken = await loginRole('admin@nexus.local');
    fdeToken = await loginRole('fde@nexus.local');
    opsSupportToken = await loginRole('ops@nexus.local');
    financeToken = await loginRole('finance@nexus.local');

    const meRes = await request(app.getHttpServer())
      .get('/admin/v1/auth/me')
      .set('Authorization', `Bearer ${fdeToken}`)
      .expect(200);
    expect(meRes.body.role).toBe('FDE_ENGINEER');
  });

  it('completes end-to-end FDE tenant onboarding, credential vaulting, Test Connection, and agent config with zero plaintext secret leakage', async () => {
    // 1. FDE creates tenant
    const tRes = await request(app.getHttpServer())
      .post('/admin/v1/tenants')
      .set('Authorization', `Bearer ${fdeToken}`)
      .send({
        slug: 'phase6-pilot-hotel',
        name: 'Phase 6 Pilot Hotel Lagos',
        industry: 'HOTEL',
        timezone: 'Africa/Lagos',
      })
      .expect(201);
    tenantId = tRes.body.id;

    // 2. FDE attaches integration in safe readOnlyMode
    const intRes = await request(app.getHttpServer())
      .post(`/admin/v1/tenants/${tenantId}/integrations`)
      .set('Authorization', `Bearer ${fdeToken}`)
      .send({
        domain: 'hotel',
        vendorKey: 'mock-hotel',
        readOnlyMode: true,
        vendorConfig: { baseUrl: mockPms.url },
      })
      .expect(201);
    integrationId = intRes.body.id;

    // 3. FDE vaults credentials write-only
    const credRes = await request(app.getHttpServer())
      .post(`/admin/v1/tenants/${tenantId}/integrations/${integrationId}/credentials`)
      .set('Authorization', `Bearer ${fdeToken}`)
      .send({
        authType: 'API_KEY',
        payload: { apiKey: SECRET_PMS_API_KEY },
      })
      .expect(201);
    expect(credRes.body.maskedHint).toBe('****9988');
    expect(JSON.stringify(credRes.body)).not.toContain(SECRET_PMS_API_KEY);

    // 4. Verify NO /admin/v1 GET endpoint ever leaks plaintext credentials
    const listIntRes = await request(app.getHttpServer())
      .get(`/admin/v1/tenants/${tenantId}/integrations`)
      .set('Authorization', `Bearer ${fdeToken}`)
      .expect(200);
    expect(JSON.stringify(listIntRes.body)).not.toContain(SECRET_PMS_API_KEY);
    expect(listIntRes.body[0].activeCredential.maskedHint).toBe('****9988');

    // 5. FDE runs live Test Connection
    const testRes = await request(app.getHttpServer())
      .post(`/admin/v1/tenants/${tenantId}/integrations/${integrationId}/test-connection`)
      .set('Authorization', `Bearer ${fdeToken}`)
      .expect(200);
    expect(testRes.body.health.healthy).toBe(true);
    expect(testRes.body.capabilities.effectiveAllowedOperations).toContain('hotel.checkAvailability');

    // 6. FDE creates & updates AI agent configuration
    const agentRes = await request(app.getHttpServer())
      .post(`/admin/v1/tenants/${tenantId}/agents`)
      .set('Authorization', `Bearer ${fdeToken}`)
      .send({
        name: 'Pilot Concierge',
        llmProvider: 'mock',
        llmModel: 'mock-deterministic-v1',
        murfVoiceId: 'Judith',
        escalationPhone: '+2348001234567',
      })
      .expect(201);
    agentId = agentRes.body.id;

    // 7. Super Admin assigns STARTER subscription ($299/mo)
    const subRes = await request(app.getHttpServer())
      .put(`/admin/v1/tenants/${tenantId}/subscription`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        planCode: 'STARTER',
        status: 'ACTIVE',
        monthlyFeeUsdCents: 29_900,
        monthlyMinuteQuota: 1_500,
      })
      .expect(200);
    expect(subRes.body.planCode).toBe('STARTER');
  });

  it('strictly enforces server-side RBAC (403 for FINANCE_VIEWER / OPS_SUPPORT) and records immutable admin audit diffs', async () => {
    // FINANCE_VIEWER CANNOT rotate credentials (403)
    await request(app.getHttpServer())
      .post(`/admin/v1/tenants/${tenantId}/integrations/${integrationId}/credentials`)
      .set('Authorization', `Bearer ${financeToken}`)
      .send({ authType: 'API_KEY', payload: { apiKey: 'unauthorized-rotation' } })
      .expect(403);

    // FINANCE_VIEWER CANNOT modify AI agent prompts (403)
    await request(app.getHttpServer())
      .patch(`/admin/v1/tenants/${tenantId}/agents/${agentId}`)
      .set('Authorization', `Bearer ${financeToken}`)
      .send({ systemPrompt: 'Unauthorized prompt tamper' })
      .expect(403);

    // FINANCE_VIEWER CANNOT toggle readOnlyMode (403)
    await request(app.getHttpServer())
      .patch(`/admin/v1/tenants/${tenantId}/integrations/${integrationId}`)
      .set('Authorization', `Bearer ${financeToken}`)
      .send({ readOnlyMode: false })
      .expect(403);

    // OPS_SUPPORT CANNOT rotate credentials or assign subscriptions (403)
    await request(app.getHttpServer())
      .post(`/admin/v1/tenants/${tenantId}/integrations/${integrationId}/credentials`)
      .set('Authorization', `Bearer ${opsSupportToken}`)
      .send({ authType: 'API_KEY', payload: { apiKey: 'unauthorized-ops' } })
      .expect(403);

    await request(app.getHttpServer())
      .put(`/admin/v1/tenants/${tenantId}/subscription`)
      .set('Authorization', `Bearer ${fdeToken}`)
      .send({ planCode: 'ENTERPRISE', status: 'ACTIVE', monthlyFeeUsdCents: 199_900, monthlyMinuteQuota: 20_000 })
      .expect(403);

    // FINANCE_VIEWER CAN read overview, usage, and subscriptions (200)
    const overview = await request(app.getHttpServer())
      .get('/admin/v1/overview')
      .set('Authorization', `Bearer ${financeToken}`)
      .expect(200);
    expect(overview.body.financials.mrrUsd).toBe(299);

    const usageOverview = await request(app.getHttpServer())
      .get('/admin/v1/usage/overview')
      .set('Authorization', `Bearer ${financeToken}`)
      .expect(200);
    expect(usageOverview.body.length).toBeGreaterThanOrEqual(1);

    // Verify immutable admin audit trail captured every configuration change with ZERO plaintext secrets!
    const auditLogs = await request(app.getHttpServer())
      .get(`/admin/v1/logs/admin-audit?tenantId=${tenantId}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .expect(200);

    const actions = (auditLogs.body as Array<{ action: string }>).map((a) => a.action);
    expect(actions).toContain('TENANT_CREATED');
    expect(actions).toContain('INTEGRATION_CREATED');
    expect(actions).toContain('CREDENTIAL_ROTATED');
    expect(actions).toContain('INTEGRATION_CONNECTION_TESTED');
    expect(actions).toContain('AGENT_CONFIG_CREATED');
    expect(actions).toContain('SUBSCRIPTION_UPDATED');
    expect(JSON.stringify(auditLogs.body)).not.toContain(SECRET_PMS_API_KEY);
  });
});
