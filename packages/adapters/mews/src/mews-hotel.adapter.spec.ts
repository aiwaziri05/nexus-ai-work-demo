import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HOTEL_OPERATIONS } from '@nexus/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  MewsHotelAdapter,
  localDateToUtcMidnightIso,
  utcIsoToLocalDate,
} from './index.js';

const VALID_CLIENT_TOKEN = 'E0D439EE522F44368DC78E1BFB03710C-CONTRACT';
const VALID_ACCESS_TOKEN = 'C66EF7B239D24632943D115EDE9CB810-CONTRACT';
const SERVICE_ID = 'bd26d8db-86da-4f96-9efc-e5a4654a4a94';
const CAT_SUPERIOR = '773d5e42-de1e-43a0-9ce6-f940faf2303f';
const RATE_BAR = '8d3eee52-10d3-48a5-b07d-b2ab00899522';
const AGE_ADULT = 'c202559b-c900-48f9-b8ba-ade8008e4070';
const AGE_CHILD = '015611cd-3d09-4f46-904d-ade8008e4070';
const CUST_ID = '39f70f52-47d1-4cdc-b0e8-b51400bb1bf0';
const RES_ID = 'ba195594-c9d6-452e-9093-b51400bb2231';

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

describe('@nexus/adapter-mews contract tests', () => {
  let server: Server;
  let baseUrl = '';
  let pricingMode: 'Gross' | 'Net' = 'Gross';
  let injectFault: 'none' | '429-once' | '503-once' | 'schema-drift' = 'none';
  let faultCounter = 0;
  let customersAddCalls = 0;
  let reservationsAddCalls = 0;
  let reservationsCancelCalls = 0;
  let existingCustomerFound = true;

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const body = await readJson(req);
      const path = req.url ?? '';

      if (
        body.ClientToken !== VALID_CLIENT_TOKEN ||
        body.AccessToken !== VALID_ACCESS_TOKEN
      ) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ Message: 'Invalid ClientToken or AccessToken.' }));
        return;
      }

      if (injectFault === '429-once' && path.includes('services/getAvailability')) {
        faultCounter += 1;
        if (faultCounter === 1) {
          res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '0' });
          res.end(JSON.stringify({ Message: 'Too many requests.' }));
          return;
        }
      }

      if (injectFault === '503-once' && path.includes('services/getAvailability')) {
        faultCounter += 1;
        if (faultCounter === 1) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Message: 'Service temporarily unavailable.' }));
          return;
        }
      }

      if (injectFault === 'schema-drift' && path.includes('configuration/get')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ UnexpectedShape: true }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });

      if (path.endsWith('/configuration/get')) {
        res.end(
          JSON.stringify({
            Enterprise: {
              Id: '851df8c8-90f2-4c4a-8e01-a4fc46b25178',
              Name: 'API Hotel (Contract Fixture)',
              TimeZoneIdentifier: 'Europe/Budapest',
              Pricing: pricingMode,
              Currencies: [{ Currency: 'GBP', IsDefault: true }],
            },
          }),
        );
        return;
      }

      if (path.endsWith('/services/getAll')) {
        res.end(
          JSON.stringify({
            Services: [
              {
                Id: SERVICE_ID,
                IsActive: true,
                Name: 'Accommodation',
                Data: { Discriminator: 'Bookable' },
              },
            ],
          }),
        );
        return;
      }

      if (path.endsWith('/resourceCategories/getAll')) {
        res.end(
          JSON.stringify({
            ResourceCategories: [
              {
                Id: CAT_SUPERIOR,
                ServiceId: SERVICE_ID,
                IsActive: true,
                Names: { 'en-US': 'Superior Double Room' },
                ShortNames: { 'en-US': 'SDR' },
                Descriptions: { 'en-US': 'Bright double room' },
                Capacity: 2,
                ExtraCapacity: 1,
              },
            ],
          }),
        );
        return;
      }

      if (path.endsWith('/ageCategories/getAll')) {
        res.end(
          JSON.stringify({
            AgeCategories: [
              { Id: AGE_ADULT, Classification: 'Adult', IsActive: true },
              { Id: AGE_CHILD, Classification: 'Child', IsActive: true, MinimalAge: 3, MaximalAge: 17 },
            ],
          }),
        );
        return;
      }

      if (path.endsWith('/rates/getAll')) {
        res.end(
          JSON.stringify({
            Rates: [
              {
                Id: RATE_BAR,
                ServiceId: SERVICE_ID,
                IsActive: true,
                IsEnabled: true,
                IsPublic: true,
                IsDefault: true,
                Name: 'Flexible BAR',
                Names: { 'en-GB': 'Flexible BAR' },
              },
            ],
          }),
        );
        return;
      }

      if (path.endsWith('/services/getAvailability/2024-01-22')) {
        res.end(
          JSON.stringify({
            TimeUnitStartsUtc: ['2026-12-14T23:00:00Z', '2026-12-15T23:00:00Z'],
            ResourceCategoryAvailabilities: [
              {
                ResourceCategoryId: CAT_SUPERIOR,
                Metrics: {
                  UsableResources: [5, 5],
                  ActiveResources: [5, 5],
                  ConfirmedReservations: [2, 3],
                  OptionalReservations: [0, 0],
                  AllocatedBlockAvailability: [0, 0],
                },
              },
            ],
          }),
        );
        return;
      }

      if (path.endsWith('/rates/getPricing')) {
        res.end(
          JSON.stringify({
            Currency: 'GBP',
            TimeUnitStartsUtc: ['2026-12-14T23:00:00Z', '2026-12-15T23:00:00Z'],
            BaseAmountPrices: [
              { Currency: 'GBP', NetValue: 100.0, GrossValue: 120.0 },
              { Currency: 'GBP', NetValue: 100.0, GrossValue: 120.0 },
            ],
            CategoryPrices: [
              {
                CategoryId: CAT_SUPERIOR,
                AmountPrices: [
                  { Currency: 'GBP', NetValue: 125.0, GrossValue: 150.0 },
                  { Currency: 'GBP', NetValue: 125.0, GrossValue: 150.0 },
                ],
              },
            ],
          }),
        );
        return;
      }

      if (path.endsWith('/customers/getAll')) {
        res.end(
          JSON.stringify({
            Customers: existingCustomerFound
              ? [
                  {
                    Id: CUST_ID,
                    FirstName: 'Ada',
                    LastName: 'Nwosu',
                    Email: 'ada.nwosu@example.com',
                    Phone: '+2348011122233',
                  },
                ]
              : [],
          }),
        );
        return;
      }

      if (path.endsWith('/customers/add')) {
        customersAddCalls += 1;
        res.end(
          JSON.stringify({
            Id: CUST_ID,
            FirstName: body.FirstName,
            LastName: body.LastName,
            Email: body.Email,
            Phone: body.Phone ?? null,
          }),
        );
        return;
      }

      if (path.endsWith('/reservations/getAll/2023-06-06')) {
        res.end(
          JSON.stringify({
            Reservations: [
              {
                Id: RES_ID,
                ServiceId: SERVICE_ID,
                AccountId: CUST_ID,
                Number: '172760',
                State: 'Confirmed',
                RateId: RATE_BAR,
                RequestedResourceCategoryId: CAT_SUPERIOR,
                ScheduledStartUtc: '2026-12-14T23:00:00Z',
                ScheduledEndUtc: '2026-12-16T23:00:00Z',
                CreatedUtc: '2026-12-02T11:21:19Z',
                PersonCounts: [{ AgeCategoryId: AGE_ADULT, Count: 2 }],
                Notes: 'High floor please',
              },
            ],
          }),
        );
        return;
      }

      if (path.endsWith('/reservations/add')) {
        reservationsAddCalls += 1;
        res.end(
          JSON.stringify({
            Reservations: [
              {
                Identifier: 'idem-1',
                Reservation: {
                  Id: RES_ID,
                  ServiceId: SERVICE_ID,
                  AccountId: CUST_ID,
                  Number: '172761',
                  State: 'Confirmed',
                  RateId: RATE_BAR,
                  RequestedResourceCategoryId: CAT_SUPERIOR,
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

      if (path.endsWith('/reservations/cancel')) {
        reservationsCancelCalls += 1;
        res.end(JSON.stringify({ ReservationIds: [RES_ID] }));
        return;
      }

      res.writeHead(404);
      res.end(JSON.stringify({ Message: 'Not found' }));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  beforeEach(() => {
    pricingMode = 'Gross';
    injectFault = 'none';
    faultCounter = 0;
    customersAddCalls = 0;
    reservationsAddCalls = 0;
    reservationsCancelCalls = 0;
    existingCustomerFound = true;
  });

  const adapter = new MewsHotelAdapter();
  const validCred = { clientToken: VALID_CLIENT_TOKEN, accessToken: VALID_ACCESS_TOKEN };
  const makeCfg = () => ({ baseUrl, clientName: 'NexusTest 1.0' });
  const ctx = {
    tenantId: 'tenant-1',
    integrationId: 'int-1',
    correlationId: 'corr-mews-1',
    timeoutMs: 3_000,
  };

  it('declares isSimulated = false and full HotelOperations capabilities', () => {
    expect(adapter.vendorKey).toBe('mews');
    expect(adapter.isSimulated).toBe(false);
    const caps = adapter.getCapabilities();
    expect(caps[HOTEL_OPERATIONS.CHECK_AVAILABILITY]?.supported).toBe(true);
    expect(caps[HOTEL_OPERATIONS.GET_ROOM_RATES]?.supported).toBe(true);
    expect(caps[HOTEL_OPERATIONS.GET_RESERVATION]?.supported).toBe(true);
    expect(caps[HOTEL_OPERATIONS.CREATE_RESERVATION]?.supported).toBe(true);
    expect(caps[HOTEL_OPERATIONS.CANCEL_RESERVATION]?.supported).toBe(true);
  });

  it('converts local enterprise dates accurately across timezones and DST', () => {
    // Europe/Budapest is UTC+1 in December and UTC+2 in July
    expect(localDateToUtcMidnightIso('2026-12-15', 'Europe/Budapest')).toBe(
      '2026-12-14T23:00:00Z',
    );
    expect(localDateToUtcMidnightIso('2026-07-15', 'Europe/Budapest')).toBe(
      '2026-07-14T22:00:00Z',
    );
    // Africa/Lagos is UTC+1 year-round
    expect(localDateToUtcMidnightIso('2026-12-15', 'Africa/Lagos')).toBe(
      '2026-12-14T23:00:00Z',
    );
    expect(utcIsoToLocalDate('2026-12-14T23:00:00Z', 'Europe/Budapest')).toBe('2026-12-15');
  });

  it('validates credentials and reports healthy enterprise metadata', async () => {
    const ok = await adapter.validateCredentials(validCred, makeCfg(), ctx);
    expect(ok.healthy).toBe(true);
    expect(ok.details).toContain('API Hotel (Contract Fixture)');

    const bad = await adapter.validateCredentials(
      { clientToken: 'bad-client-token-000', accessToken: 'bad-access-token-000' },
      makeCfg(),
      ctx,
    );
    expect(bad.healthy).toBe(false);
    expect(bad.errorCode).toBe('AUTH_INVALID_CREDENTIALS');
  });

  it('normalizes checkAvailability & getRoomRates accurately for Gross and Net pricing regimes', async () => {
    const grossAvail = await adapter.checkAvailability(
      { checkInDate: '2026-12-15', checkOutDate: '2026-12-17', adults: 2, children: 0 },
      validCred,
      makeCfg(),
      ctx,
    );
    expect(grossAvail.nights).toBe(2);
    expect(grossAvail.rooms).toHaveLength(1);
    expect(grossAvail.rooms[0]?.availableCount).toBe(2); // min(5-2, 5-3) = 2
    expect(grossAvail.rooms[0]?.taxInclusive).toBe(true);
    expect(grossAvail.rooms[0]?.totalMinorUnits).toBe(30_000); // 150 * 2 GBP in pence

    pricingMode = 'Net';
    const netRates = await adapter.getRoomRates(
      { checkInDate: '2026-12-15', checkOutDate: '2026-12-17' },
      validCred,
      makeCfg(),
      ctx,
    );
    expect(netRates.quotes).toHaveLength(1);
    expect(netRates.quotes[0]?.taxInclusive).toBe(false);
    expect(netRates.quotes[0]?.totalMinorUnits).toBe(25_000); // 125 * 2 GBP Net in pence
  });

  it('hydrates getReservation and reuses existing customer on createReservation before canceling', async () => {
    const found = await adapter.getReservation(
      { confirmationNumber: '172760' },
      validCred,
      makeCfg(),
      ctx,
    );
    expect(found?.confirmationNumber).toBe('172760');
    expect(found?.status).toBe('CONFIRMED');
    expect(found?.guest.email).toBe('ada.nwosu@example.com');
    expect(found?.totalMinorUnits).toBe(30_000);

    // Existing customer found -> should NOT call customers/add
    const created = await adapter.createReservation(
      {
        roomTypeId: CAT_SUPERIOR,
        checkInDate: '2026-12-15',
        checkOutDate: '2026-12-17',
        adults: 2,
        children: 0,
        guest: { firstName: 'Ada', lastName: 'Nwosu', email: 'ada.nwosu@example.com' },
      },
      validCred,
      makeCfg(),
      { ...ctx, idempotencyKey: 'mews-idem-1' },
    );
    expect(created.confirmationNumber).toBe('172761');
    expect(customersAddCalls).toBe(0);
    expect(reservationsAddCalls).toBe(1);

    // When customer doesn't exist -> calls customers/add
    existingCustomerFound = false;
    await adapter.createReservation(
      {
        roomTypeId: CAT_SUPERIOR,
        checkInDate: '2026-12-15',
        checkOutDate: '2026-12-17',
        adults: 2,
        children: 0,
        guest: { firstName: 'New', lastName: 'Guest', email: 'new@example.com' },
      },
      validCred,
      makeCfg(),
      { ...ctx, idempotencyKey: 'mews-idem-2' },
    );
    expect(customersAddCalls).toBe(1);

    const cancelled = await adapter.cancelReservation(
      { reservationId: RES_ID, reason: 'Guest changed plans' },
      validCred,
      makeCfg(),
      { ...ctx, idempotencyKey: 'mews-cancel-1' },
    );
    expect(cancelled.status).toBe('CANCELLED');
    expect(reservationsCancelCalls).toBe(1);
  });

  it('recovers from transient 429 and 503 responses and flags schema drift', async () => {
    injectFault = '429-once';
    const after429 = await adapter.checkAvailability(
      { checkInDate: '2026-12-15', checkOutDate: '2026-12-17', adults: 2, children: 0 },
      validCred,
      makeCfg(),
      ctx,
    );
    expect(after429.rooms).toHaveLength(1);

    injectFault = '503-once';
    faultCounter = 0;
    const after503 = await adapter.checkAvailability(
      { checkInDate: '2026-12-15', checkOutDate: '2026-12-17', adults: 2, children: 0 },
      validCred,
      makeCfg(),
      ctx,
    );
    expect(after503.rooms).toHaveLength(1);

    injectFault = 'schema-drift';
    await expect(
      adapter.checkAvailability(
        { checkInDate: '2026-12-15', checkOutDate: '2026-12-17', adults: 2, children: 0 },
        validCred,
        makeCfg(),
        ctx,
      ),
    ).rejects.toMatchObject({ code: 'SCHEMA_DRIFT_ERROR' });
  });

  it('extracts reservation IDs cleanly from Mews General Webhook payloads', () => {
    const ids = MewsHotelAdapter.extractWebhookReservationIds({
      EnterpriseId: '851df8c8-90f2-4c4a-8e01-a4fc46b25178',
      Events: [
        { Discriminator: 'ServiceOrderUpdated', Value: { Id: 'res-uuid-1' } },
        { Type: 'ServiceOrderUpdated', Value: { ServiceOrderId: 'res-uuid-2' } },
        { Type: 'OtherEvent', Value: { Id: 'ignored-uuid' } },
      ],
    });
    expect(ids).toEqual(['res-uuid-1', 'res-uuid-2']);
  });
});
