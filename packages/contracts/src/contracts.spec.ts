import { describe, expect, it } from 'vitest';
import {
  IntegrationError,
  checkAvailabilityInputSchema,
  createReservationInputSchema,
  createTenantSchema,
  getReservationInputSchema,
} from './index.js';

describe('@nexus/contracts', () => {
  it('maps normalized error codes to deterministic HTTP statuses and envelopes', () => {
    const err = new IntegrationError({
      code: 'RATE_LIMITED',
      message: 'Upstream throttled',
      retryAfterSeconds: 2,
    });

    expect(err.httpStatus).toBe(429);
    expect(err.retryable).toBe(true);
    expect(err.toResponseBody('corr-123')).toEqual({
      error: {
        code: 'RATE_LIMITED',
        message: 'Upstream throttled',
        retryable: true,
        correlationId: 'corr-123',
        retryAfterSeconds: 2,
      },
    });
  });

  it('rejects checkAvailability when checkOutDate is not after checkInDate', () => {
    const parsed = checkAvailabilityInputSchema.safeParse({
      checkInDate: '2026-12-10',
      checkOutDate: '2026-12-10',
      adults: 2,
    });
    expect(parsed.success).toBe(false);
  });

  it('validates createReservationInputSchema with guest details', () => {
    const parsed = createReservationInputSchema.safeParse({
      roomTypeId: 'deluxe-king',
      checkInDate: '2026-12-10',
      checkOutDate: '2026-12-12',
      adults: 2,
      guest: {
        firstName: 'Chidi',
        lastName: 'Okafor',
        email: 'chidi@example.com',
        phone: '+2348012345678',
      },
    });
    expect(parsed.success).toBe(true);
  });

  it('requires confirmationNumber or guestEmail for getReservationInputSchema', () => {
    expect(getReservationInputSchema.safeParse({}).success).toBe(false);
    expect(getReservationInputSchema.safeParse({ confirmationNumber: 'CONF-101' }).success).toBe(
      true,
    );
  });

  it('validates tenant slug rules', () => {
    expect(createTenantSchema.safeParse({ slug: 'eko-hotel', name: 'Eko Hotel' }).success).toBe(
      true,
    );
    expect(createTenantSchema.safeParse({ slug: 'Eko Hotel!', name: 'Eko Hotel' }).success).toBe(
      false,
    );
  });
});
