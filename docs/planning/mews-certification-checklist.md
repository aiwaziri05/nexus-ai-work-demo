# Mews Connector API Certification Checklist (Phase 2 -> Phase 7 Go-Live)

This checklist tracks all operational and technical requirements to graduate `@nexus/adapter-mews` from the Mews Demo environment (`https://api.mews-demo.com`) to certified production Mews Marketplace / live customer deployments.

## 1. Pre-Certification Administrative Steps
- [ ] Submit Mews Technology Partner registration form and record assigned **Partner ID** (e.g., `INTxxxxx`).
- [ ] Receive dedicated certification `ClientToken` + `AccessToken` from Mews Technical Partnerships.
- [ ] Submit **Cloudbeds Technology Partner** application in parallel (for Phase 2b / second PMS adapter).

## 2. Technical Compliance Verified in `@nexus/adapter-mews`
- [x] `isSimulated = false` hardcoded on `MewsHotelAdapter` so audit logs & dashboards distinguish real Mews traffic from simulated test harnesses.
- [x] Every request supplies `ClientToken`, `AccessToken`, and versioned `Client` identifier (`NexusAIPlatform 0.1.0`).
- [x] Uses current versioned endpoints: `services/getAvailability/2024-01-22` and `reservations/getAll/2023-06-06`.
- [x] Time-unit intervals aligned strictly to Enterprise IANA timezone midnight UTC (`localDateToUtcMidnightIso`), tested across DST boundaries.
- [x] Gross vs. Net tax pricing read dynamically from `configuration/get` (`Enterprise.Pricing`).
- [x] Customer profile deduplication: checks `customers/getAll` by email before calling `customers/add`.
- [x] Outbound rate limiter configured at `180 req / 30s` (safety margin under Mews' `200 req / 30s` sliding window) plus `Retry-After` backoff on HTTP `429`.
- [x] Mews General Webhooks (`ServiceOrderUpdated`) verified by high-entropy per-tenant webhook token + **authoritative API re-fetch** (`reservations/getAll/2023-06-06`), never trusting unauthenticated webhook payloads alone.
- [x] Strict Zod validation on all Mews responses; schema changes fail fast with `SCHEMA_DRIFT_ERROR`.

## 3. 48-Hour Certification Test Run (Executed in Phase 7 Pre-Pilot)
- [ ] Configure dedicated staging worker pointing at Mews Demo with Certification Access Token.
- [ ] Run continuous 48-hour realistic property simulation (periodic availability lookups, rate quotes, reservation queries, gated bookings, cancellations, and webhook ingestion) staying well under rate limits with zero HTTP 400/401 bursts.
- [ ] Submit Certification Review Form with Partner ID and 48-hour log window to Mews Technical Partnerships.
- [ ] Store issued Production `ClientToken` in Cloud KMS / Secrets Manager and onboard first mutual live hotel tenant in `read_only_mode = true`.
