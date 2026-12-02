import {
  HOTEL_OPERATIONS,
  IntegrationError,
  isIntegrationError,
  type AvailabilityResult,
  type CancelReservationInput,
  type CancellationResult,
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
import type { z } from 'zod';
import {
  mewsAgeCategoriesResponseSchema,
  mewsAvailabilityResponseSchema,
  mewsConfigSchema,
  mewsConfigurationResponseSchema,
  mewsCustomerSchema,
  mewsCustomersGetAllResponseSchema,
  mewsGeneralWebhookPayloadSchema,
  mewsRatePricingResponseSchema,
  mewsRatesResponseSchema,
  mewsReservationItemSchema,
  mewsReservationsAddResponseSchema,
  mewsReservationsCancelResponseSchema,
  mewsReservationsGetAllResponseSchema,
  mewsResourceCategoriesResponseSchema,
  mewsServicesResponseSchema,
  mewsCredentialSchema,
  pickLocalizedText,
  type MewsConfig,
  type MewsConfigurationResponse,
  type MewsCredential,
  type MewsCustomer,
  type MewsReservationItem,
} from './mews.schemas.js';
import {
  addDaysToIsoDate,
  computeNights,
  localDateToUtcMidnightIso,
  localDateWithTimeToUtcIso,
  utcIsoToLocalDate,
} from './time-units.js';

interface EnterpriseContext {
  enterpriseId: string;
  enterpriseName: string;
  timeZone: string;
  defaultCurrency: string;
  taxInclusive: boolean;
  serviceId: string;
}

function toMinorUnits(majorAmount: number): number {
  return Math.max(0, Math.round(majorAmount * 100));
}

function mapMewsReservationState(
  state: string,
): 'CONFIRMED' | 'PENDING' | 'CHECKED_IN' | 'CHECKED_OUT' | 'CANCELLED' {
  switch (state) {
    case 'Confirmed':
      return 'CONFIRMED';
    case 'Started':
      return 'CHECKED_IN';
    case 'Processed':
      return 'CHECKED_OUT';
    case 'Canceled':
    case 'Cancelled':
      return 'CANCELLED';
    default:
      return 'PENDING';
  }
}

/**
 * First real production-track Hotel PMS adapter: Mews Connector API v1.
 * Explicitly declares `isSimulated = false`.
 */
export class MewsHotelAdapter implements HotelOperations<MewsCredential, MewsConfig> {
  public readonly vendorKey = 'mews';
  public readonly domain = 'hotel' as const;
  public readonly isSimulated = false as const;
  public readonly apiVersion = 'connector-v1';

  constructor(private readonly httpClient: VendorHttpClient = new VendorHttpClient()) {}

  public getCapabilities(): CapabilityMap {
    return {
      [HOTEL_OPERATIONS.CHECK_AVAILABILITY]: {
        supported: true,
        mode: 'read',
        idempotent: true,
        notes: 'Mews services/getAvailability/2024-01-22 + resourceCategories/getAll + rates/getPricing',
      },
      [HOTEL_OPERATIONS.GET_ROOM_RATES]: {
        supported: true,
        mode: 'read',
        idempotent: true,
        notes: 'Mews rates/getAll + rates/getPricing (Gross/Net tax aware)',
      },
      [HOTEL_OPERATIONS.GET_RESERVATION]: {
        supported: true,
        mode: 'read',
        idempotent: true,
        notes: 'Mews reservations/getAll/2023-06-06 + customers/getAll',
      },
      [HOTEL_OPERATIONS.CREATE_RESERVATION]: {
        supported: true,
        mode: 'write',
        idempotent: true,
        notes: 'Mews customers/getAll|add + reservations/add (requires write mode & X-Idempotency-Key)',
      },
      [HOTEL_OPERATIONS.CANCEL_RESERVATION]: {
        supported: true,
        mode: 'write',
        idempotent: true,
        notes: 'Mews reservations/cancel (requires write mode & X-Idempotency-Key)',
      },
    };
  }

  public async validateCredentials(
    rawCredential: MewsCredential,
    rawConfig: MewsConfig,
    ctx: ExecutionContext,
  ): Promise<HealthCheckResult> {
    return this.healthCheck(rawCredential, rawConfig, ctx);
  }

  public async healthCheck(
    rawCredential: MewsCredential,
    rawConfig: MewsConfig,
    ctx: ExecutionContext,
  ): Promise<HealthCheckResult> {
    const startedAt = Date.now();
    const { cred, cfg } = this.parseCredAndConfig(rawCredential, rawConfig);

    try {
      const res = await this.mewsPost(
        'configuration/get',
        {},
        mewsConfigurationResponseSchema,
        cred,
        cfg,
        ctx,
        'read',
        0,
      );

      return {
        healthy: true,
        latencyMs: Date.now() - startedAt,
        checkedAt: new Date().toISOString(),
        details: `Connected to Mews Enterprise "${res.Enterprise.Name}" (${res.Enterprise.TimeZoneIdentifier}, ${res.Enterprise.Pricing} pricing)`,
      };
    } catch (err) {
      return {
        healthy: false,
        latencyMs: Date.now() - startedAt,
        checkedAt: new Date().toISOString(),
        errorCode: isIntegrationError(err) ? err.code : 'UPSTREAM_UNAVAILABLE',
        details: isIntegrationError(err) ? err.message : 'Mews health check failed',
      };
    }
  }

  public async checkAvailability(
    input: CheckAvailabilityInput,
    rawCredential: MewsCredential,
    rawConfig: MewsConfig,
    ctx: ExecutionContext,
  ): Promise<AvailabilityResult> {
    const { cred, cfg } = this.parseCredAndConfig(rawCredential, rawConfig);
    const ent = await this.resolveEnterpriseContext(cred, cfg, ctx);

    const nights = computeNights(input.checkInDate, input.checkOutDate);
    const lastNightDate = addDaysToIsoDate(input.checkOutDate, -1);
    const firstUnitUtc = localDateToUtcMidnightIso(input.checkInDate, ent.timeZone);
    const lastUnitUtc = localDateToUtcMidnightIso(lastNightDate, ent.timeZone);

    const [categoriesRes, availabilityRes, ratesRes] = await Promise.all([
      this.mewsPost(
        'resourceCategories/getAll',
        {
          ServiceIds: [ent.serviceId],
          ActivityStates: ['Active'],
          Limitation: { Count: 100 },
        },
        mewsResourceCategoriesResponseSchema,
        cred,
        cfg,
        ctx,
        'read',
      ),
      this.mewsPost(
        'services/getAvailability/2024-01-22',
        {
          ServiceId: ent.serviceId,
          FirstTimeUnitStartUtc: firstUnitUtc,
          LastTimeUnitStartUtc: lastUnitUtc,
          Metrics: [
            'UsableResources',
            'ActiveResources',
            'OutOfOrderBlocks',
            'ConfirmedReservations',
            'OptionalReservations',
            'AllocatedBlockAvailability',
          ],
        },
        mewsAvailabilityResponseSchema,
        cred,
        cfg,
        ctx,
        'read',
      ),
      this.mewsPost(
        'rates/getAll',
        {
          ServiceIds: [ent.serviceId],
          ActivityStates: ['Active'],
          Limitation: { Count: 1000 },
        },
        mewsRatesResponseSchema,
        cred,
        cfg,
        ctx,
        'read',
      ),
    ]);

    const selectedRate = this.pickDefaultRate(ratesRes.Rates, cfg.defaultRateId);
    const pricingRes = selectedRate
      ? await this.mewsPost(
          'rates/getPricing',
          {
            RateId: selectedRate.Id,
            FirstTimeUnitStartUtc: firstUnitUtc,
            LastTimeUnitStartUtc: lastUnitUtc,
          },
          mewsRatePricingResponseSchema,
          cred,
          cfg,
          ctx,
          'read',
        )
      : null;

    const categoryMap = new Map(categoriesRes.ResourceCategories.map((c) => [c.Id, c]));
    const categoryPriceMap = new Map(
      (pricingRes?.CategoryPrices ?? []).map((cp) => [cp.CategoryId, cp.AmountPrices]),
    );
    const currency = pricingRes?.Currency ?? ent.defaultCurrency;
    const totalGuests = input.adults + input.children;

    const rooms = availabilityRes.ResourceCategoryAvailabilities.flatMap((avail) => {
      const cat = categoryMap.get(avail.ResourceCategoryId);
      if (!cat || !cat.IsActive) {
        return [];
      }
      if (input.roomTypeId && cat.Id !== input.roomTypeId) {
        return [];
      }
      const maxOccupancy = Math.max(1, cat.Capacity + cat.ExtraCapacity);
      if (maxOccupancy < totalGuests) {
        return [];
      }

      const unitCount = Math.max(
        avail.Metrics.UsableResources.length,
        availabilityRes.TimeUnitStartsUtc.length,
      );
      let minAvailable = Number.POSITIVE_INFINITY;
      for (let i = 0; i < unitCount; i += 1) {
        const usable = avail.Metrics.UsableResources[i] ?? 0;
        const outOfOrder = avail.Metrics.OutOfOrderBlocks[i] ?? 0;
        const confirmed = avail.Metrics.ConfirmedReservations[i] ?? 0;
        const optional = avail.Metrics.OptionalReservations[i] ?? 0;
        const block = avail.Metrics.AllocatedBlockAvailability[i] ?? 0;
        const remaining = Math.max(0, usable - outOfOrder - confirmed - optional - block);
        minAvailable = Math.min(minAvailable, remaining);
      }
      const availableCount = Number.isFinite(minAvailable) ? minAvailable : 0;

      const priceSeries =
        categoryPriceMap.get(cat.Id) ?? pricingRes?.BaseAmountPrices ?? [];
      const totalMajor = priceSeries.reduce(
        (sum, p) => sum + (ent.taxInclusive ? p.GrossValue : p.NetValue),
        0,
      );
      const totalMinorUnits = toMinorUnits(totalMajor);
      const nightlyRateMinorUnits = Math.round(totalMinorUnits / nights);

      return [
        {
          roomTypeId: cat.Id,
          name: pickLocalizedText(cat.Names, pickLocalizedText(cat.ShortNames, cat.Id)),
          description: pickLocalizedText(cat.Descriptions, '') || undefined,
          availableCount,
          maxOccupancy,
          nightlyRateMinorUnits,
          totalMinorUnits,
          currency,
          taxInclusive: ent.taxInclusive,
        },
      ];
    });

    return {
      checkInDate: input.checkInDate,
      checkOutDate: input.checkOutDate,
      nights,
      rooms,
      sourceTimestamp: new Date().toISOString(),
    };
  }

  public async getRoomRates(
    input: GetRoomRatesInput,
    rawCredential: MewsCredential,
    rawConfig: MewsConfig,
    ctx: ExecutionContext,
  ): Promise<RoomRatesResult> {
    const { cred, cfg } = this.parseCredAndConfig(rawCredential, rawConfig);
    const ent = await this.resolveEnterpriseContext(cred, cfg, ctx);

    const lastNightDate = addDaysToIsoDate(input.checkOutDate, -1);
    const firstUnitUtc = localDateToUtcMidnightIso(input.checkInDate, ent.timeZone);
    const lastUnitUtc = localDateToUtcMidnightIso(lastNightDate, ent.timeZone);

    const [categoriesRes, ratesRes] = await Promise.all([
      this.mewsPost(
        'resourceCategories/getAll',
        {
          ServiceIds: [ent.serviceId],
          ActivityStates: ['Active'],
          Limitation: { Count: 100 },
        },
        mewsResourceCategoriesResponseSchema,
        cred,
        cfg,
        ctx,
        'read',
      ),
      this.mewsPost(
        'rates/getAll',
        {
          ServiceIds: [ent.serviceId],
          ActivityStates: ['Active'],
          Limitation: { Count: 1000 },
        },
        mewsRatesResponseSchema,
        cred,
        cfg,
        ctx,
        'read',
      ),
    ]);

    const activeCategories = categoriesRes.ResourceCategories.filter(
      (c) => c.IsActive && (!input.roomTypeId || c.Id === input.roomTypeId),
    );

    let candidateRates = ratesRes.Rates.filter(
      (r) => r.IsActive && r.IsEnabled && r.Type !== 'AvailabilityBlock',
    );
    if (input.ratePlanId) {
      candidateRates = candidateRates.filter((r) => r.Id === input.ratePlanId);
    } else if (cfg.defaultRateId) {
      const def = candidateRates.find((r) => r.Id === cfg.defaultRateId);
      candidateRates = def ? [def] : candidateRates.slice(0, 3);
    } else {
      // Cap fan-out to protect Mews' 200 req/30s sliding-window quota
      const preferred = candidateRates.filter((r) => r.IsDefault || r.IsPublic);
      candidateRates = (preferred.length > 0 ? preferred : candidateRates).slice(0, 3);
    }

    const pricingResults = await Promise.all(
      candidateRates.map(async (rate) => ({
        rate,
        pricing: await this.mewsPost(
          'rates/getPricing',
          {
            RateId: rate.Id,
            FirstTimeUnitStartUtc: firstUnitUtc,
            LastTimeUnitStartUtc: lastUnitUtc,
          },
          mewsRatePricingResponseSchema,
          cred,
          cfg,
          ctx,
          'read',
        ),
      })),
    );

    const quotes: RoomRatesResult['quotes'] = [];
    for (const { rate, pricing } of pricingResults) {
      const categoryPriceMap = new Map(
        pricing.CategoryPrices.map((cp) => [cp.CategoryId, cp.AmountPrices]),
      );
      const ratePlanName =
        rate.Name?.trim() || pickLocalizedText(rate.Names, rate.Id);

      for (const cat of activeCategories) {
        const series = categoryPriceMap.get(cat.Id) ?? pricing.BaseAmountPrices;
        if (series.length === 0) {
          continue;
        }
        const nightlyBreakdown = series.map((price, idx) => {
          const utcStart = pricing.TimeUnitStartsUtc[idx];
          const localDate = utcStart
            ? utcIsoToLocalDate(utcStart, ent.timeZone)
            : addDaysToIsoDate(input.checkInDate, idx);
          return {
            date: localDate,
            amountMinorUnits: toMinorUnits(ent.taxInclusive ? price.GrossValue : price.NetValue),
          };
        });

        const totalMinorUnits = nightlyBreakdown.reduce((s, n) => s + n.amountMinorUnits, 0);
        quotes.push({
          roomTypeId: cat.Id,
          roomTypeName: pickLocalizedText(cat.Names, pickLocalizedText(cat.ShortNames, cat.Id)),
          ratePlanId: rate.Id,
          ratePlanName,
          nightlyBreakdown,
          totalMinorUnits,
          currency: pricing.Currency,
          taxInclusive: ent.taxInclusive,
        });
      }
    }

    return {
      checkInDate: input.checkInDate,
      checkOutDate: input.checkOutDate,
      quotes,
      sourceTimestamp: new Date().toISOString(),
    };
  }

  public async getReservation(
    input: GetReservationInput,
    rawCredential: MewsCredential,
    rawConfig: MewsConfig,
    ctx: ExecutionContext,
  ): Promise<ReservationRecord | null> {
    const { cred, cfg } = this.parseCredAndConfig(rawCredential, rawConfig);
    const ent = await this.resolveEnterpriseContext(cred, cfg, ctx);

    let reservation: MewsReservationItem | undefined;
    let matchedCustomer: MewsCustomer | undefined;

    if (input.confirmationNumber) {
      const res = await this.mewsPost(
        'reservations/getAll/2023-06-06',
        {
          ServiceIds: [ent.serviceId],
          Numbers: [input.confirmationNumber],
          Limitation: { Count: 5 },
        },
        mewsReservationsGetAllResponseSchema,
        cred,
        cfg,
        ctx,
        'read',
      );
      reservation = res.Reservations[0];
    } else if (input.guestEmail) {
      const custRes = await this.mewsPost(
        'customers/getAll',
        {
          Emails: [input.guestEmail],
          Limitation: { Count: 5 },
        },
        mewsCustomersGetAllResponseSchema,
        cred,
        cfg,
        ctx,
        'read',
      );
      matchedCustomer = custRes.Customers[0];
      if (!matchedCustomer) {
        return null;
      }

      const res = await this.mewsPost(
        'reservations/getAll/2023-06-06',
        {
          ServiceIds: [ent.serviceId],
          AccountIds: [matchedCustomer.Id],
          Limitation: { Count: 20 },
        },
        mewsReservationsGetAllResponseSchema,
        cred,
        cfg,
        ctx,
        'read',
      );

      reservation = input.checkInDate
        ? res.Reservations.find((r) => {
            const start = r.ScheduledStartUtc ?? r.StartUtc;
            return start ? utcIsoToLocalDate(start, ent.timeZone) === input.checkInDate : false;
          })
        : res.Reservations[0];
    }

    if (!reservation) {
      return null;
    }

    return this.hydrateReservationRecord(reservation, matchedCustomer, ent, cred, cfg, ctx);
  }

  /**
   * Authoritative fetch by Mews Reservation UUID — used by webhook workers after receiving
   * lightweight `ServiceOrderUpdated` notifications (never trusting webhook body alone).
   */
  public async getReservationById(
    reservationId: string,
    rawCredential: MewsCredential,
    rawConfig: MewsConfig,
    ctx: ExecutionContext,
  ): Promise<ReservationRecord | null> {
    const { cred, cfg } = this.parseCredAndConfig(rawCredential, rawConfig);
    const ent = await this.resolveEnterpriseContext(cred, cfg, ctx);

    const res = await this.mewsPost(
      'reservations/getAll/2023-06-06',
      {
        ReservationIds: [reservationId],
        Limitation: { Count: 1 },
      },
      mewsReservationsGetAllResponseSchema,
      cred,
      cfg,
      ctx,
      'read',
    );

    const reservation = res.Reservations[0];
    if (!reservation) {
      return null;
    }

    return this.hydrateReservationRecord(reservation, undefined, ent, cred, cfg, ctx);
  }

  public async createReservation(
    input: CreateReservationInput,
    rawCredential: MewsCredential,
    rawConfig: MewsConfig,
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
    const ent = await this.resolveEnterpriseContext(cred, cfg, ctx);

    // 1. Reuse existing customer profile by email before calling customers/add
    const existingCusts = await this.mewsPost(
      'customers/getAll',
      {
        Emails: [input.guest.email],
        Limitation: { Count: 5 },
      },
      mewsCustomersGetAllResponseSchema,
      cred,
      cfg,
      ctx,
      'read',
    );

    let customer = existingCusts.Customers[0];
    if (!customer) {
      customer = await this.mewsPost(
        'customers/add',
        {
          FirstName: input.guest.firstName,
          LastName: input.guest.lastName,
          Email: input.guest.email,
          ...(input.guest.phone ? { Phone: input.guest.phone } : {}),
          OverwriteExisting: true,
        },
        mewsCustomerSchema,
        cred,
        cfg,
        ctx,
        'write',
      );
    }

    // 2. Resolve age categories and rate
    const [agesRes, ratesRes] = await Promise.all([
      this.mewsPost(
        'ageCategories/getAll',
        { ServiceIds: [ent.serviceId], Limitation: { Count: 20 } },
        mewsAgeCategoriesResponseSchema,
        cred,
        cfg,
        ctx,
        'read',
      ),
      this.mewsPost(
        'rates/getAll',
        {
          ServiceIds: [ent.serviceId],
          ActivityStates: ['Active'],
          Limitation: { Count: 1000 },
        },
        mewsRatesResponseSchema,
        cred,
        cfg,
        ctx,
        'read',
      ),
    ]);

    const adultAgeCat =
      agesRes.AgeCategories.find((a) => a.IsActive && a.Classification === 'Adult') ??
      agesRes.AgeCategories.find((a) => a.IsActive);
    const childAgeCat = agesRes.AgeCategories.find(
      (a) => a.IsActive && a.Classification === 'Child',
    );

    if (!adultAgeCat) {
      throw new IntegrationError({
        code: 'VALIDATION_ERROR',
        message: 'Mews enterprise has no active adult AgeCategory configured',
        retryable: false,
      });
    }

    const chosenRate =
      (input.ratePlanId ? ratesRes.Rates.find((r) => r.Id === input.ratePlanId) : undefined) ??
      this.pickDefaultRate(ratesRes.Rates, cfg.defaultRateId);

    if (!chosenRate) {
      throw new IntegrationError({
        code: 'VALIDATION_ERROR',
        message: 'No active Mews rate plan available for reservation creation',
        retryable: false,
      });
    }

    const personCounts = [
      { AgeCategoryId: adultAgeCat.Id, Count: input.adults },
      ...(input.children > 0 && childAgeCat
        ? [{ AgeCategoryId: childAgeCat.Id, Count: input.children }]
        : []),
    ];

    // Mews reservations/add aligns StartUtc/EndUtc to check-in (15:00) and check-out (11:00) local time
    const startUtc = localDateWithTimeToUtcIso(input.checkInDate, ent.timeZone, 15, 0);
    const endUtc = localDateWithTimeToUtcIso(input.checkOutDate, ent.timeZone, 11, 0);
    const noteLines = [
      input.specialRequests,
      `[nexus-idempotency:${ctx.idempotencyKey}]`,
    ].filter(Boolean);

    // 3. Submit reservation via Mews reservations/add
    const addedRes = await this.mewsPost(
      'reservations/add',
      {
        ServiceId: ent.serviceId,
        SendConfirmationEmail: false,
        Reservations: [
          {
            Identifier: ctx.idempotencyKey,
            State: 'Confirmed',
            StartUtc: startUtc,
            EndUtc: endUtc,
            CustomerId: customer.Id,
            RequestedCategoryId: input.roomTypeId,
            RateId: chosenRate.Id,
            PersonCounts: personCounts,
            Notes: noteLines.join(' | '),
          },
        ],
      },
      mewsReservationsAddResponseSchema,
      cred,
      cfg,
      ctx,
      'write',
    );

    const added = addedRes.Reservations[0]?.Reservation;
    if (!added) {
      throw new IntegrationError({
        code: 'SCHEMA_DRIFT_ERROR',
        message: 'Mews reservations/add returned an empty Reservations array',
        retryable: false,
      });
    }

    return this.hydrateReservationRecord(added, customer, ent, cred, cfg, ctx);
  }

  public async cancelReservation(
    input: CancelReservationInput,
    rawCredential: MewsCredential,
    rawConfig: MewsConfig,
    ctx: ExecutionContext,
  ): Promise<CancellationResult> {
    if (!ctx.idempotencyKey) {
      throw new IntegrationError({
        code: 'VALIDATION_ERROR',
        message: 'cancelReservation requires an idempotencyKey in ExecutionContext',
        retryable: false,
      });
    }

    const { cred, cfg } = this.parseCredAndConfig(rawCredential, rawConfig);

    await this.mewsPost(
      'reservations/cancel',
      {
        ReservationIds: [input.reservationId],
        PostCancellationFee: false,
        SendEmail: false,
        Notes: input.reason,
      },
      mewsReservationsCancelResponseSchema,
      cred,
      cfg,
      ctx,
      'write',
    );

    return {
      reservationId: input.reservationId,
      status: 'CANCELLED',
      cancelledAt: new Date().toISOString(),
    };
  }

  /**
   * Extracts lightweight reservation/service-order IDs from a Mews General Webhook payload
   * so workers can perform an authoritative API re-fetch.
   */
  public static extractWebhookReservationIds(payload: unknown): string[] {
    const parsed = mewsGeneralWebhookPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      return [];
    }
    const ids = new Set<string>();
    for (const event of parsed.data.Events) {
      const eventKind = event.Discriminator ?? event.Type ?? '';
      if (eventKind === 'ServiceOrderUpdated' || eventKind === 'ReservationUpdated') {
        const id = event.Value?.ServiceOrderId ?? event.Value?.Id;
        if (id) {
          ids.add(id);
        }
      }
    }
    return Array.from(ids);
  }

  private async hydrateReservationRecord(
    item: MewsReservationItem,
    existingCustomer: MewsCustomer | undefined,
    ent: EnterpriseContext,
    cred: MewsCredential,
    cfg: MewsConfig,
    ctx: ExecutionContext,
  ): Promise<ReservationRecord> {
    const accountId = item.AccountId ?? item.CustomerId ?? undefined;
    const [customer, categoriesRes, agesRes] = await Promise.all([
      existingCustomer
        ? Promise.resolve(existingCustomer)
        : accountId
          ? this.mewsPost(
              'customers/getAll',
              { CustomerIds: [accountId], Limitation: { Count: 1 } },
              mewsCustomersGetAllResponseSchema,
              cred,
              cfg,
              ctx,
              'read',
            ).then((r) => r.Customers[0])
          : Promise.resolve(undefined),
      this.mewsPost(
        'resourceCategories/getAll',
        { ServiceIds: [item.ServiceId], Limitation: { Count: 100 } },
        mewsResourceCategoriesResponseSchema,
        cred,
        cfg,
        ctx,
        'read',
      ),
      this.mewsPost(
        'ageCategories/getAll',
        { ServiceIds: [item.ServiceId], Limitation: { Count: 20 } },
        mewsAgeCategoriesResponseSchema,
        cred,
        cfg,
        ctx,
        'read',
      ),
    ]);

    const categoryId = item.RequestedResourceCategoryId ?? item.RequestedCategoryId ?? 'unknown';
    const category = categoriesRes.ResourceCategories.find((c) => c.Id === categoryId);
    const roomTypeName = category
      ? pickLocalizedText(category.Names, pickLocalizedText(category.ShortNames, categoryId))
      : categoryId;

    const ageClassMap = new Map(agesRes.AgeCategories.map((a) => [a.Id, a.Classification]));
    let adults = 0;
    let children = 0;
    for (const pc of item.PersonCounts) {
      if (ageClassMap.get(pc.AgeCategoryId) === 'Child') {
        children += pc.Count;
      } else {
        adults += pc.Count;
      }
    }
    if (adults === 0) {
      adults = 1;
    }

    const startUtc = item.ScheduledStartUtc ?? item.StartUtc ?? item.CreatedUtc;
    const endUtc = item.ScheduledEndUtc ?? item.EndUtc ?? item.CreatedUtc;
    const checkInDate = utcIsoToLocalDate(startUtc, ent.timeZone);
    const checkOutDate = utcIsoToLocalDate(endUtc, ent.timeZone);

    // Fetch authoritative rate price if rateId is present
    let totalMinorUnits = 0;
    let currency = ent.defaultCurrency;
    if (item.RateId && checkOutDate > checkInDate) {
      try {
        const lastNightDate = addDaysToIsoDate(checkOutDate, -1);
        const pricing = await this.mewsPost(
          'rates/getPricing',
          {
            RateId: item.RateId,
            FirstTimeUnitStartUtc: localDateToUtcMidnightIso(checkInDate, ent.timeZone),
            LastTimeUnitStartUtc: localDateToUtcMidnightIso(lastNightDate, ent.timeZone),
          },
          mewsRatePricingResponseSchema,
          cred,
          cfg,
          ctx,
          'read',
        );
        currency = pricing.Currency;
        const catPrices =
          pricing.CategoryPrices.find((cp) => cp.CategoryId === categoryId)?.AmountPrices ??
          pricing.BaseAmountPrices;
        const totalMajor = catPrices.reduce(
          (sum, p) => sum + (ent.taxInclusive ? p.GrossValue : p.NetValue),
          0,
        );
        totalMinorUnits = toMinorUnits(totalMajor);
      } catch {
        // Rate pricing lookup is best-effort during hydration so lookup doesn't fail on archived rates
      }
    }

    return {
      reservationId: item.Id,
      confirmationNumber: item.Number,
      status: mapMewsReservationState(item.State),
      roomTypeId: categoryId,
      roomTypeName,
      checkInDate,
      checkOutDate,
      adults,
      children,
      totalMinorUnits,
      currency,
      taxInclusive: ent.taxInclusive,
      guest: {
        firstName: customer?.FirstName?.trim() || 'Guest',
        lastName: customer?.LastName?.trim() || 'Unknown',
        email: customer?.Email?.trim() || 'unknown@guest.invalid',
        ...(customer?.Phone?.trim() ? { phone: customer.Phone.trim() } : {}),
      },
      ...(item.Notes?.trim() ? { specialRequests: item.Notes.trim() } : {}),
      createdAt: item.CreatedUtc,
    };
  }

  private async resolveEnterpriseContext(
    cred: MewsCredential,
    cfg: MewsConfig,
    ctx: ExecutionContext,
  ): Promise<EnterpriseContext> {
    const configRes: MewsConfigurationResponse = await this.mewsPost(
      'configuration/get',
      {},
      mewsConfigurationResponseSchema,
      cred,
      cfg,
      ctx,
      'read',
    );

    const defaultCurrency =
      configRes.Enterprise.Currencies.find((c) => c.IsDefault)?.Currency ??
      configRes.Enterprise.Currencies[0]?.Currency ??
      'EUR';

    let serviceId = cfg.serviceId;
    if (!serviceId) {
      const servicesRes = await this.mewsPost(
        'services/getAll',
        { Limitation: { Count: 50 } },
        mewsServicesResponseSchema,
        cred,
        cfg,
        ctx,
        'read',
      );
      const bookable = servicesRes.Services.find(
        (s) => s.IsActive && s.Data?.Discriminator === 'Bookable',
      );
      if (!bookable) {
        throw new IntegrationError({
          code: 'VALIDATION_ERROR',
          message: 'No active Bookable service found in Mews enterprise',
          retryable: false,
        });
      }
      serviceId = bookable.Id;
    }

    return {
      enterpriseId: configRes.Enterprise.Id,
      enterpriseName: configRes.Enterprise.Name,
      timeZone: configRes.Enterprise.TimeZoneIdentifier,
      defaultCurrency,
      taxInclusive: configRes.Enterprise.Pricing === 'Gross',
      serviceId,
    };
  }

  private pickDefaultRate<
    T extends {
      Id: string;
      IsActive: boolean;
      IsEnabled: boolean;
      IsPublic?: boolean;
      IsDefault?: boolean;
      Type?: string;
    },
  >(rates: T[], preferredRateId?: string): T | undefined {
    const bookable = rates.filter(
      (r) => r.IsActive && r.IsEnabled && r.Type !== 'AvailabilityBlock',
    );
    if (preferredRateId) {
      const explicit = bookable.find((r) => r.Id === preferredRateId);
      if (explicit) return explicit;
    }
    return (
      bookable.find((r) => r.IsDefault && r.IsPublic) ??
      bookable.find((r) => r.IsDefault) ??
      bookable.find((r) => r.IsPublic) ??
      bookable[0]
    );
  }

  private parseCredAndConfig(
    rawCredential: unknown,
    rawConfig: unknown,
  ): { cred: MewsCredential; cfg: MewsConfig } {
    const credParsed = mewsCredentialSchema.safeParse(rawCredential);
    if (!credParsed.success) {
      throw new IntegrationError({
        code: 'AUTH_INVALID_CREDENTIALS',
        message: 'Mews credential requires valid clientToken and accessToken',
        retryable: false,
      });
    }
    const cfgParsed = mewsConfigSchema.safeParse(rawConfig ?? {});
    if (!cfgParsed.success) {
      throw new IntegrationError({
        code: 'VALIDATION_ERROR',
        message: 'Invalid Mews vendorConfig',
        retryable: false,
      });
    }
    return { cred: credParsed.data, cfg: cfgParsed.data };
  }

  private async mewsPost<TSchema extends z.ZodType>(
    endpoint: string,
    payload: Record<string, unknown>,
    responseSchema: TSchema,
    cred: MewsCredential,
    cfg: MewsConfig,
    ctx: ExecutionContext,
    operationMode: 'read' | 'write',
    maxRetries?: number,
  ): Promise<z.infer<TSchema>> {
    const base = cfg.baseUrl.replace(/\/+$/, '');
    const res = await this.httpClient.request({
      url: `${base}/api/connector/v1/${endpoint}`,
      method: 'POST',
      body: {
        ClientToken: cred.clientToken,
        AccessToken: cred.accessToken,
        Client: cfg.clientName,
        ...(cfg.enterpriseId ? { EnterpriseId: cfg.enterpriseId } : {}),
        ...payload,
      },
      responseSchema,
      correlationId: ctx.correlationId,
      timeoutMs: ctx.timeoutMs,
      operationMode,
      idempotencyKey: ctx.idempotencyKey,
      maxRetries,
      signal: ctx.signal,
    });
    return res.data;
  }
}

export { mewsReservationItemSchema };
