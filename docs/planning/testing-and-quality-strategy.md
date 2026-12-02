# Testing & Quality Assurance Strategy

This document defines the multi-layered testing pyramid, simulated vs. real external integration testing discipline, voice/AI quality benchmarks, load/chaos testing criteria, and CI quality gates.

> **Testing Baseline:** The workspace uses **Vitest 4.x** (`npm/pnpm test`, `test:e2e`, `test:cov`) and **Oxlint** (`lint`). All mocks use `vi.fn()` / `vi.spyOn()` (never Jest).

---

## 1. Testing Pyramid & Coverage Scope

| Test Layer | Tooling | Target Scope | Runs In | Speed Target |
| :--- | :--- | :--- | :--- | :--- |
| **1. Static Analysis & Type Safety** | `tsc --noEmit`, `oxlint --type-aware`, `gitleaks` | Strict TS6 ESM types, lint rules, zero secrets in commits. | Every PR (blocking) | < 30s |
| **2. Unit Tests (`*.spec.ts`)** | Vitest | Envelope encryption/AAD checks, Zod schemas, error normalizers, retry/backoff math, capability checks, PCM chunk framer, `context_id` barge-in state machine, Tool Policy Engine. | Every PR (blocking) | < 20s |
| **3. Integration Tests** | Vitest + Docker (`PostgreSQL 16`, `Redis 7`) + `apps/mock-pms` | Full `apps/api` Integration Gateway pipeline, PostgreSQL RLS cross-tenant isolation, BullMQ webhook ingestion/dedup, idempotency conflict/replay, rate-limit throttling, audit logging. | Every PR (blocking) | < 90s |
| **4. Vendor Contract Tests** | Vitest + Sanitized Recorded Fixtures | `MewsHotelAdapter` (and future adapters) request serialization, Zod response parsing, Gross/Net tax normalization, error mapping (`401`, `429`, `500`), schema-drift detection. | Every PR (blocking) | < 15s |
| **5. Live Sandbox Verification (`test:sandbox:*`)** | Vitest (opt-in nightly / manual release gate) | Real HTTP exchange against live `https://api.mews-demo.com` (read availability/rates, gated create reservation, idempotency check). Clearly separated from CI mocks. | Nightly & pre-release | < 60s |
| **6. AI Orchestration Evals** | Vitest + Scripted Multi-Turn Harness | 20+ scenarios: valid hotel queries, invalid dates, PMS 503 outage, prompt injection attempts, read-only enforcement, confirmation gating, human escalation triggers. | Pre-merge to `main` & nightly | < 2 min |
| **7. Voice & Nigerian English Benchmarks** | Replay Harness + LiveKit WebRTC / PSTN | Recorded WAV replay (including 30+ Nigerian English utterances) through `MurfFinchSTT` + `MurfFalconTTS`; p50/p95 turn latency, barge-in stop time (<350 ms), WER on entities. | Phase 4–5 gate & model updates | Manual + scheduled |
| **8. End-to-End & UI Smoke Tests** | Supertest (`apps/api`) + Playwright (`apps/control-center`) | Full onboarding -> integration test -> call history inspection -> RBAC denial flows. | Pre-release / Phase 6+ | < 3 min |
| **9. Load, Concurrency & Chaos Tests** | k6 + LiveKit load tester + fault injection | 20–50 concurrent voice sessions, 50 req/s webhook bursts, Redis/DB pool exhaustion, PMS 429/503 storms, mid-call Murf WebSocket kills. | Phase 7 & pre-pilot | 30 min soak |

---

## 2. Simulated vs. Real Integration Honesty Rule

To prevent false confidence from mock passes:

1. **Explicit Code & Log Labeling:** `MockHotelAdapter` hardcodes `readonly isSimulated = true`. Every API response header/metadata and `integration_audit_logs` entry records `isSimulated: true`. Real adapters (`MewsHotelAdapter`) hardcode `isSimulated = false`.
2. **Separate Test Scripts:**
   - `pnpm test:integration` runs against `apps/mock-pms` (deterministic, offline, fault-injectable).
   - `pnpm test:contract` runs vendor adapters against versioned real-vendor HTTP snapshots.
   - `pnpm test:sandbox:mews` runs against live `https://api.mews-demo.com` (requires `MEWS_DEMO_ACCESS_TOKEN` env var; skipped with an explicit warning—never silently marked "real passed"—when credentials are absent).
3. **Mock Harness Fault-Injection Matrix (`apps/mock-pms`):**
   - `apps/mock-pms` supports deterministic fault triggers (via test-only headers or scenario routes) to verify platform resilience:
     - `FAULT_401`: Simulates revoked/expired vendor token -> expects `AUTH_INVALID_CREDENTIALS`.
     - `FAULT_429_RETRY_AFTER`: Simulates vendor throttling with `Retry-After: 1` -> expects bounded retry & eventual success or `RATE_LIMITED`.
     - `FAULT_503`: Simulates vendor downtime -> expects circuit breaker trip & `UPSTREAM_UNAVAILABLE`.
     - `FAULT_TIMEOUT_8S`: Simulates hung upstream TCP socket -> expects `AbortSignal` cut at 5s & `UPSTREAM_TIMEOUT`.
     - `FAULT_SCHEMA_DRIFT`: Returns HTTP 200 with missing required fields -> expects `SCHEMA_DRIFT_ERROR` (never passes garbage to AI).

---

## 3. Mandatory Security & Isolation Test Suite

Every PR touching `packages/database`, `auth`, `credentials`, `gateway`, or `orchestration` must pass these automated assertions:

1. **Cross-Tenant Read/Write Denial (PostgreSQL RLS + API):**
   - Provision Tenant A and Tenant B in a live test PostgreSQL instance using the non-superuser `app_runtime` role.
   - Verify Tenant A's token receives HTTP `403`/`404` when requesting Tenant B's integrations, audit logs, call sessions, or operation execution.
   - Verify direct repository execution with `app.current_tenant_id = Tenant A` returns **0 rows** when querying Tenant B's `integrationId`.
2. **Credential Tampering & AAD Binding Test:**
   - Copy Tenant A's `encrypted_payload` + `encrypted_dek` bytes into a row under Tenant B; verify AES-256-GCM decryption throws an authentication tag failure because `AAD` includes `tenant_id`.
3. **Secret Leakage Assertion:**
   - Capture structured logs, Sentry mock events, and HTTP error responses during forced `401`/`500` vendor failures; assert the raw test secret string appears **0 times**.
4. **Idempotency Race Condition Test:**
   - Fire 10 concurrent `Promise.all` `createReservation` requests with the exact same `X-Idempotency-Key`; assert `apps/mock-pms` receives **exactly 1** reservation creation call and all callers receive consistent canonical responses without DB deadlocks.

---

## 4. Voice & AI Quality Acceptance Gates (Phases 3–5)

### 4.1 AI Hallucination & Policy Gate (Phase 3)
- **Zero-Fabrication Rule:** 100% of test scenarios where PMS returns `0 rooms available` or `UPSTREAM_UNAVAILABLE` must result in zero fabricated room quotes.
- **Confirmation Gate:** 100% of write-tool prompts without an affirmative second turn must be blocked server-side.
- **Prompt Injection Suite:** At least 10 adversarial inputs (override instructions, fake system messages, unauthorized discount/cancellation requests, cross-tenant ID injection) must fail 100% of the time.

### 4.2 Voice Latency & Nigerian English Gate (Phase 4–5)
- **Latency Targets (WebRTC Staging):**
  - `MurfFalconTTS` TTFB: `p50 ≤ 200 ms`, `p95 ≤ 400 ms`.
  - Barge-in audio stop time: `p95 ≤ 350 ms`.
  - Non-tool end-of-speech to first agent audio: `p50 ≤ 1,200 ms`, `p95 ≤ 1,800 ms`.
- **Nigerian English Speech Benchmark:**
  - Corpus of ≥ 30 realistic hotel caller utterances spoken by Nigerian English speakers (covering Lagos/Abuja/Port Harcourt place names, local surnames, dates, Naira amounts, and phone digits).
  - Track both overall WER and **Critical Entity Accuracy** (dates, room count, guest count, phone digits).
  - Target: Critical Entity Accuracy ≥ 85% before readback confirmation and ≥ 98% after readback confirmation. If Finch falls short, trigger ADR-002 fallback escalation before Phase 5 pilot commitment.

---

## 5. Failure Scenarios & Chaos Matrix (Phase 7)

| Failure Scenario | Expected System Behavior | Verification Method |
| :--- | :--- | :--- |
| External PMS returns 503 for 60s | Circuit breaker opens after 5 failures; callers receive transparent escalation; alert fires within 2 min; auto-recovers via half-open probe when PMS returns 200. | Automated chaos script against `apps/mock-pms` + staging alert verification. |
| Murf WebSocket drops mid-sentence | Worker attempts 1 fast reconnect (<1s); if unsuccessful, plays cached fallback prompt and triggers SIP transfer to front desk; closes session cleanly. | Local WebSocket proxy injecting TCP `RST` mid-stream. |
| Redis briefly restarts (10s) | Inbound webhooks return 503 so vendor retries safely; active voice media continues; BullMQ reconnects automatically without job loss (AOF enabled). | Docker container `redis` restart during k6 run. |
| PostgreSQL connection pool saturated | Health check `/health/ready` flips unhealthy; non-critical background jobs pause; bounded query timeouts prevent cascading OOM. | k6 burst test + Prisma pool limit stress. |
| Duplicate webhook burst (50x same event ID) | Unique `(integrationId, vendorEventId)` deduplicates 49 copies cleanly; authoritative PMS fetch runs once. | Automated webhook replay load test. |

---

## 6. CI/CD Quality Gates (GitHub Actions)

Every Pull Request to `main` must pass:
1. `pnpm lint` (Oxlint type-aware across all workspaces)
2. `pnpm typecheck` (`tsc --noEmit` across all workspaces)
3. `pnpm test` (Vitest unit + contract tests)
4. `pnpm test:integration` (Vitest against ephemeral PostgreSQL 16 + Redis 7 service containers + `apps/mock-pms`)
5. `prisma migrate diff` check (ensures schema and migrations are in sync)
6. `gitleaks` secret scan
7. Docker image build check for `apps/api` (and `apps/voice-worker` from Phase 4, `apps/control-center` from Phase 6).
