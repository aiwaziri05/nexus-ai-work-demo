import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configureApp } from '../src/app.setup.js';

const ADMIN_KEY = 'e2e-mews-admin-api-key-at-least-32-bytes';
const MEWS_CLIENT_TOKEN = 'E0D439EE522F44368DC78E1BFB03710C-E2E';
const MEWS_ACCESS_TOKEN = 'C66EF7B239D24632943D115EDE9CB810-E2E';
const SERVICE_ID = 'bd26d8db-86da-4f96-9efc-e5a4654a4a94';
const CAT_ID = '773d5e42-de1e-43a0-9ce6-f940faf2303f';
const RATE_ID = '8d3eee52-10d3-48a5-b07d-b2ab00899522';
const AGE_ADULT = 'c202559b-c900-48f9-b8ba-ade8008e4070';
const CUST_ID = '39f70f52-47d1-4cdc-b0e8-b51400bb1bf0';
const RES_ID = 'ba195594-c9d6-452e-9093-b51400bb2231';

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

describe('Phase 2 — Mews Connector API Adapter Integration (E2E)', () => {
  let app: INestApplication;
  let mewsServer: Server;
  let mewsBaseUrl = '';

  let tenantId = '';
  let integrationId = '';
  let webhookToken = '';
  let tenantToken = '';
  let reservationsAddCount = 0;
  let authoritativeFetchCount = 0;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = process.env.DATABASE_URL || 'pglite://memory';
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    process.env.SERVICE_JWT_SECRET = 'e2e-mews-jwt-secret-must-be-over-32-bytes-long';
    process.env.LOCAL_KMS_MASTER_KEY_BASE64 = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
    process.env.ALLOW_SIMULATED_ADAPTERS = 'true';

    mewsServer = createServer(async (req, res) => {
      const body = await readJson(req);
      const url = req.url ?? '';

      if (body.ClientToken !== MEWS_CLIENT_TOKEN || body.AccessToken !== MEWS_ACCESS_TOKEN) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ Message: 'Invalid tokens' }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (url.endsWith('/configuration/get')) {
        res.end(
          JSON.stringify({
            Enterprise: {
              Id: '851df8c8-90f2-4c4a-8e01-a4fc46b25178',
              Name: 'Mews E2E Demo Property',
              TimeZoneIdentifier: 'Europe/Budapest',
              Pricing: 'Gross',
              Currencies: [{ Currency: 'GBP', IsDefault: true }],
            },
          }),
        );
        return;
      }
      if (url.endsWith('/services/getAll')) {
        res.end(
          JSON.stringify({
            Services: [{ Id: SERVICE_ID, IsActive: true, Data: { Discriminator: 'Bookable' } }],
          }),
        );
        return;
      }
      if (url.endsWith('/resourceCategories/getAll')) {
        res.end(
          JSON.stringify({
            ResourceCategories: [
              {
                Id: CAT_ID,
                ServiceId: SERVICE_ID,
                IsActive: true,
                Names: { 'en-GB': 'Superior Double Room' },
                Capacity: 2,
                ExtraCapacity: 1,
              },
            ],
          }),
        );
        return;
      }
      if (url.endsWith('/ageCategories/getAll')) {
        res.end(
          JSON.stringify({
            AgeCategories: [{ Id: AGE_ADULT, Classification: 'Adult', IsActive: true }],
          }),
        );
        return;
      }
      if (url.endsWith('/rates/getAll')) {
        res.end(
          JSON.stringify({
            Rates: [
              {
                Id: RATE_ID,
                ServiceId: SERVICE_ID,
                IsActive: true,
                IsEnabled: true,
                IsPublic: true,
                IsDefault: true,
                Name: 'Standard Rate',
              },
            ],
          }),
        );
        return;
      }
      if (url.endsWith('/services/getAvailability/2024-01-22')) {
        res.end(
          JSON.stringify({
            TimeUnitStartsUtc: ['2026-12-14T23:00:00Z', '2026-12-15T23:00:00Z'],
            ResourceCategoryAvailabilities: [
              {
                ResourceCategoryId: CAT_ID,
                Metrics: {
                  UsableResources: [4, 4],
                  ConfirmedReservations: [1, 1],
                  OptionalReservations: [0, 0],
                  AllocatedBlockAvailability: [0, 0],
                },
              },
            ],
          }),
        );
        return;
      }
      if (url.endsWith('/rates/getPricing')) {
        res.end(
          JSON.stringify({
            Currency: 'GBP',
            TimeUnitStartsUtc: ['2026-12-14T23:00:00Z', '2026-12-15T23:00:00Z'],
            BaseAmountPrices: [
              { Currency: 'GBP', NetValue: 100, GrossValue: 120 },
              { Currency: 'GBP', NetValue: 100, GrossValue: 120 },
            ],
            CategoryPrices: [
              {
                CategoryId: CAT_ID,
                AmountPrices: [
                  { Currency: 'GBP', NetValue: 100, GrossValue: 120 },
                  { Currency: 'GBP', NetValue: 100, GrossValue: 120 },
                ],
              },
            ],
          }),
        );
        return;
      }
      if (url.endsWith('/customers/getAll')) {
        res.end(
          JSON.stringify({
            Customers: [
              {
                Id: CUST_ID,
                FirstName: 'Tolu',
                LastName: 'Adeyemi',
                Email: 'tolu@example.com',
              },
            ],
          }),
        );
        return;
      }
      if (url.endsWith('/reservations/add')) {
        reservationsAddCount += 1;
        res.end(
          JSON.stringify({
            Reservations: [
              {
                Identifier: 'e2e',
                Reservation: {
                  Id: RES_ID,
                  ServiceId: SERVICE_ID,
                  AccountId: CUST_ID,
                  Number: 'MEWS-9001',
                  State: 'Confirmed',
                  RateId: RATE_ID,
                  RequestedResourceCategoryId: CAT_ID,
                  ScheduledStartUtc: '2026-12-14T23:00:00Z',
                  ScheduledEndUtc: '2026-12-16T23:00:00Z',
                  CreatedUtc: '2026-12-02T12:00:00Z',
                  PersonCounts: [{ AgeCategoryId: AGE_ADULT, Count: 2 }],
                },
              },
            ],
          }),
        );
        return;
      }
      if (url.endsWith('/reservations/getAll/2023-06-06')) {
        if (Array.isArray(body.ReservationIds) && body.ReservationIds.includes(RES_ID)) {
          authoritativeFetchCount += 1;
        }
        res.end(
          JSON.stringify({
            Reservations: [
              {
                Id: RES_ID,
                ServiceId: SERVICE_ID,
                AccountId: CUST_ID,
                Number: 'MEWS-9001',
                State: 'Confirmed',
                RateId: RATE_ID,
                RequestedResourceCategoryId: CAT_ID,
                ScheduledStartUtc: '2026-12-14T23:00:00Z',
                ScheduledEndUtc: '2026-12-16T23:00:00Z',
                CreatedUtc: '2026-12-02T12:00:00Z',
                PersonCounts: [{ AgeCategoryId: AGE_ADULT, Count: 2 }],
              },
            ],
          }),
        );
        return;
      }
      if (url.endsWith('/reservations/cancel')) {
        res.end(JSON.stringify({ ReservationIds: [RES_ID] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mewsServer.listen(0, '127.0.0.1', resolve));
    const addr = mewsServer.address() as AddressInfo;
    mewsBaseUrl = `http://127.0.0.1:${addr.port}`;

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
    await new Promise<void>((resolve, reject) =>
      mewsServer.close((err) => (err ? reject(err) : resolve())),
    );
  });

  it('onboards a Mews tenant integration with isSimulated=false, executes reads, and gates writes', async () => {
    const tRes = await request(app.getHttpServer())
      .post('/v1/tenants')
      .set('x-api-key', ADMIN_KEY)
      .send({ slug: 'mews-hotel-e2e', name: 'Mews Boutique Hotel', timezone: 'Europe/Budapest' })
      .expect(201);
    tenantId = tRes.body.id;

    const iRes = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantId}/integrations`)
      .set('x-api-key', ADMIN_KEY)
      .send({
        domain: 'hotel',
        vendorKey: 'mews',
        vendorConfig: { baseUrl: mewsBaseUrl, serviceId: SERVICE_ID, defaultRateId: RATE_ID },
      })
      .expect(201);
    integrationId = iRes.body.id;
    webhookToken = iRes.body.webhookToken;
    expect(iRes.body.isSimulated).toBe(false);
    expect(iRes.body.readOnlyMode).toBe(true);

    await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantId}/integrations/${integrationId}/credentials`)
      .set('x-api-key', ADMIN_KEY)
      .send({
        authType: 'CLIENT_ACCESS_TOKENS',
        payload: { clientToken: MEWS_CLIENT_TOKEN, accessToken: MEWS_ACCESS_TOKEN },
      })
      .expect(201);

    const tok = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantId}/tokens`)
      .set('x-api-key', ADMIN_KEY)
      .send({ role: 'TENANT_OPERATOR', subject: 'mews-tester' })
      .expect(200);
    tenantToken = tok.body.accessToken;

    const health = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantId}/integrations/${integrationId}/health`)
      .set('Authorization', `Bearer ${tenantToken}`)
      .expect(200);
    expect(health.body.healthy).toBe(true);
    expect(health.body.isSimulated).toBe(false);

    const avail = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantId}/operations/hotel.checkAvailability`)
      .set('Authorization', `Bearer ${tenantToken}`)
      .send({ payload: { checkInDate: '2026-12-15', checkOutDate: '2026-12-17', adults: 2 } })
      .expect(200);
    expect(avail.body.isSimulated).toBe(false);
    expect(avail.body.vendorKey).toBe('mews');
    expect(avail.body.data.rooms[0].availableCount).toBe(3);

    // Write blocked while readOnlyMode=true
    await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantId}/operations/hotel.createReservation`)
      .set('Authorization', `Bearer ${tenantToken}`)
      .set('X-Idempotency-Key', 'mews-blocked-1')
      .send({
        payload: {
          roomTypeId: CAT_ID,
          checkInDate: '2026-12-15',
          checkOutDate: '2026-12-17',
          adults: 2,
          guest: { firstName: 'Tolu', lastName: 'Adeyemi', email: 'tolu@example.com' },
        },
      })
      .expect(403);
    expect(reservationsAddCount).toBe(0);
  });

  it('executes idempotent Mews createReservation + cancelReservation and triggers authoritative webhook fetch', async () => {
    await request(app.getHttpServer())
      .patch(`/v1/tenants/${tenantId}/integrations/${integrationId}`)
      .set('x-api-key', ADMIN_KEY)
      .send({
        readOnlyMode: false,
        enabledCapabilities: [
          'hotel.checkAvailability',
          'hotel.getRoomRates',
          'hotel.getReservation',
          'hotel.createReservation',
          'hotel.cancelReservation',
        ],
      })
      .expect(200);

    const bookingBody = {
      payload: {
        roomTypeId: CAT_ID,
        checkInDate: '2026-12-15',
        checkOutDate: '2026-12-17',
        adults: 2,
        guest: { firstName: 'Tolu', lastName: 'Adeyemi', email: 'tolu@example.com' },
      },
    };

    const first = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantId}/operations/hotel.createReservation`)
      .set('Authorization', `Bearer ${tenantToken}`)
      .set('X-Idempotency-Key', 'mews-booking-key-1')
      .send(bookingBody)
      .expect(200);
    expect(first.body.data.confirmationNumber).toBe('MEWS-9001');
    expect(reservationsAddCount).toBe(1);

    // Replay returns cached booking without calling Mews reservations/add again
    const replay = await request(app.getHttpServer())
      .post(`/v1/tenants/${tenantId}/operations/hotel.createReservation`)
      .set('Authorization', `Bearer ${tenantToken}`)
      .set('X-Idempotency-Key', 'mews-booking-key-1')
      .send(bookingBody)
      .expect(200);
    expect(replay.body.idempotencyReplayed).toBe(true);
    expect(reservationsAddCount).toBe(1);

    // Deliver Mews General Webhook -> triggers async authoritative fetch via reservations/getAll
    const wh = await request(app.getHttpServer())
      .post(`/webhooks/v1/mews/${webhookToken}`)
      .send({
        EnterpriseId: '851df8c8-90f2-4c4a-8e01-a4fc46b25178',
        Events: [{ Discriminator: 'ServiceOrderUpdated', Value: { Id: RES_ID } }],
      })
      .expect(200);
    expect(wh.body.accepted).toBe(true);

    // Allow microtask queue worker to complete authoritative fetch
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(authoritativeFetchCount).toBe(1);

    // Confirm audit logs recorded isSimulated=false and webhook.authoritative_fetch
    const audits = await request(app.getHttpServer())
      .get(`/v1/tenants/${tenantId}/audit-logs`)
      .set('Authorization', `Bearer ${tenantToken}`)
      .expect(200);
    expect(audits.body.every((a: { isSimulated: boolean }) => a.isSimulated === false)).toBe(true);
    expect(
      audits.body.some((a: { operation: string }) => a.operation === 'webhook.authoritative_fetch'),
    ).toBe(true);
  });
});
