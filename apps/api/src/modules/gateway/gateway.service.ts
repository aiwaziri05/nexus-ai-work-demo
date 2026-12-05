import { createHash, randomUUID } from 'node:crypto';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CLINIC_OPERATIONS,
  HOTEL_OPERATIONS,
  IntegrationError,
  availabilityResultSchema,
  bookAppointmentInputSchema,
  cancelAppointmentInputSchema,
  cancelAppointmentOutputSchema,
  cancelReservationInputSchema,
  cancellationResultSchema,
  checkAppointmentSlotsInputSchema,
  checkAppointmentSlotsOutputSchema,
  checkAvailabilityInputSchema,
  clinicAppointmentSchema,
  createReservationInputSchema,
  getAppointmentInputSchema,
  getReservationInputSchema,
  getRoomRatesInputSchema,
  isIntegrationError,
  listClinicServicesInputSchema,
  listClinicServicesOutputSchema,
  reservationRecordSchema,
  roomRatesResultSchema,
  type ClinicOperations,
  type ExecutionContext,
  type HotelOperations,
  type OperationExecutionEnvelope,
} from '@nexus/contracts';
import { IdempotencyStatus, IntegrationStatus, Prisma } from '@nexus/database';
import {
  CircuitBreakerRegistry,
  InMemorySlidingWindowRateLimiter,
  RedisSlidingWindowRateLimiter,
  assertRateLimit,
  type RateLimiter,
} from '@nexus/integration-sdk';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { getCorrelationId } from '../../common/correlation-id.js';
import { AuditService } from '../audit/audit.service.js';
import { CredentialVaultService } from '../credentials/credential-vault.service.js';
import { DatabaseService } from '../database/database.service.js';
import { AdapterRegistryService } from '../integrations/adapter-registry.service.js';

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
    .join(',')}}`;
}

function hashRequest(payload: unknown): string {
  return createHash('sha256').update(stableStringify(payload), 'utf8').digest('hex');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ExecuteOperationParams {
  tenantId: string;
  operation: string;
  integrationId?: string;
  payload: Record<string, unknown>;
  idempotencyKey?: string;
  simulatedFault?: string;
}

@Injectable()
export class GatewayService implements OnModuleDestroy {
  private readonly circuitBreaker = new CircuitBreakerRegistry({
    failureThreshold: 5,
    cooldownMs: 30_000,
  });
  private readonly rateLimiter: RateLimiter;
  private readonly redisClient: Redis | null;

  constructor(
    private readonly db: DatabaseService,
    private readonly adapters: AdapterRegistryService,
    private readonly vault: CredentialVaultService,
    private readonly audit: AuditService,
    config: ConfigService,
  ) {
    const redisUrl = config.get<string>('REDIS_URL');
    if (redisUrl && config.get<string>('NODE_ENV') !== 'test') {
      this.redisClient = new Redis(redisUrl, {
        maxRetriesPerRequest: 2,
        lazyConnect: true,
      });
      this.rateLimiter = new RedisSlidingWindowRateLimiter(this.redisClient);
    } else {
      this.redisClient = null;
      this.rateLimiter = new InMemorySlidingWindowRateLimiter();
    }
  }

  public async onModuleDestroy(): Promise<void> {
    if (this.redisClient) {
      await this.redisClient.quit().catch(() => undefined);
    }
  }

  /**
   * 9-stage Integration Gateway pipeline:
   * 1. Resolve tenant integration & active status
   * 2. Resolve vendor adapter
   * 3. Enforce capability discovery & tenant read-only policy
   * 4. Validate canonical input payload with Zod
   * 5. Enforce PostgreSQL idempotency guard for write operations
   * 6. Enforce distributed sliding-window rate limit & circuit breaker
   * 7. Just-in-time decrypt vendor credential in memory
   * 8. Execute adapter method with strict timeout & correlation ID
   * 9. Validate canonical output, record immutable audit log, return envelope
   */
  public async executeOperation(
    params: ExecuteOperationParams,
  ): Promise<OperationExecutionEnvelope> {
    const startedAt = Date.now();
    const correlationId = getCorrelationId();
    const [domain] = params.operation.split('.');
    if (!domain) {
      throw new IntegrationError({
        code: 'VALIDATION_ERROR',
        message: `Invalid operation format: "${params.operation}" (expected "<domain>.<action>")`,
        retryable: false,
      });
    }

    // Stage 1: Tenant-scoped integration lookup under PostgreSQL RLS
    const integration = await this.db.runInTenantTx(params.tenantId, (tx) =>
      params.integrationId
        ? tx.integration.findFirst({
            where: { id: params.integrationId, tenantId: params.tenantId },
          })
        : tx.integration.findFirst({
            where: {
              tenantId: params.tenantId,
              domain,
              status: IntegrationStatus.ACTIVE,
            },
            orderBy: { createdAt: 'desc' },
          }),
    );

    if (!integration) {
      throw new IntegrationError({
        code: 'RESOURCE_NOT_FOUND',
        message: `No active ${domain} integration configured for tenant`,
        retryable: false,
      });
    }

    if (integration.status !== IntegrationStatus.ACTIVE) {
      throw new IntegrationError({
        code: 'PERMISSION_DENIED',
        message: `Integration is currently ${integration.status}`,
        retryable: false,
      });
    }

    // Stage 2: Resolve adapter
    const adapter = this.adapters.resolve(integration.domain, integration.vendorKey);
    const capabilities = adapter.getCapabilities();
    const capStatus = capabilities[params.operation];

    // Stage 3: Capability discovery & tenant policy gate
    if (!capStatus || !capStatus.supported) {
      const reason = capStatus && !capStatus.supported ? capStatus.reason : 'Operation not registered';
      await this.audit.record({
        tenantId: params.tenantId,
        integrationId: integration.id,
        correlationId,
        operation: params.operation,
        vendorKey: adapter.vendorKey,
        isSimulated: adapter.isSimulated,
        outcome: 'ERROR',
        normalizedErrorCode: 'CAPABILITY_NOT_SUPPORTED',
        latencyMs: Date.now() - startedAt,
        metadata: { reason },
      });
      throw new IntegrationError({
        code: 'CAPABILITY_NOT_SUPPORTED',
        message: `Operation "${params.operation}" is not supported by ${adapter.vendorKey}: ${reason}`,
        retryable: false,
      });
    }

    const enabledCapabilities = Array.isArray(integration.enabledCapabilities)
      ? (integration.enabledCapabilities as string[])
      : [];

    if (integration.readOnlyMode && capStatus.mode === 'write') {
      await this.audit.record({
        tenantId: params.tenantId,
        integrationId: integration.id,
        correlationId,
        operation: params.operation,
        vendorKey: adapter.vendorKey,
        isSimulated: adapter.isSimulated,
        outcome: 'ERROR',
        normalizedErrorCode: 'PERMISSION_DENIED',
        latencyMs: Date.now() - startedAt,
        metadata: { reason: 'read_only_mode_enabled' },
      });
      throw new IntegrationError({
        code: 'PERMISSION_DENIED',
        message: `Write operation "${params.operation}" is blocked because integration is in read-only mode`,
        retryable: false,
      });
    }

    if (!enabledCapabilities.includes(params.operation)) {
      await this.audit.record({
        tenantId: params.tenantId,
        integrationId: integration.id,
        correlationId,
        operation: params.operation,
        vendorKey: adapter.vendorKey,
        isSimulated: adapter.isSimulated,
        outcome: 'ERROR',
        normalizedErrorCode: 'PERMISSION_DENIED',
        latencyMs: Date.now() - startedAt,
        metadata: { reason: 'capability_disabled_for_tenant' },
      });
      throw new IntegrationError({
        code: 'PERMISSION_DENIED',
        message: `Operation "${params.operation}" is not enabled for this tenant`,
        retryable: false,
      });
    }

    // Stage 4: Validate canonical input
    const validatedInput = this.validateOperationInput(params.operation, params.payload);

    // Stage 5: Idempotency guard for write operations
    let claimedIdempotencyId: string | null = null;
    const requestHash = hashRequest(validatedInput);

    if (capStatus.mode === 'write') {
      if (!params.idempotencyKey || params.idempotencyKey.trim().length < 4) {
        throw new IntegrationError({
          code: 'VALIDATION_ERROR',
          message: 'Write operations require an X-Idempotency-Key header (min 4 characters)',
          retryable: false,
        });
      }

      const idemOutcome = await this.acquireIdempotencyLock(
        params.tenantId,
        params.operation,
        params.idempotencyKey.trim(),
        requestHash,
      );

      if (idemOutcome.kind === 'replay') {
        const auditLogId = await this.audit.record({
          tenantId: params.tenantId,
          integrationId: integration.id,
          correlationId,
          operation: params.operation,
          vendorKey: adapter.vendorKey,
          isSimulated: adapter.isSimulated,
          outcome: 'REPLAYED',
          latencyMs: Date.now() - startedAt,
          metadata: { idempotencyKey: params.idempotencyKey.trim() },
        });
        return {
          operation: params.operation,
          vendorKey: adapter.vendorKey,
          isSimulated: adapter.isSimulated,
          correlationId,
          idempotencyReplayed: true,
          auditLogId,
          data: idemOutcome.responseSnapshot,
        };
      }

      claimedIdempotencyId = idemOutcome.recordId;
    }

    try {
      // Stage 6: Outbound rate-limit (vendor-specific sliding window) & circuit breaker
      const rateLimitConfig = this.getVendorRateLimit(adapter.vendorKey);
      await assertRateLimit(
        this.rateLimiter,
        `${adapter.vendorKey}:${integration.id}`,
        rateLimitConfig.limit,
        rateLimitConfig.windowMs,
      );
      this.circuitBreaker.assertAllowed(integration.id);

      // Stage 7: Just-in-time credential decryption in memory
      const credential = await this.vault.decryptActiveCredential(params.tenantId, integration.id);
      const vendorConfig =
        integration.vendorConfig && typeof integration.vendorConfig === 'object'
          ? (integration.vendorConfig as Record<string, unknown>)
          : {};

      // Stage 8: Execute vendor adapter
      const execCtx: ExecutionContext = {
        tenantId: params.tenantId,
        integrationId: integration.id,
        correlationId,
        idempotencyKey: params.idempotencyKey?.trim(),
        timeoutMs: capStatus.mode === 'write' || adapter.vendorKey === 'mews' ? 12_000 : 5_000,
        simulatedFault: adapter.isSimulated ? params.simulatedFault : undefined,
      };

      const rawOutput =
        adapter.domain === 'clinic'
          ? await this.dispatchToClinicAdapter(
              adapter as ClinicOperations,
              params.operation,
              validatedInput,
              credential,
              vendorConfig,
              execCtx,
            )
          : await this.dispatchToHotelAdapter(
              adapter as HotelOperations,
              params.operation,
              validatedInput,
              credential,
              vendorConfig,
              execCtx,
            );

      // Stage 9: Validate canonical output, complete idempotency record, commit audit log
      const normalizedOutput = this.validateOperationOutput(params.operation, rawOutput);
      this.circuitBreaker.recordSuccess(integration.id);

      if (claimedIdempotencyId) {
        await this.db.runInTenantTx(params.tenantId, (tx) =>
          tx.idempotencyKey.update({
            where: { id: claimedIdempotencyId! },
            data: {
              status: IdempotencyStatus.COMPLETED,
              responseSnapshot: normalizedOutput as Prisma.InputJsonValue,
            },
          }),
        );
      }

      const auditLogId = await this.audit.record({
        tenantId: params.tenantId,
        integrationId: integration.id,
        correlationId,
        operation: params.operation,
        vendorKey: adapter.vendorKey,
        isSimulated: adapter.isSimulated,
        outcome: 'SUCCESS',
        latencyMs: Date.now() - startedAt,
        metadata: {
          mode: capStatus.mode,
          ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey.trim() } : {}),
        },
      });

      return {
        operation: params.operation,
        vendorKey: adapter.vendorKey,
        isSimulated: adapter.isSimulated,
        correlationId,
        idempotencyReplayed: false,
        auditLogId,
        data: normalizedOutput,
      };
    } catch (err) {
      const normalized = isIntegrationError(err)
        ? err
        : new IntegrationError({
            code: 'INTERNAL_ERROR',
            message: 'Unexpected integration execution failure',
            retryable: false,
            cause: err,
          });

      if (
        normalized.code === 'UPSTREAM_UNAVAILABLE' ||
        normalized.code === 'UPSTREAM_TIMEOUT'
      ) {
        this.circuitBreaker.recordFailure(integration.id);
      }

      if (claimedIdempotencyId) {
        // Release idempotency lock ONLY for pre-mutation deterministic failures (validation/auth/409).
        // Keep lock on UPSTREAM_TIMEOUT to prevent blind duplicate retries on ambiguous writes.
        if (normalized.code !== 'UPSTREAM_TIMEOUT') {
          await this.db
            .runInTenantTx(params.tenantId, (tx) =>
              tx.idempotencyKey.delete({ where: { id: claimedIdempotencyId! } }),
            )
            .catch(() => undefined);
        } else {
          await this.db
            .runInTenantTx(params.tenantId, (tx) =>
              tx.idempotencyKey.update({
                where: { id: claimedIdempotencyId! },
                data: { status: IdempotencyStatus.FAILED_RETRYABLE },
              }),
            )
            .catch(() => undefined);
        }
      }

      await this.audit.record({
        tenantId: params.tenantId,
        integrationId: integration.id,
        correlationId,
        operation: params.operation,
        vendorKey: adapter.vendorKey,
        isSimulated: adapter.isSimulated,
        outcome: 'ERROR',
        normalizedErrorCode: normalized.code,
        upstreamHttpStatus: normalized.upstreamStatus,
        latencyMs: Date.now() - startedAt,
        metadata: { message: normalized.message },
      });

      throw normalized;
    }
  }

  private getVendorRateLimit(vendorKey: string): { limit: number; windowMs: number } {
    switch (vendorKey) {
      case 'mews':
        // Safety headroom below Mews Connector API's 200 requests / 30s sliding window
        return { limit: 180, windowMs: 30_000 };
      case 'cloudbeds':
        return { limit: 8, windowMs: 1_000 };
      default:
        return { limit: 100, windowMs: 30_000 };
    }
  }

  private async acquireIdempotencyLock(
    tenantId: string,
    operation: string,
    idempotencyKey: string,
    requestHash: string,
  ): Promise<
    | { kind: 'acquired'; recordId: string }
    | { kind: 'replay'; responseSnapshot: unknown }
  > {
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    try {
      const created = await this.db.runInTenantTx(tenantId, (tx) =>
        tx.idempotencyKey.create({
          data: {
            id: randomUUID(),
            tenantId,
            operation,
            idempotencyKey,
            requestHash,
            status: IdempotencyStatus.IN_PROGRESS,
            expiresAt,
          },
        }),
      );
      return { kind: 'acquired', recordId: created.id };
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) {
        throw err;
      }
    }

    // Concurrent or replayed key: poll briefly if another in-flight request is finishing
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const existing = await this.db.runInTenantTx(tenantId, (tx) =>
        tx.idempotencyKey.findFirst({
          where: { tenantId, operation, idempotencyKey },
        }),
      );

      if (!existing) {
        // Prior in-flight request failed cleanly and released lock; retry acquisition once
        const created = await this.db.runInTenantTx(tenantId, (tx) =>
          tx.idempotencyKey.create({
            data: {
              id: randomUUID(),
              tenantId,
              operation,
              idempotencyKey,
              requestHash,
              status: IdempotencyStatus.IN_PROGRESS,
              expiresAt,
            },
          }),
        );
        return { kind: 'acquired', recordId: created.id };
      }

      if (existing.requestHash !== requestHash) {
        throw new IntegrationError({
          code: 'IDEMPOTENCY_CONFLICT',
          message: 'Idempotency key was already used with a different request payload',
          retryable: false,
        });
      }

      if (existing.status === IdempotencyStatus.COMPLETED) {
        return { kind: 'replay', responseSnapshot: existing.responseSnapshot };
      }

      if (existing.status === IdempotencyStatus.FAILED_RETRYABLE) {
        throw new IntegrationError({
          code: 'IDEMPOTENCY_CONFLICT',
          message:
            'Previous write attempt with this idempotency key had an ambiguous timeout outcome; reconcile before retrying',
          retryable: false,
        });
      }

      await sleep(50);
    }

    throw new IntegrationError({
      code: 'IDEMPOTENCY_CONFLICT',
      message: 'Another request with the same idempotency key is still in progress',
      retryable: true,
    });
  }

  private validateOperationInput(operation: string, payload: Record<string, unknown>): unknown {
    const schemaMap: Record<string, z.ZodType> = {
      [HOTEL_OPERATIONS.CHECK_AVAILABILITY]: checkAvailabilityInputSchema,
      [HOTEL_OPERATIONS.GET_ROOM_RATES]: getRoomRatesInputSchema,
      [HOTEL_OPERATIONS.GET_RESERVATION]: getReservationInputSchema,
      [HOTEL_OPERATIONS.CREATE_RESERVATION]: createReservationInputSchema,
      [HOTEL_OPERATIONS.CANCEL_RESERVATION]: cancelReservationInputSchema,
      [CLINIC_OPERATIONS.LIST_SERVICES]: listClinicServicesInputSchema,
      [CLINIC_OPERATIONS.CHECK_APPOINTMENT_SLOTS]: checkAppointmentSlotsInputSchema,
      [CLINIC_OPERATIONS.GET_APPOINTMENT]: getAppointmentInputSchema,
      [CLINIC_OPERATIONS.BOOK_APPOINTMENT]: bookAppointmentInputSchema,
      [CLINIC_OPERATIONS.CANCEL_APPOINTMENT]: cancelAppointmentInputSchema,
    };

    const schema = schemaMap[operation];
    if (!schema) {
      throw new IntegrationError({
        code: 'CAPABILITY_NOT_SUPPORTED',
        message: `Unknown operation "${operation}"`,
        retryable: false,
      });
    }

    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      throw new IntegrationError({
        code: 'VALIDATION_ERROR',
        message: 'Invalid operation payload',
        retryable: false,
        details: {
          issues: parsed.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message,
          })),
        },
      });
    }
    return parsed.data;
  }

  private validateOperationOutput(operation: string, output: unknown): unknown {
    const schemaMap: Record<string, z.ZodType> = {
      [HOTEL_OPERATIONS.CHECK_AVAILABILITY]: availabilityResultSchema,
      [HOTEL_OPERATIONS.GET_ROOM_RATES]: roomRatesResultSchema,
      [HOTEL_OPERATIONS.GET_RESERVATION]: reservationRecordSchema.nullable(),
      [HOTEL_OPERATIONS.CREATE_RESERVATION]: reservationRecordSchema,
      [HOTEL_OPERATIONS.CANCEL_RESERVATION]: cancellationResultSchema,
      [CLINIC_OPERATIONS.LIST_SERVICES]: listClinicServicesOutputSchema,
      [CLINIC_OPERATIONS.CHECK_APPOINTMENT_SLOTS]: checkAppointmentSlotsOutputSchema,
      [CLINIC_OPERATIONS.GET_APPOINTMENT]: clinicAppointmentSchema,
      [CLINIC_OPERATIONS.BOOK_APPOINTMENT]: clinicAppointmentSchema,
      [CLINIC_OPERATIONS.CANCEL_APPOINTMENT]: cancelAppointmentOutputSchema,
    };

    const schema = schemaMap[operation];
    if (!schema) {
      return output;
    }

    const parsed = schema.safeParse(output);
    if (!parsed.success) {
      throw new IntegrationError({
        code: 'SCHEMA_DRIFT_ERROR',
        message: `Adapter output for ${operation} failed canonical contract validation`,
        retryable: false,
      });
    }
    return parsed.data;
  }

  private async dispatchToHotelAdapter(
    adapter: HotelOperations,
    operation: string,
    input: unknown,
    credential: Record<string, unknown>,
    vendorConfig: Record<string, unknown>,
    ctx: ExecutionContext,
  ): Promise<unknown> {
    switch (operation) {
      case HOTEL_OPERATIONS.CHECK_AVAILABILITY:
        return adapter.checkAvailability(input as never, credential, vendorConfig, ctx);
      case HOTEL_OPERATIONS.GET_ROOM_RATES:
        return adapter.getRoomRates(input as never, credential, vendorConfig, ctx);
      case HOTEL_OPERATIONS.GET_RESERVATION:
        return adapter.getReservation(input as never, credential, vendorConfig, ctx);
      case HOTEL_OPERATIONS.CREATE_RESERVATION:
        if (!adapter.createReservation) {
          throw new IntegrationError({
            code: 'CAPABILITY_NOT_SUPPORTED',
            message: `${adapter.vendorKey} does not implement createReservation`,
            retryable: false,
          });
        }
        return adapter.createReservation(input as never, credential, vendorConfig, ctx);
      case HOTEL_OPERATIONS.CANCEL_RESERVATION:
        if (!adapter.cancelReservation) {
          throw new IntegrationError({
            code: 'CAPABILITY_NOT_SUPPORTED',
            message: `${adapter.vendorKey} does not implement cancelReservation`,
            retryable: false,
          });
        }
        return adapter.cancelReservation(input as never, credential, vendorConfig, ctx);
      default:
        throw new IntegrationError({
          code: 'CAPABILITY_NOT_SUPPORTED',
          message: `Unsupported hotel operation: ${operation}`,
          retryable: false,
        });
    }
  }

  private async dispatchToClinicAdapter(
    adapter: ClinicOperations,
    operation: string,
    input: unknown,
    credential: Record<string, unknown>,
    vendorConfig: Record<string, unknown>,
    ctx: ExecutionContext,
  ): Promise<unknown> {
    switch (operation) {
      case CLINIC_OPERATIONS.LIST_SERVICES:
        return adapter.listServices(input as never, credential, vendorConfig, ctx);
      case CLINIC_OPERATIONS.CHECK_APPOINTMENT_SLOTS:
        return adapter.checkAppointmentSlots(input as never, credential, vendorConfig, ctx);
      case CLINIC_OPERATIONS.GET_APPOINTMENT:
        return adapter.getAppointment(input as never, credential, vendorConfig, ctx);
      case CLINIC_OPERATIONS.BOOK_APPOINTMENT:
        return adapter.bookAppointment(input as never, credential, vendorConfig, ctx);
      case CLINIC_OPERATIONS.CANCEL_APPOINTMENT:
        return adapter.cancelAppointment(input as never, credential, vendorConfig, ctx);
      default:
        throw new IntegrationError({
          code: 'CAPABILITY_NOT_SUPPORTED',
          message: `Unsupported clinic operation: ${operation}`,
          retryable: false,
        });
    }
  }
}
