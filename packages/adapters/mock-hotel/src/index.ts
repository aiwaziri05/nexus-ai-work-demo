import {
  HOTEL_OPERATIONS,
  IntegrationError,
  availabilityResultSchema,
  isIntegrationError,
  reservationRecordSchema,
  roomRatesResultSchema,
  type AvailabilityResult,
  type CapabilityMap,
  type CheckAvailabilityInput,
  type CreateReservationInput,
  type ExecutionContext,
  type GetReservationInput,
  type GetRoomRatesInput,
  type HealthCheckResult,
  type HotelOperations,
  type ReservationRecord,
  type RoomRatesResult,
} from '@nexus/contracts';
import { VendorHttpClient } from '@nexus/integration-sdk';
import { z } from 'zod';

export const mockHotelCredentialSchema = z.object({
  apiKey: z.string().min(1),
});
export type MockHotelCredential = z.infer<typeof mockHotelCredentialSchema>;

export const mockHotelConfigSchema = z.object({
  baseUrl: z.string().url(),
});
export type MockHotelConfig = z.infer<typeof mockHotelConfigSchema>;

const mockHealthResponseSchema = z.object({
  status: z.literal('ok'),
  simulated: z.literal(true),
  propertyName: z.string().min(1),
  serverTime: z.string().min(1),
});

/**
 * Simulated Hotel PMS adapter for Phase 1 validation and automated integration tests.
 * ALWAYS reports `isSimulated = true` so it can never be mistaken for a real third-party PMS.
 */
export class MockHotelAdapter implements HotelOperations<MockHotelCredential, MockHotelConfig> {
  public readonly vendorKey = 'mock-hotel';
  public readonly domain = 'hotel' as const;
  public readonly isSimulated = true as const;
  public readonly apiVersion = '1.0.0-sim';

  constructor(private readonly httpClient: VendorHttpClient = new VendorHttpClient()) {}

  public getCapabilities(): CapabilityMap {
    return {
      [HOTEL_OPERATIONS.CHECK_AVAILABILITY]: {
        supported: true,
        mode: 'read',
        idempotent: true,
        notes: 'Simulated inventory lookup against apps/mock-pms',
      },
      [HOTEL_OPERATIONS.GET_ROOM_RATES]: {
        supported: true,
        mode: 'read',
        idempotent: true,
        notes: 'Simulated BAR and BB rate plans',
      },
      [HOTEL_OPERATIONS.GET_RESERVATION]: {
        supported: true,
        mode: 'read',
        idempotent: true,
      },
      [HOTEL_OPERATIONS.CREATE_RESERVATION]: {
        supported: true,
        mode: 'write',
        idempotent: true,
        notes: 'Requires write permission and X-Idempotency-Key',
      },
      [HOTEL_OPERATIONS.CANCEL_RESERVATION]: {
        supported: false,
        mode: 'write',
        reason: 'Cancellation is intentionally unsupported in mock-hotel v1 to test capability discovery',
      },
    };
  }

  public async validateCredentials(
    rawCredential: MockHotelCredential,
    rawConfig: MockHotelConfig,
    ctx: ExecutionContext,
  ): Promise<HealthCheckResult> {
    return this.healthCheck(rawCredential, rawConfig, ctx);
  }

  public async healthCheck(
    rawCredential: MockHotelCredential,
    rawConfig: MockHotelConfig,
    ctx: ExecutionContext,
  ): Promise<HealthCheckResult> {
    const startedAt = Date.now();
    const { cred, cfg } = this.parseCredAndConfig(rawCredential, rawConfig);

    try {
      const res = await this.httpClient.request({
        url: `${cfg.baseUrl.replace(/\/+$/, '')}/v1/health`,
        method: 'GET',
        headers: this.buildHeaders(cred, ctx),
        responseSchema: mockHealthResponseSchema,
        correlationId: ctx.correlationId,
        timeoutMs: ctx.timeoutMs,
        operationMode: 'read',
        maxRetries: 0,
        signal: ctx.signal,
      });

      return {
        healthy: true,
        latencyMs: res.latencyMs,
        checkedAt: new Date().toISOString(),
        details: `Connected to simulated PMS: ${res.data.propertyName}`,
      };
    } catch (err) {
      return {
        healthy: false,
        latencyMs: Date.now() - startedAt,
        checkedAt: new Date().toISOString(),
        errorCode: isIntegrationError(err) ? err.code : 'UPSTREAM_UNAVAILABLE',
        details: isIntegrationError(err) ? err.message : 'Mock PMS health check failed',
      };
    }
  }

  public async checkAvailability(
    input: CheckAvailabilityInput,
    rawCredential: MockHotelCredential,
    rawConfig: MockHotelConfig,
    ctx: ExecutionContext,
  ): Promise<AvailabilityResult> {
    const { cred, cfg } = this.parseCredAndConfig(rawCredential, rawConfig);
    const res = await this.httpClient.request({
      url: `${cfg.baseUrl.replace(/\/+$/, '')}/v1/availability/search`,
      method: 'POST',
      headers: this.buildHeaders(cred, ctx),
      body: input,
      responseSchema: availabilityResultSchema,
      correlationId: ctx.correlationId,
      timeoutMs: ctx.timeoutMs,
      operationMode: 'read',
      signal: ctx.signal,
    });
    return res.data;
  }

  public async getRoomRates(
    input: GetRoomRatesInput,
    rawCredential: MockHotelCredential,
    rawConfig: MockHotelConfig,
    ctx: ExecutionContext,
  ): Promise<RoomRatesResult> {
    const { cred, cfg } = this.parseCredAndConfig(rawCredential, rawConfig);
    const res = await this.httpClient.request({
      url: `${cfg.baseUrl.replace(/\/+$/, '')}/v1/rates/quote`,
      method: 'POST',
      headers: this.buildHeaders(cred, ctx),
      body: input,
      responseSchema: roomRatesResultSchema,
      correlationId: ctx.correlationId,
      timeoutMs: ctx.timeoutMs,
      operationMode: 'read',
      signal: ctx.signal,
    });
    return res.data;
  }

  public async getReservation(
    input: GetReservationInput,
    rawCredential: MockHotelCredential,
    rawConfig: MockHotelConfig,
    ctx: ExecutionContext,
  ): Promise<ReservationRecord | null> {
    const { cred, cfg } = this.parseCredAndConfig(rawCredential, rawConfig);
    const base = cfg.baseUrl.replace(/\/+$/, '');
    const url = input.confirmationNumber
      ? `${base}/v1/reservations/${encodeURIComponent(input.confirmationNumber)}`
      : `${base}/v1/reservations?${new URLSearchParams({
          ...(input.guestEmail ? { guestEmail: input.guestEmail } : {}),
          ...(input.checkInDate ? { checkInDate: input.checkInDate } : {}),
        }).toString()}`;

    try {
      const res = await this.httpClient.request({
        url,
        method: 'GET',
        headers: this.buildHeaders(cred, ctx),
        responseSchema: reservationRecordSchema,
        correlationId: ctx.correlationId,
        timeoutMs: ctx.timeoutMs,
        operationMode: 'read',
        signal: ctx.signal,
      });
      return res.data;
    } catch (err) {
      if (isIntegrationError(err) && err.code === 'RESOURCE_NOT_FOUND') {
        return null;
      }
      throw err;
    }
  }

  public async createReservation(
    input: CreateReservationInput,
    rawCredential: MockHotelCredential,
    rawConfig: MockHotelConfig,
    ctx: ExecutionContext,
  ): Promise<ReservationRecord> {
    if (!ctx.idempotencyKey) {
      throw new IntegrationError({
        code: 'VALIDATION_ERROR',
        message: 'createReservation requires an idempotencyKey in ExecutionContext',
        retryable: false,
      });
    }
    const { cred, cfg } = this.parseCredAndConfig(rawCredential, rawConfig);
    const res = await this.httpClient.request({
      url: `${cfg.baseUrl.replace(/\/+$/, '')}/v1/reservations`,
      method: 'POST',
      headers: this.buildHeaders(cred, ctx),
      body: input,
      responseSchema: reservationRecordSchema,
      correlationId: ctx.correlationId,
      timeoutMs: ctx.timeoutMs,
      operationMode: 'write',
      idempotencyKey: ctx.idempotencyKey,
      signal: ctx.signal,
    });
    return res.data;
  }

  private parseCredAndConfig(
    rawCredential: unknown,
    rawConfig: unknown,
  ): { cred: MockHotelCredential; cfg: MockHotelConfig } {
    const credParsed = mockHotelCredentialSchema.safeParse(rawCredential);
    if (!credParsed.success) {
      throw new IntegrationError({
        code: 'AUTH_INVALID_CREDENTIALS',
        message: 'Mock hotel credential is missing required apiKey',
        retryable: false,
      });
    }
    const cfgParsed = mockHotelConfigSchema.safeParse(rawConfig);
    if (!cfgParsed.success) {
      throw new IntegrationError({
        code: 'VALIDATION_ERROR',
        message: 'Mock hotel vendorConfig requires a valid baseUrl',
        retryable: false,
      });
    }
    return { cred: credParsed.data, cfg: cfgParsed.data };
  }

  private buildHeaders(cred: MockHotelCredential, ctx: ExecutionContext): Record<string, string> {
    return {
      Authorization: `Bearer ${cred.apiKey}`,
      ...(ctx.simulatedFault ? { 'x-mock-fault': ctx.simulatedFault } : {}),
    };
  }
}
