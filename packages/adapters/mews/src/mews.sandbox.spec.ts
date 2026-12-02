import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MewsHotelAdapter, addDaysToIsoDate } from './index.js';

/**
 * Opt-in LIVE verification suite against the real Mews Demo environment (`https://api.mews-demo.com`).
 * Run explicitly via:
 *   MEWS_SANDBOX_TEST=true pnpm test:sandbox:mews
 *
 * Uses either MEWS_DEMO_CLIENT_TOKEN / MEWS_DEMO_ACCESS_TOKEN from env or Mews' officially
 * documented public demo tokens for the Gross Pricing demo property.
 */
const RUN_LIVE_SANDBOX = process.env.MEWS_SANDBOX_TEST === 'true';

const PUBLIC_MEWS_DEMO_CLIENT_TOKEN =
  'E0D439EE522F44368DC78E1BFB03710C-D24FB11DBE31D4621C4817E028D9E1D';
const PUBLIC_MEWS_DEMO_ACCESS_TOKEN =
  'C66EF7B239D24632943D115EDE9CB810-EA00F8FD8294692C940F6B5A8F9453D';

describe.skipIf(!RUN_LIVE_SANDBOX)('LIVE Mews Demo Sandbox Verification (api.mews-demo.com)', () => {
  const adapter = new MewsHotelAdapter();
  const credential = {
    clientToken: process.env.MEWS_DEMO_CLIENT_TOKEN ?? PUBLIC_MEWS_DEMO_CLIENT_TOKEN,
    accessToken: process.env.MEWS_DEMO_ACCESS_TOKEN ?? PUBLIC_MEWS_DEMO_ACCESS_TOKEN,
  };
  const config = {
    baseUrl: process.env.MEWS_DEMO_BASE_URL ?? 'https://api.mews-demo.com',
    clientName: 'NexusAIPlatform SandboxTest 0.1.0',
  };

  // Pick a future 2-night window 14 days from today
  const todayIso = new Date().toISOString().slice(0, 10);
  const checkInDate = addDaysToIsoDate(todayIso, 14);
  const checkOutDate = addDaysToIsoDate(todayIso, 16);

  let bookableRoomTypeId = '';

  it('authenticates and validates live credentials against api.mews-demo.com', async () => {
    expect(adapter.isSimulated).toBe(false);
    const health = await adapter.validateCredentials(credential, config, {
      tenantId: 'sandbox-tenant',
      integrationId: 'sandbox-mews',
      correlationId: `sandbox-health-${randomUUID()}`,
      timeoutMs: 10_000,
    });

    expect(health.healthy).toBe(true);
    expect(health.details).toContain('Mews Enterprise');
  });

  it('fetches live normalized availability and room rates from Mews Demo', async () => {
    const avail = await adapter.checkAvailability(
      { checkInDate, checkOutDate, adults: 2, children: 0 },
      credential,
      config,
      {
        tenantId: 'sandbox-tenant',
        integrationId: 'sandbox-mews',
        correlationId: `sandbox-avail-${randomUUID()}`,
        timeoutMs: 15_000,
      },
    );

    expect(avail.nights).toBe(2);
    expect(avail.rooms.length).toBeGreaterThan(0);

    const availableRoom = avail.rooms.find((r) => r.availableCount > 0) ?? avail.rooms[0];
    expect(availableRoom).toBeDefined();
    bookableRoomTypeId = availableRoom!.roomTypeId;

    const rates = await adapter.getRoomRates(
      { checkInDate, checkOutDate, roomTypeId: bookableRoomTypeId },
      credential,
      config,
      {
        tenantId: 'sandbox-tenant',
        integrationId: 'sandbox-mews',
        correlationId: `sandbox-rates-${randomUUID()}`,
        timeoutMs: 15_000,
      },
    );
    expect(rates.quotes.length).toBeGreaterThan(0);
    expect(rates.quotes[0]?.nightlyBreakdown).toHaveLength(2);
  });

  it('creates, fetches, and cleanly cancels a real reservation on Mews Demo', async () => {
    expect(bookableRoomTypeId).toBeTruthy();
    const idemKey = `nexus-sandbox-${randomUUID()}`;
    const guestEmail = `nexus.sandbox.${Date.now()}@example.com`;

    const created = await adapter.createReservation(
      {
        roomTypeId: bookableRoomTypeId,
        checkInDate,
        checkOutDate,
        adults: 2,
        children: 0,
        guest: {
          firstName: 'Nexus',
          lastName: 'SandboxTest',
          email: guestEmail,
        },
        specialRequests: 'Automated Phase 2 live sandbox verification (auto-cancelled)',
      },
      credential,
      config,
      {
        tenantId: 'sandbox-tenant',
        integrationId: 'sandbox-mews',
        correlationId: `sandbox-create-${randomUUID()}`,
        idempotencyKey: idemKey,
        timeoutMs: 15_000,
      },
    );

    expect(created.reservationId).toBeTruthy();
    expect(created.confirmationNumber).toBeTruthy();
    expect(created.status).toBe('CONFIRMED');

    const fetched = await adapter.getReservationById(created.reservationId, credential, config, {
      tenantId: 'sandbox-tenant',
      integrationId: 'sandbox-mews',
      correlationId: `sandbox-fetch-${randomUUID()}`,
      timeoutMs: 15_000,
    });
    expect(fetched?.reservationId).toBe(created.reservationId);
    expect(fetched?.confirmationNumber).toBe(created.confirmationNumber);

    // Clean up test booking so we leave Mews Demo tidy
    const cancelled = await adapter.cancelReservation(
      {
        reservationId: created.reservationId,
        reason: 'Automated Phase 2 sandbox verification cleanup',
      },
      credential,
      config,
      {
        tenantId: 'sandbox-tenant',
        integrationId: 'sandbox-mews',
        correlationId: `sandbox-cancel-${randomUUID()}`,
        idempotencyKey: `cancel-${idemKey}`,
        timeoutMs: 15_000,
      },
    );
    expect(cancelled.status).toBe('CANCELLED');
  });
});
