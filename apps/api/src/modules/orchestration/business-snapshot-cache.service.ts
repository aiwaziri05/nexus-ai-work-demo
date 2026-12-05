import { Injectable, Logger } from '@nestjs/common';
import { CLINIC_OPERATIONS, HOTEL_OPERATIONS } from '@nexus/contracts';
import { GatewayService } from '../gateway/gateway.service.js';

export interface BusinessSnapshotEntry {
  tenantId: string;
  integrationId: string;
  domain: string;
  fetchedAt: string;
  expiresAtMs: number;
  summaryText: string;
}

/**
 * Short-TTL Verified Business Catalog Snapshot Cache (strictly per tenant + integration).
 *
 * Architectural Rule (Source of Truth + Zero Hallucination):
 * - Caches ONLY semi-static catalog/rate/service facts fetched directly from the customer's
 *   real external system via `GatewayService`, stamped with `fetchedAt`.
 * - NEVER caches live future-date availability, existing reservation/appointment lookups, or writes.
 * - Pre-warmed asynchronously during `startSession()` (while the greeting plays) so catalog
 *   questions ("What rooms/rates do you have?", "What dental treatments & HMOs do you accept?")
 *   answer in 1 streaming LLM turn (~700ms) with ZERO extra tool round-trips.
 */
@Injectable()
export class BusinessSnapshotCacheService {
  private readonly logger = new Logger(BusinessSnapshotCacheService.name);
  private readonly cache = new Map<string, BusinessSnapshotEntry>();
  private readonly inFlight = new Map<string, Promise<BusinessSnapshotEntry | null>>();
  private readonly ttlMs = 90_000;

  constructor(private readonly gateway: GatewayService) {}

  private key(tenantId: string, integrationId: string): string {
    return `${tenantId}:${integrationId}`;
  }

  public getFresh(tenantId: string, integrationId: string): BusinessSnapshotEntry | null {
    const entry = this.cache.get(this.key(tenantId, integrationId));
    if (!entry) {
      return null;
    }
    if (Date.now() >= entry.expiresAtMs) {
      this.cache.delete(this.key(tenantId, integrationId));
      return null;
    }
    return entry;
  }

  public invalidate(tenantId: string, integrationId?: string): void {
    if (integrationId) {
      this.cache.delete(this.key(tenantId, integrationId));
      return;
    }
    for (const k of this.cache.keys()) {
      if (k.startsWith(`${tenantId}:`)) {
        this.cache.delete(k);
      }
    }
  }

  /**
   * Fire-and-forget warm-up called during `startSession()`.
   * Runs concurrently with the voice greeting so the first user turn already has verified catalog facts.
   */
  public warmInBackground(params: {
    tenantId: string;
    integrationId: string;
    domain: string;
    enabledCapabilities: string[];
  }): void {
    if (this.getFresh(params.tenantId, params.integrationId)) {
      return;
    }
    void this.fetchAndStore(params).catch((err) => {
      this.logger.debug(
        `Background snapshot warm-up skipped for tenant ${params.tenantId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    });
  }

  public async getOrWarm(params: {
    tenantId: string;
    integrationId: string;
    domain: string;
    enabledCapabilities: string[];
    waitMs?: number;
  }): Promise<BusinessSnapshotEntry | null> {
    const fresh = this.getFresh(params.tenantId, params.integrationId);
    if (fresh) {
      return fresh;
    }

    const k = this.key(params.tenantId, params.integrationId);
    const pending = this.inFlight.get(k) ?? this.fetchAndStore(params);
    const waitMs = params.waitMs ?? 1_200;

    try {
      return await Promise.race([
        pending,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), waitMs)),
      ]);
    } catch {
      return null;
    }
  }

  private async fetchAndStore(params: {
    tenantId: string;
    integrationId: string;
    domain: string;
    enabledCapabilities: string[];
  }): Promise<BusinessSnapshotEntry | null> {
    const k = this.key(params.tenantId, params.integrationId);
    const existing = this.inFlight.get(k);
    if (existing) {
      return existing;
    }

    const job = (async (): Promise<BusinessSnapshotEntry | null> => {
      try {
        const fetchedAt = new Date().toISOString();
        let summaryText: string | null = null;

        if (
          params.domain === 'clinic' &&
          params.enabledCapabilities.includes(CLINIC_OPERATIONS.LIST_SERVICES)
        ) {
          const res = await this.gateway.executeOperation({
            tenantId: params.tenantId,
            integrationId: params.integrationId,
            operation: CLINIC_OPERATIONS.LIST_SERVICES,
            payload: {},
          });
          summaryText = this.formatClinicSnapshot(res.data as Record<string, unknown>, fetchedAt);
        } else if (
          params.domain === 'hotel' &&
          params.enabledCapabilities.includes(HOTEL_OPERATIONS.GET_ROOM_RATES)
        ) {
          const checkInDate = new Date().toISOString().slice(0, 10);
          const checkOutDate = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
          const res = await this.gateway.executeOperation({
            tenantId: params.tenantId,
            integrationId: params.integrationId,
            operation: HOTEL_OPERATIONS.GET_ROOM_RATES,
            payload: { checkInDate, checkOutDate },
          });
          summaryText = this.formatHotelSnapshot(
            res.data as Record<string, unknown>,
            fetchedAt,
            checkInDate,
            checkOutDate,
          );
        }

        if (!summaryText) {
          return null;
        }

        const entry: BusinessSnapshotEntry = {
          tenantId: params.tenantId,
          integrationId: params.integrationId,
          domain: params.domain,
          fetchedAt,
          expiresAtMs: Date.now() + this.ttlMs,
          summaryText,
        };
        this.cache.set(k, entry);
        return entry;
      } catch (err) {
        this.logger.debug(
          `Snapshot fetch failed for ${params.domain}/${params.tenantId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return null;
      } finally {
        this.inFlight.delete(k);
      }
    })();

    this.inFlight.set(k, job);
    return job;
  }

  private formatHotelSnapshot(
    data: Record<string, unknown>,
    fetchedAt: string,
    checkIn: string,
    checkOut: string,
  ): string | null {
    const rates = Array.isArray(data.rates) ? (data.rates as Array<Record<string, unknown>>) : [];
    if (rates.length === 0) {
      return null;
    }

    const lines = rates.slice(0, 12).map((r) => {
      const name = String(r.roomTypeName ?? r.roomTypeId ?? 'Room');
      const id = String(r.roomTypeId ?? '');
      const plan = String(r.ratePlanName ?? '');
      const currency = String(r.currency ?? 'NGN');
      const minor =
        typeof r.totalMinorUnits === 'number'
          ? r.totalMinorUnits
          : Array.isArray(r.nightlyBreakdown) &&
              typeof (r.nightlyBreakdown[0] as { amountMinorUnits?: number } | undefined)
                ?.amountMinorUnits === 'number'
            ? (r.nightlyBreakdown[0] as { amountMinorUnits: number }).amountMinorUnits
            : null;
      const major =
        minor !== null
          ? (minor / 100).toLocaleString('en-US', { maximumFractionDigits: 0 })
          : 'N/A';
      const policy = r.cancellationPolicy ? ` | Policy: ${String(r.cancellationPolicy)}` : '';
      return `- ${name} (id: ${id}, ${plan}): ${currency} ${major}/night${policy}`;
    });

    return [
      `VERIFIED LIVE HOTEL ROOM & RATE CATALOG (fetched directly from PMS at ${fetchedAt}, sample dates ${checkIn} to ${checkOut}):`,
      ...lines,
      'RULE: Answer general room category and base rate questions directly from this verified snapshot WITHOUT calling a tool. For specific future stay dates, live room availability counts, existing reservation lookups (e.g., LAG-2026-1001), or creating bookings, you MUST call the live hotel tool.',
    ].join('\n');
  }

  private formatClinicSnapshot(data: Record<string, unknown>, fetchedAt: string): string | null {
    const services = Array.isArray(data.services)
      ? (data.services as Array<Record<string, unknown>>)
      : [];
    if (services.length === 0) {
      return null;
    }

    const lines = services.slice(0, 15).map((s) => {
      const name = String(s.name ?? s.serviceId ?? 'Service');
      const id = String(s.serviceId ?? '');
      const dur = s.durationMinutes ? `${String(s.durationMinutes)} min` : '';
      const price = s.price as { amountMinorUnits?: number; currency?: string } | undefined;
      const currency = price?.currency ?? 'NGN';
      const major =
        typeof price?.amountMinorUnits === 'number'
          ? (price.amountMinorUnits / 100).toLocaleString('en-US', { maximumFractionDigits: 0 })
          : 'N/A';
      const desc = s.description ? ` — ${String(s.description)}` : '';
      return `- ${name} (id: ${id}, ${dur}): ${currency} ${major}${desc}`;
    });

    const specialists = Array.isArray(data.specialists)
      ? (data.specialists as Array<Record<string, unknown>>)
          .map((d) => `${String(d.name ?? '')} (${String(d.specialty ?? '')})`)
          .join(', ')
      : '';
    const hmos = Array.isArray(data.insuranceAccepted)
      ? (data.insuranceAccepted as string[]).join(', ')
      : '';

    return [
      `VERIFIED LIVE DENTAL CLINIC CATALOG (fetched directly from Clinic EMR at ${fetchedAt}):`,
      ...lines,
      ...(specialists ? [`Specialists: ${specialists}`] : []),
      ...(hmos ? [`Accepted HMOs: ${hmos}`] : []),
      'RULE: Answer general treatment, pricing, specialist, and HMO questions directly from this verified snapshot WITHOUT calling a tool. For specific appointment slot availability, existing appointment lookups (e.g., SMI-2026-2001), or booking/cancelling appointments, you MUST call the live clinic tool.',
    ].join('\n');
  }
}
