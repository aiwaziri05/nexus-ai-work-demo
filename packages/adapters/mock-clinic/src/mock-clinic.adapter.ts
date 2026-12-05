import {
  CLINIC_OPERATIONS,
  IntegrationError,
  type BookAppointmentInput,
  type CancelAppointmentInput,
  type CancelAppointmentOutput,
  type CapabilityMap,
  type CheckAppointmentSlotsInput,
  type CheckAppointmentSlotsOutput,
  type ClinicAppointment,
  type ClinicOperations,
  type ExecutionContext,
  type GetAppointmentInput,
  type HealthCheckResult,
  type ListClinicServicesInput,
  type ListClinicServicesOutput,
} from '@nexus/contracts';
import { VendorHttpClient } from '@nexus/integration-sdk';
import { z } from 'zod';

const vendorConfigSchema = z.object({
  baseUrl: z.string().url(),
});

const credentialSchema = z.object({
  apiKey: z.string().min(4),
});

const healthSchema = z.object({
  status: z.string(),
  clinicName: z.string().optional(),
});

const servicesResponseSchema = z.object({
  clinicName: z.string(),
  currency: z.string().length(3),
  services: z.array(
    z.object({
      serviceId: z.string(),
      name: z.string(),
      category: z.string(),
      description: z.string(),
      durationMinutes: z.number().int(),
      priceMinorUnits: z.number().int(),
      currency: z.string().length(3),
      specialistIds: z.array(z.string()),
      hmoAccepted: z.boolean(),
    }),
  ),
  specialists: z.array(
    z.object({
      specialistId: z.string(),
      name: z.string(),
      specialty: z.string(),
    }),
  ),
  insuranceAccepted: z.array(z.string()),
  retrievedAt: z.string(),
});

const slotsResponseSchema = z.object({
  date: z.string(),
  timezone: z.string(),
  slots: z.array(
    z.object({
      slotId: z.string(),
      startTime: z.string(),
      endTime: z.string(),
      specialistId: z.string(),
      specialistName: z.string(),
      specialty: z.string(),
      available: z.boolean(),
    }),
  ),
  retrievedAt: z.string(),
});

const appointmentResponseSchema = z.object({
  appointmentId: z.string(),
  confirmationNumber: z.string(),
  status: z.enum(['CONFIRMED', 'CANCELLED', 'COMPLETED']),
  serviceId: z.string(),
  serviceName: z.string(),
  specialistId: z.string(),
  specialistName: z.string(),
  date: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  priceMinorUnits: z.number().int(),
  currency: z.string().length(3),
  patient: z.object({
    firstName: z.string(),
    lastName: z.string(),
    phone: z.string(),
    email: z.string().optional(),
  }),
  hmoProvider: z.string().optional(),
  notes: z.string().optional(),
  createdAt: z.string(),
});

const cancelResponseSchema = z.object({
  confirmationNumber: z.string(),
  status: z.literal('CANCELLED'),
  cancelledAt: z.string(),
});

/**
 * Simulated Dental Clinic EMR adapter (`isSimulated = true`).
 * Proves multi-industry ClinicOperations integration through the same Nexus gateway & tool engine.
 */
export class MockClinicAdapter implements ClinicOperations {
  public readonly domain = 'clinic' as const;
  public readonly vendorKey = 'mock-clinic';
  public readonly isSimulated = true;
  public readonly apiVersion = 'mock-clinic-v1';

  private readonly http = new VendorHttpClient();

  public getCapabilities(): CapabilityMap {
    return {
      [CLINIC_OPERATIONS.LIST_SERVICES]: { supported: true, mode: 'read', idempotent: true },
      [CLINIC_OPERATIONS.CHECK_APPOINTMENT_SLOTS]: { supported: true, mode: 'read', idempotent: true },
      [CLINIC_OPERATIONS.GET_APPOINTMENT]: { supported: true, mode: 'read', idempotent: true },
      [CLINIC_OPERATIONS.BOOK_APPOINTMENT]: { supported: true, mode: 'write', idempotent: true },
      [CLINIC_OPERATIONS.CANCEL_APPOINTMENT]: { supported: true, mode: 'write', idempotent: true },
    };
  }

  private resolveConfig(credential: Record<string, unknown>, vendorConfig: Record<string, unknown>) {
    const cfg = vendorConfigSchema.safeParse(vendorConfig);
    if (!cfg.success) {
      throw new IntegrationError({
        code: 'VALIDATION_ERROR',
        message: 'mock-clinic requires vendorConfig.baseUrl',
        retryable: false,
      });
    }
    const cred = credentialSchema.safeParse(credential);
    if (!cred.success) {
      throw new IntegrationError({
        code: 'AUTH_INVALID_CREDENTIALS',
        message: 'mock-clinic requires apiKey credential',
        retryable: false,
      });
    }
    return {
      baseUrl: cfg.data.baseUrl.replace(/\/+$/, ''),
      apiKey: cred.data.apiKey,
    };
  }

  public async validateCredentials(
    credential: Record<string, unknown>,
    vendorConfig: Record<string, unknown>,
    ctx: ExecutionContext,
  ): Promise<HealthCheckResult> {
    return this.healthCheck(credential, vendorConfig, ctx);
  }

  public async healthCheck(
    credential: Record<string, unknown>,
    vendorConfig: Record<string, unknown>,
    ctx: ExecutionContext,
  ): Promise<HealthCheckResult> {
    const started = Date.now();
    try {
      const { baseUrl, apiKey } = this.resolveConfig(credential, vendorConfig);
      const res = await this.http.request({
        url: `${baseUrl}/v1/health`,
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        correlationId: ctx.correlationId,
        timeoutMs: ctx.timeoutMs ?? 5_000,
        operationMode: 'read',
        responseSchema: healthSchema,
      });
      return {
        healthy: res.data.status === 'ok',
        latencyMs: Date.now() - started,
        checkedAt: new Date().toISOString(),
        details: res.data.clinicName ?? 'mock-clinic ok',
      };
    } catch (err) {
      return {
        healthy: false,
        latencyMs: Date.now() - started,
        checkedAt: new Date().toISOString(),
        errorCode: err instanceof IntegrationError ? err.code : 'UPSTREAM_UNAVAILABLE',
        details: err instanceof Error ? err.message : 'Clinic health check failed',
      };
    }
  }

  public async listServices(
    input: ListClinicServicesInput,
    credential: Record<string, unknown>,
    vendorConfig: Record<string, unknown>,
    ctx: ExecutionContext,
  ): Promise<ListClinicServicesOutput> {
    const { baseUrl, apiKey } = this.resolveConfig(credential, vendorConfig);
    const qs = input.category ? `?category=${encodeURIComponent(input.category)}` : '';
    const res = await this.http.request({
      url: `${baseUrl}/v1/services${qs}`,
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      correlationId: ctx.correlationId,
      timeoutMs: ctx.timeoutMs ?? 5_000,
      operationMode: 'read',
      responseSchema: servicesResponseSchema,
    });

    return {
      clinicName: res.data.clinicName,
      currency: res.data.currency,
      services: res.data.services.map((s) => ({
        serviceId: s.serviceId,
        name: s.name,
        category: s.category,
        description: s.description,
        durationMinutes: s.durationMinutes,
        price: {
          amountMinorUnits: s.priceMinorUnits,
          currency: s.currency,
          taxInclusive: true,
        },
        specialistIds: s.specialistIds,
        hmoAccepted: s.hmoAccepted,
      })),
      specialists: res.data.specialists,
      insuranceAccepted: res.data.insuranceAccepted,
      retrievedAt: res.data.retrievedAt,
    };
  }

  public async checkAppointmentSlots(
    input: CheckAppointmentSlotsInput,
    credential: Record<string, unknown>,
    vendorConfig: Record<string, unknown>,
    ctx: ExecutionContext,
  ): Promise<CheckAppointmentSlotsOutput> {
    const { baseUrl, apiKey } = this.resolveConfig(credential, vendorConfig);
    const res = await this.http.request({
      url: `${baseUrl}/v1/slots/search`,
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: input,
      correlationId: ctx.correlationId,
      timeoutMs: ctx.timeoutMs ?? 5_000,
      operationMode: 'read',
      responseSchema: slotsResponseSchema,
    });
    return res.data;
  }

  public async getAppointment(
    input: GetAppointmentInput,
    credential: Record<string, unknown>,
    vendorConfig: Record<string, unknown>,
    ctx: ExecutionContext,
  ): Promise<ClinicAppointment> {
    const { baseUrl, apiKey } = this.resolveConfig(credential, vendorConfig);
    const res = await this.http.request({
      url: `${baseUrl}/v1/appointments/${encodeURIComponent(input.confirmationNumber)}`,
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      correlationId: ctx.correlationId,
      timeoutMs: ctx.timeoutMs ?? 5_000,
      operationMode: 'read',
      responseSchema: appointmentResponseSchema,
    });
    return this.mapAppointment(res.data);
  }

  public async bookAppointment(
    input: BookAppointmentInput,
    credential: Record<string, unknown>,
    vendorConfig: Record<string, unknown>,
    ctx: ExecutionContext,
  ): Promise<ClinicAppointment> {
    const { baseUrl, apiKey } = this.resolveConfig(credential, vendorConfig);
    const res = await this.http.request({
      url: `${baseUrl}/v1/appointments`,
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: input,
      correlationId: ctx.correlationId,
      timeoutMs: ctx.timeoutMs ?? 8_000,
      operationMode: 'write',
      responseSchema: appointmentResponseSchema,
    });
    return this.mapAppointment(res.data);
  }

  public async cancelAppointment(
    input: CancelAppointmentInput,
    credential: Record<string, unknown>,
    vendorConfig: Record<string, unknown>,
    ctx: ExecutionContext,
  ): Promise<CancelAppointmentOutput> {
    const { baseUrl, apiKey } = this.resolveConfig(credential, vendorConfig);
    const res = await this.http.request({
      url: `${baseUrl}/v1/appointments/${encodeURIComponent(input.confirmationNumber)}/cancel`,
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: { reason: input.reason },
      correlationId: ctx.correlationId,
      timeoutMs: ctx.timeoutMs ?? 8_000,
      operationMode: 'write',
      responseSchema: cancelResponseSchema,
    });
    return res.data;
  }

  private mapAppointment(raw: z.infer<typeof appointmentResponseSchema>): ClinicAppointment {
    return {
      appointmentId: raw.appointmentId,
      confirmationNumber: raw.confirmationNumber,
      status: raw.status,
      serviceId: raw.serviceId,
      serviceName: raw.serviceName,
      specialistId: raw.specialistId,
      specialistName: raw.specialistName,
      date: raw.date,
      startTime: raw.startTime,
      endTime: raw.endTime,
      estimatedPrice: {
        amountMinorUnits: raw.priceMinorUnits,
        currency: raw.currency,
        taxInclusive: true,
      },
      patient: raw.patient,
      hmoProvider: raw.hmoProvider,
      notes: raw.notes,
      createdAt: raw.createdAt,
    };
  }
}
