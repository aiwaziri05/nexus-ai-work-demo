# Integration Strategy & External Vendor Feasibility Research

This document defines the reusable vendor-agnostic adapter architecture, capability discovery model, webhook strategy, and evidence-based research into Hotel PMS integration candidates.

---

## 1. Core Integration Architecture & Adapter Pattern

Our core architectural principle is **Capability-Based Integration**: the AI orchestrator, voice runtime, and internal APIs interact exclusively with **domain business capabilities** (e.g., `hotel.checkAvailability`), never with vendor-specific HTTP routes, tokens, or payloads.

### 1.1 Three-Layer Abstraction

```mermaid
flowchart LR
    AI["AI Tool Layer\n(hotel_check_availability)"] --> GW["Integration Gateway\n(Policy, Auth, Rate Limit, Audit)"]
    GW --> Contract["Domain Contract\n(HotelOperations Interface\n+ Zod Canonical Schemas)"]
    Contract --> Mock["MockHotelAdapter\n(Phase 1 — SIMULATED)"]
    Contract --> Mews["MewsHotelAdapter\n(Phase 2 — REAL VENDOR)"]
    Contract --> CB["CloudbedsHotelAdapter\n(Future — REAL VENDOR)"]
    Contract --> Clinic["Future: ClinicOperations\n& LogisticsOperations"]
```

### 1.2 Base Adapter Contract & Capability Discovery

Never assume every vendor supports every operation (or every filter on an operation). Every adapter implements a shared base contract (`IntegrationAdapter`) that declares exact capabilities and operational constraints:

```typescript
export type DomainCategory = 'hotel' | 'clinic' | 'logistics' | 'real_estate';

export type CapabilityStatus =
  | { supported: true; mode: 'read' | 'write'; idempotent: boolean; notes?: string }
  | { supported: false; reason: string };

export interface ExecutionContext {
  tenantId: string;
  integrationId: string;
  correlationId: string;
  idempotencyKey?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface HealthCheckResult {
  healthy: boolean;
  latencyMs: number;
  checkedAt: string;
  details?: string;
  errorCode?: NormalizedErrorCode;
}

export interface IntegrationAdapter<TCredential, TConfig> {
  readonly vendorKey: string;            // e.g., 'mews', 'cloudbeds', 'mock-hotel'
  readonly domain: DomainCategory;
  readonly isSimulated: boolean;         // MUST be true for mock adapters, false for real vendors
  readonly apiVersion: string;

  getCapabilities(): Record<string, CapabilityStatus>;
  validateCredentials(cred: TCredential, cfg: TConfig, ctx: ExecutionContext): Promise<HealthCheckResult>;
  healthCheck(cred: TCredential, cfg: TConfig, ctx: ExecutionContext): Promise<HealthCheckResult>;
}
```

**Why `isSimulated: boolean` is enforced in code:** It guarantees that audit logs, health dashboards, API responses, and CI assertions can programmatically verify whether an integration is backed by a test harness (`isSimulated: true`) versus a real third-party vendor (`isSimulated: false`). Production tenant environments reject `isSimulated: true` adapters unless explicitly flagged as `SANDBOX_DEMO`.

### 1.3 Canonical `HotelOperations` Contract

All hotel PMS adapters implement `HotelOperations`:

```typescript
export interface HotelOperations<TCredential, TConfig>
  extends IntegrationAdapter<TCredential, TConfig> {
  readonly domain: 'hotel';

  // Phase 2 Priority 1: Read-Only Operations
  checkAvailability(
    input: CheckAvailabilityInput,       // checkInDate, checkOutDate, adults, children?, roomTypeId?
    cred: TCredential,
    cfg: TConfig,
    ctx: ExecutionContext,
  ): Promise<AvailabilityResult>;        // canonical roomTypes[], availableCount, currency, sourceTimestamp

  getRoomRates(
    input: GetRoomRatesInput,            // checkInDate, checkOutDate, ratePlanId?, roomTypeId?
    cred: TCredential,
    cfg: TConfig,
    ctx: ExecutionContext,
  ): Promise<RoomRatesResult>;           // canonical nightly breakdown, taxInclusive flag, totalAmount, currency

  getReservation(
    input: GetReservationInput,          // confirmationNumber OR (guestEmail/phone + checkInDate)
    cred: TCredential,
    cfg: TConfig,
    ctx: ExecutionContext,
  ): Promise<ReservationRecord | null>;

  // Phase 2 Priority 2: Controlled, Idempotent Write Operations (Gated)
  createReservation?(
    input: CreateReservationInput,       // roomTypeId, rateId, dates, guestInfo, specialRequests?
    cred: TCredential,
    cfg: TConfig,
    ctx: ExecutionContext,               // REQUIRES ctx.idempotencyKey
  ): Promise<ReservationRecord>;

  cancelReservation?(
    input: CancelReservationInput,       // reservationId, reason
    cred: TCredential,
    cfg: TConfig,
    ctx: ExecutionContext,               // REQUIRES ctx.idempotencyKey
  ): Promise<CancellationResult>;
}
```

**Explicit Unsupported-Operation Handling:**
- Optional methods (e.g., `cancelReservation`) or capabilities marked `{ supported: false }` in `getCapabilities()` are **excluded from the LLM tool catalog** at session bootstrap AND rejected at the Integration Gateway with a deterministic `CAPABILITY_NOT_SUPPORTED` (HTTP `501` / normalized tool error) if invoked directly.
- Adding a new industry later (`ClinicOperations`: `checkDoctorAvailability`, `getAppointment`, `bookAppointment`; `LogisticsOperations`: `trackShipment`, `getDeliveryWindow`, `schedulePickup`) reuses 100% of the Integration Gateway, Credential Vault, Rate Limiter, Webhook Pipeline, and Audit Log without rewriting core infrastructure.

---

## 2. Normalized Error Model & Reliability Policies

External APIs return wildly inconsistent error formats (e.g., Mews JSON `Message` codes, Cloudbeds `success: false` inside HTTP 200, Oracle RFC-7807 problem details). Every adapter maps vendor errors into a canonical `IntegrationError`:

| Normalized Error Code | HTTP Mapping | Retryable? | AI Agent Behavior |
| :--- | :--- | :--- | :--- |
| `AUTH_INVALID_CREDENTIALS` | 401 | No | Trigger internal alert; apologize to caller & escalate to human. |
| `AUTH_EXPIRED_TOKEN` | 401 | Yes (1x after refresh) | Refresh OAuth token atomically (distributed lock) and retry once. |
| `PERMISSION_DENIED` | 403 | No | Inform caller operation is unavailable; log policy violation. |
| `CAPABILITY_NOT_SUPPORTED` | 501 | No | Offer human handoff; never fabricate answer. |
| `VALIDATION_ERROR` | 400 | No | Ask caller to clarify invalid input (e.g., checkout before checkin). |
| `RESOURCE_NOT_FOUND` | 404 | No | Confirm spelling/booking code with caller cleanly. |
| `CONFLICT_UNAVAILABLE` | 409 | No | Inform caller room/slot is no longer available; suggest alternatives. |
| `RATE_LIMITED` | 429 | Yes (respect `Retry-After`) | Bounded jittered retry (max 2 attempts on live voice path). |
| `UPSTREAM_TIMEOUT` | 504 | Reads only (Writes: NO) | Reads retry once; writes check status/reconcile rather than blindly duplicating. |
| `UPSTREAM_UNAVAILABLE` | 502 / 503 | Reads only | Open circuit breaker after threshold; escalate gracefully. |
| `SCHEMA_DRIFT_ERROR` | 502 | No | Upstream returned unexpected JSON failing Zod validation; alert FDE immediately. |

---

## 3. Hotel PMS Vendor Feasibility Research

We evaluated three major hotel PMS platforms using official developer documentation and integration portal specifications.

### 3.1 Candidate Comparison Matrix

| Evaluation Criterion | **Mews (Connector API)** | **Cloudbeds (PMS API)** | **Oracle OPERA Cloud (OHIP)** |
| :--- | :--- | :--- | :--- |
| **Official Documentation** | Public GitBook (`mews-systems.gitbook.io/connector-api`) — clear, comprehensive, versioned endpoints. | Public portal (`developers.cloudbeds.com`) + public Postman collection — strong reference docs. | Public OpenAPI specs on GitHub (`oracle/hospitality-api-docs`); full portal requires paid account. |
| **Developer & Sandbox Access** | **Immediate public demo environment** (`api.mews-demo.com`, `app.mews-demo.com`) with publicly documented demo `ClientToken` & `AccessToken`, supporting both Gross and Net tax regimes. | **Partner-gated sandbox.** Requires contacting Cloudbeds Partnerships / signing NDA & connectivity agreement (or property-level API keys on eligible customer accounts). | **Paid subscription required.** No free tier. Must purchase *Oracle Hospitality Integration Cloud Service* via Oracle Store / CPQ to unlock Partner Sandbox. |
| **Authentication** | `ClientToken` (app) + `AccessToken` (property) sent in JSON `POST` body. Simple, stable, no refresh-token race conditions. | OAuth 2.0 Authorization Code flow with granular scopes (`read:reservation`, etc.) for partners; API keys for single-property integrations. | OAuth 2.0 Client Credentials + `x-app-key` + `x-hotelid`; Streaming API uses SHA-256 hashed app key. |
| **Core Hotel Operations** | Services, availability (`services/getAvailability`), rates & pricing (`rates/getPricing`), reservations (`reservations/getAll/2023-06-06`, `reservations/add`, `reservations/cancel`), customers. | Room types & availability (`getAvailableRoomTypes`), rate plans, reservations (`getReservation`, `postReservation`), guests, house accounts. | Comprehensive enterprise hospitality coverage (reservations, profiles, rates, inventory, housekeeping, AR). |
| **Webhooks / Events** | General Webhooks & WebSockets (`ServiceOrderUpdated`, etc.) delivering entity IDs; fetch authoritative state via API. *(Note: Connector API does not use Mews POS's HMAC `x-signature`; requires endpoint secret token + API re-fetch.)* | Real-time webhooks (`reservation/created`, `reservation/updated`, etc.) tied to OAuth scopes. | **Streaming API** (WebSockets, 7-day replay with offset), but restricted to **1 consumer per stream per app key/chain** and requires portal admin approval. |
| **Rate Limits** | ~**200 requests / 30s sliding window** per `AccessToken` (HTTP 429 + `Retry-After`). Generous for voice & moderate concurrency. | **10 req/s** (tech partners) / **5 req/s** (properties). Strict enforcement (risk of temporary IP blocks on bursts). | Subscription-tier metered; **pay-per-call** + tiered event streaming fees billed directly to the partner's app key. |
| **Commercial / Go-Live Barriers** | Free Partner ID registration -> **48-hour continuous demo test run** -> Mews Technical Partnerships log review -> Production credentials. | Connectivity agreement -> Certification call -> **5–10 pilot properties** limited release -> Marketplace GA. | Paid Oracle Store subscription + per-call/per-event usage billing + Oracle Service Requests & streaming verification. |
| **Integration Complexity** | **Medium** (RPC-over-POST semantics, time-unit / ISO-8601 UTC date buckets, gross vs. net tax handling). | **Medium** (OAuth 2.0 token lifecycle management, strict 5–10 req/s rate limiting). | **Very High** (Massive OpenAPI surface, enterprise auth/headers, single-consumer WebSocket lock, commercial billing exposure). |
| **Access Uncertainty** | **Low (Sandbox)** / **Medium (Production cert timeline: ~2–4 weeks)** | **Medium–High (Sandbox approval timeline controlled by partner team)** | **High (Commercial purchase + Oracle sales cycle required before testing)** |

### 3.2 First Integration Recommendation: **Mews Connector API**

**Recommendation:** Select **Mews Connector API** as the Phase 2 first real external integration target.

**Technical Rationale (Feasibility Over Brand Popularity):**
1. **Zero-Friction Real Sandbox Verification:** Unlike Cloudbeds (partner-gated sandbox) and Oracle OPERA Cloud (paid subscription required), Mews offers a live, publicly accessible demo environment (`https://api.mews-demo.com`) paired with an interactive demo PMS UI (`https://app.mews-demo.com`). In Phase 2, engineers can execute real API calls, inspect resulting reservations directly in Mews Operations UI, and test real webhook deliveries immediately.
2. **Proves Adapter Normalization Under Non-Trivial Conditions:** Mews uses RPC-style `POST` endpoints, UTC time-unit intervals, separate `ServiceId` / `ResourceCategoryId` / `RateId` lookups, and gross-vs-net tax variants. Successfully normalizing Mews behind `HotelOperations` proves our contract abstraction is genuinely vendor-agnostic rather than a thin wrapper around a toy REST API.
3. **Clear, Documented Path to Production:** Mews' certification path (Partner ID -> 48-hour demo soak test -> technical review) has transparent, engineering-driven criteria with zero upfront API cost.

**Parallel FDE Strategy for Target Markets (Including Nigeria / West Africa):**
- While Phase 2 builds and proves the **Mews** adapter immediately, submit the **Cloudbeds Technology Partner** application during Phase 1 so sandbox credentials arrive in time for a second adapter (Cloudbeds has broad adoption among independent and boutique hotels globally and in Africa).
- Defer **Oracle OPERA Cloud (OHIP)** until an enterprise hotel group explicitly sponsors onboarding and commercial API call economics.
- For Nigerian/regional hotels using local or alternative PMS platforms (e.g., eZee Absolute, Hotelogix, or custom web PMS), our FDE onboarding checklist will evaluate each system's API feasibility using the exact rubric above before committing to a build.

---

## 4. API Communication & Webhook Strategy

### 4.1 Outbound API Client (`packages/integration-sdk`)
- Built on Node.js native `fetch` (Undici) with strict `AbortSignal.timeout(timeoutMs)`.
- Injects `X-Correlation-Id` / W3C `traceparent` headers and structured request/response metrics (duration, HTTP status, vendor endpoint name—never raw headers or bodies containing secrets/PII).
- Enforces **response Zod validation** on every external response; schema mismatches fail fast with `SCHEMA_DRIFT_ERROR` so silent vendor changes never corrupt downstream AI answers.
- Implements per-`(vendorKey, credentialHash)` Redis sliding-window rate limiting so one busy tenant cannot exhaust shared partner quotas or trigger IP bans (critical for Cloudbeds' 10 req/s cap).

### 4.2 Inbound Webhook Infrastructure (`apps/api/src/modules/webhooks`)
1. **Fast Acknowledge Pattern:** Validate signature/secret -> persist raw encrypted/hashed event envelope with unique `vendorEventId` -> enqueue BullMQ job -> return `200 OK` within `< 200 ms`.
2. **Verification Strategy (Vendor-Aware):**
   - For HMAC-signing vendors (e.g., Stripe, Cloudbeds/Mews POS where supported): verify raw body bytes using `crypto.timingSafeEqual` + timestamp replay window (≤ 5 min).
   - For token/channel-authenticated webhooks (e.g., Mews Connector General Webhooks): generate a high-entropy per-tenant webhook URL secret (`/webhooks/v1/mews/:tenantWebhookToken`), verify source constraints, and **treat webhook payloads strictly as dirty notifications**—always re-fetch authoritative entity state from the vendor API over TLS before acting on it.
3. **Deduplication & Ordering:** Store `(integrationId, vendorEventId)` with a unique constraint so duplicate vendor deliveries are cleanly ignored; handle out-of-order deliveries by comparing `updatedUtc` timestamps against authoritative fetched state.

---

## 5. Official Documentation References

- **Mews Open API / Connector API:** `https://mews-systems.gitbook.io/connector-api` (Demo API: `https://api.mews-demo.com`, Demo UI: `https://app.mews-demo.com`, Certification & Partner Program via `mews.com`)
- **Cloudbeds Developer Portal:** `https://developers.cloudbeds.com` (PMS API Reference, OAuth 2.0, Webhooks, Rate Limits, Technology Partner Program)
- **Oracle Hospitality Integration Platform (OHIP):** `https://github.com/oracle/hospitality-api-docs` (OPERA Cloud OpenAPI Specs & Postman Collections) and Oracle Hospitality Developer Portal documentation
- **Murf.ai API Documentation:** Murf Falcon WebSocket Streaming TTS (`wss://global.api.murf.ai/v1/speech/stream-input`) and Murf Finch WebSocket Streaming STT (`wss://us-east.api.murf.ai/v1/transcription/stream-input`) via `https://murf.ai/api/docs`
- **LiveKit Agents for Node.js:** `https://docs.livekit.io/agents/` (`@livekit/agents`, LiveKit SIP Trunking & Dispatch Rules)
