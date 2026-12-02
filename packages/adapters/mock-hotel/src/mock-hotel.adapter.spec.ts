import { HOTEL_OPERATIONS } from '@nexus/contracts';
import { describe, expect, it } from 'vitest';
import { MockHotelAdapter } from './index.js';

describe('@nexus/adapter-mock-hotel', () => {
  it('explicitly declares isSimulated = true and accurate capability map', () => {
    const adapter = new MockHotelAdapter();
    expect(adapter.vendorKey).toBe('mock-hotel');
    expect(adapter.domain).toBe('hotel');
    expect(adapter.isSimulated).toBe(true);

    const caps = adapter.getCapabilities();
    expect(caps[HOTEL_OPERATIONS.CHECK_AVAILABILITY]?.supported).toBe(true);
    expect(caps[HOTEL_OPERATIONS.CREATE_RESERVATION]?.supported).toBe(true);
    expect(caps[HOTEL_OPERATIONS.CANCEL_RESERVATION]?.supported).toBe(false);
  });

  it('rejects createReservation without idempotencyKey', async () => {
    const adapter = new MockHotelAdapter();
    await expect(
      adapter.createReservation(
        {
          roomTypeId: 'deluxe-king',
          checkInDate: '2026-12-10',
          checkOutDate: '2026-12-12',
          adults: 2,
          children: 0,
          guest: {
            firstName: 'Ada',
            lastName: 'Obi',
            email: 'ada@example.com',
          },
        },
        { apiKey: 'test' },
        { baseUrl: 'http://127.0.0.1:4010' },
        {
          tenantId: 't1',
          integrationId: 'i1',
          correlationId: 'c1',
          timeoutMs: 2_000,
        },
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
