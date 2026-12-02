import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configureApp } from '../src/app.setup.js';

// Load root monorepo .env automatically (existing shell env vars take precedence)
const rootEnvPath = resolve(import.meta.dirname, '..', '..', '..', '.env');
if (existsSync(rootEnvPath)) {
  process.loadEnvFile(rootEnvPath);
}

const rawGeminiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
const isPlaceholderKey =
  rawGeminiKey === '' ||
  rawGeminiKey.toLowerCase().includes('your-gemini') ||
  rawGeminiKey.toLowerCase().includes('replace-with');

const ADMIN_KEY = 'sandbox-gemini-admin-key-at-least-32-bytes';
const PUBLIC_MEWS_DEMO_CLIENT_TOKEN =
  'E0D439EE522F44368DC78E1BFB03710C-D24FB11DBE31D4621C4817E028D9E1D';
const PUBLIC_MEWS_DEMO_ACCESS_TOKEN =
  'C66EF7B239D24632943D115EDE9CB810-EA00F8FD8294692C940F6B5A8F9453D';

describe.skipIf(isPlaceholderKey)(
  'LIVE Google Gemini + LIVE Mews Demo PMS Orchestration Sandbox',
  () => {
    let app: INestApplication;

    beforeAll(async () => {
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_URL = 'pglite://memory';
      process.env.ADMIN_API_KEY = ADMIN_KEY;
      process.env.SERVICE_JWT_SECRET = 'sandbox-gemini-jwt-secret-at-least-32-bytes-long';
      process.env.LOCAL_KMS_MASTER_KEY_BASE64 = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';

      const { AppModule } = await import('../src/app.module.js');
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();

      app = moduleRef.createNestApplication({ rawBody: true });
      configureApp(app);
      await app.init();
    }, 30_000);

    afterAll(async () => {
      await app?.close();
    });

    it('uses live Google Gemini to call live Mews Demo availability tool and reply with grounded data', async () => {
      const model = process.env.GEMINI_MODEL?.trim() || 'gemini-3.1-flash-lite';

      const tenantRes = await request(app.getHttpServer())
        .post('/v1/tenants')
        .set('x-api-key', ADMIN_KEY)
        .send({ slug: 'gemini-mews-live', name: 'Gemini Mews Demo Hotel', timezone: 'Europe/Budapest' })
        .expect(201);
      const tenantId = tenantRes.body.id;

      const intRes = await request(app.getHttpServer())
        .post(`/v1/tenants/${tenantId}/integrations`)
        .set('x-api-key', ADMIN_KEY)
        .send({
          domain: 'hotel',
          vendorKey: 'mews',
          readOnlyMode: true,
          vendorConfig: { baseUrl: 'https://api.mews-demo.com' },
        })
        .expect(201);

      await request(app.getHttpServer())
        .post(`/v1/tenants/${tenantId}/integrations/${intRes.body.id}/credentials`)
        .set('x-api-key', ADMIN_KEY)
        .send({
          authType: 'CLIENT_ACCESS_TOKENS',
          payload: {
            clientToken: process.env.MEWS_DEMO_CLIENT_TOKEN?.trim() || PUBLIC_MEWS_DEMO_CLIENT_TOKEN,
            accessToken: process.env.MEWS_DEMO_ACCESS_TOKEN?.trim() || PUBLIC_MEWS_DEMO_ACCESS_TOKEN,
          },
        })
        .expect(201);

      await request(app.getHttpServer())
        .post(`/v1/tenants/${tenantId}/agents`)
        .set('x-api-key', ADMIN_KEY)
        .send({
          name: 'Gemini Hotel Concierge',
          llmProvider: 'gemini',
          llmModel: model,
          temperature: 0.1,
          escalationPhone: '+2348001234567',
        })
        .expect(201);

      const session = await request(app.getHttpServer())
        .post(`/v1/tenants/${tenantId}/sessions`)
        .set('x-api-key', ADMIN_KEY)
        .send({ channel: 'TEXT_SIM' })
        .expect(201);

      const checkIn = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
      const checkOut = new Date(Date.now() + 16 * 86_400_000).toISOString().slice(0, 10);

      const turn = await request(app.getHttpServer())
        .post(`/v1/tenants/${tenantId}/sessions/${session.body.sessionId}/turns`)
        .set('x-api-key', ADMIN_KEY)
        .send({
          message: `Please check what rooms you have available from ${checkIn} to ${checkOut} for 2 adults.`,
        });

      if (turn.status !== 200) {
        console.error('LIVE GEMINI TURN FAILED:', turn.status, JSON.stringify(turn.body));
      }
      expect(turn.status).toBe(200);

      console.log(`\n[LIVE GEMINI (${model}) -> LIVE MEWS DEMO]`);
      console.log('Tool Invocations:', JSON.stringify(turn.body.toolInvocations));
      console.log('Usage:', JSON.stringify(turn.body.usage));
      console.log('Assistant Reply:', turn.body.reply, '\n');

      expect(turn.body.toolInvocations.length).toBeGreaterThanOrEqual(1);
      expect(turn.body.toolInvocations[0].toolName).toBe('hotel_check_availability');
      expect(turn.body.toolInvocations[0].status).toBe('SUCCESS');
      expect(turn.body.reply.length).toBeGreaterThan(20);
    }, 45_000);
  },
);
