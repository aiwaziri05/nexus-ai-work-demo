# Prioritized Engineering Implementation Backlog

This backlog breaks the phased roadmap into concrete, dependency-ordered engineering tasks with complexity sizing (`S` = 0.5–1 day, `M` = 2–3 days, `L` = 4–6 days, `XL` = 1–2 weeks) and testable completion criteria.

> **Execution Rule:** Complete **Phase 1 (`P1-*`)** and **Phase 2 (`P2-*`)** in strict order before starting AI Orchestration (`P3-*`), Murf Voice (`P4-*`), Telephony (`P5-*`), or the Internal Control Center UI (`P6-*`).

---

## Phase 1 — Backend Foundation & Integration Layer (HIGHEST PRIORITY)

| ID | Task | Dependencies | Size | Concrete Completion Criteria |
| :--- | :--- | :--- | :---: | :--- |
| **P1-01** | **Monorepo & Workspace Bootstrap** — Convert repo to `pnpm` workspaces + Turborepo; relocate existing NestJS v12 starter to `apps/api`; create `packages/tsconfig`, `docker/docker-compose.dev.yml` (Postgres 16 + Redis 7), and root `lint`/`typecheck`/`test` tasks. | Phase 0 sign-off | **M** | `pnpm install`, `pnpm build`, `pnpm lint`, and `pnpm test` succeed from repo root; `docker compose up -d` starts Postgres 16 + Redis 7 cleanly; existing NestJS ESM + Vitest tests pass in `apps/api`. |
| **P1-02** | **Core Contracts & Error Taxonomy (`packages/contracts`)** — Define `IntegrationAdapter`, `HotelOperations`, capability discovery types, canonical hotel DTO Zod schemas, and normalized `IntegrationError` codes. | P1-01 | **M** | Exported ESM types & Zod schemas compile under TS6 `nodenext`; unit tests validate valid/invalid canonical payloads and every normalized error mapping. |
| **P1-03** | **Database & Multi-Tenant RLS Foundation (`packages/database`)** — Spike & confirm Prisma ESM client generation; author initial schema (`tenants`, `integrations`, `credential_records`, `idempotency_keys`, `integration_audit_logs`, `webhook_events`, `integration_health_checks`); add SQL migration enabling PostgreSQL `FORCE ROW LEVEL SECURITY` + non-superuser `app_runtime` role; implement `TenantPrismaService`. | P1-01 | **L** | `prisma migrate deploy` runs cleanly on fresh Postgres 16; automated RLS integration test proves Tenant A session returns 0 rows for Tenant B records under `app_runtime`. |
| **P1-04** | **Envelope Credential Vault & KMS Abstraction (`apps/api/modules/credentials`)** — Implement AES-256-GCM envelope encryption with `tenant_id:integration_id:key_version` AAD, `KmsProvider` interface (`LocalDevKmsProvider` + `AwsKmsProvider` stub), write-only credential APIs, key rotation, and global log/Sentry secret redaction. | P1-03 | **L** | Unit tests verify encrypt/decrypt round-trip, AAD tamper rejection across tenants, key rotation, and zero secret leakage in logs/errors. |
| **P1-05** | **Tenant, Auth & Integration Registry Modules (`apps/api`)** — Implement `@nestjs/config` Zod env validation, internal service/admin auth guards + RBAC, `tenants` CRUD, `integrations` CRUD (defaulting `read_only_mode = true`), capability discovery endpoint, and `@nestjs/terminus` `/health/live` & `/health/ready`. | P1-02, P1-03, P1-04 | **M** | Endpoints validated via NestJS `StandardSchemaValidationPipe` + Zod; unauthenticated and cross-tenant calls return 401/403; health endpoint reflects Postgres/Redis state. |
| **P1-06** | **Resilient HTTP SDK (`packages/integration-sdk`)** — Build Undici-based `VendorHttpClient` with `AbortSignal.timeout`, Zod response validation (`SCHEMA_DRIFT_ERROR`), bounded jittered retry (reads/429/5xx only), Redis sliding-window rate limiter, circuit breaker, and OpenTelemetry span propagation. | P1-02 | **L** | Unit + local HTTP server tests verify timeout cutoff, `Retry-After` compliance, no retry on write timeouts, circuit breaker open/half-open recovery, and schema drift detection. |
| **P1-07** | **Integration Gateway & Idempotency Engine (`apps/api/modules/gateway`, `audit`)** — Implement the 9-stage operation execution pipeline: capability check, `read_only_mode` enforcement, PostgreSQL `idempotency_keys` guard, credential decryption lease, adapter dispatch, and append-only `integration_audit_logs`. | P1-04, P1-05, P1-06 | **L** | Concurrent 10x replay with same `X-Idempotency-Key` executes adapter once; mismatched payload returns 409; unsupported capability returns 501 without outbound call; audit log row always persisted. |
| **P1-08** | **Webhook Ingress & BullMQ Async Worker (`apps/api/modules/webhooks`)** — Implement raw-body signature/token verification, `(integrationId, vendorEventId)` deduplication, BullMQ queue & DLQ processing, and scheduled integration health-check worker. | P1-03, P1-05 | **M** | Valid webhooks enqueue and return 200 in `< 200 ms`; invalid signatures return 401; duplicate event IDs ignored; failed jobs retry with backoff into DLQ. |
| **P1-09** | **Mock PMS Test Harness (`apps/mock-pms` + `packages/adapters/mock-hotel`)** — Build standalone simulated hotel PMS server with deterministic inventory/reservations and fault-injection switches (`401`, `429`, `503`, `timeout`, `schema-drift`) plus `MockHotelAdapter` (`isSimulated: true`). | P1-02, P1-06 | **M** | Full Phase 1 E2E integration suite passes all 8 required lifecycle demonstrations against `apps/mock-pms`; every response and audit record flags `isSimulated: true`. |
| **P1-10** | **Observability & GitHub Actions CI (`ci.yml`)** — Validate `@nestjs/observe` vs. OTel coexistence (ADR-008); configure Sentry with PII scrubbing; set up GitHub Actions CI running `oxlint`, `typecheck`, `vitest` (unit + integration w/ Postgres & Redis containers), `gitleaks`, and Docker build. | P1-09 | **M** | Clean green PR check on GitHub Actions; zero secret scan findings; correlation IDs propagate across HTTP -> Gateway -> Audit logs. |

---

## Phase 2 — First Real External Integration (Mews Connector API)

| ID | Task | Dependencies | Size | Concrete Completion Criteria |
| :--- | :--- | :--- | :---: | :--- |
| **P2-01** | **Mews Demo Provisioning & Partner Registration** — Verify live Mews Demo credentials (`api.mews-demo.com` + `app.mews-demo.com`), register for Mews Partner ID, and submit Cloudbeds Technology Partner application in parallel for future Phase 2b. | P1-10 | **S** | Live `configuration/get` smoke call succeeds against Mews Demo; Partner ID registration ticket tracked. |
| **P2-02** | **Mews Read Operations (`packages/adapters/mews`)** — Implement `MewsHotelAdapter` (`isSimulated: false`): `validateCredentials`, `healthCheck`, `checkAvailability`, `getRoomRates` (Gross/Net tax handling), and `getReservation` with strict Zod validation on all Mews responses. | P2-01 | **L** | Contract tests pass against recorded Mews fixtures in CI; live `test:sandbox:mews` returns availability & rates matching `app.mews-demo.com`. |
| **P2-03** | **Mews Controlled Write Operations & Idempotency** — Implement gated `createReservation` (customer lookup/create + `reservations/add`) and `cancelReservation`, strictly enforcing `read_only_mode = false` and `X-Idempotency-Key`. | P2-02 | **L** | Live sandbox test creates a real reservation visible in Mews Demo UI; replay with same key creates no duplicate; read-only tenant is blocked with `PERMISSION_DENIED`. |
| **P2-04** | **Mews Webhooks, Rate-Limit & Recovery Verification** — Configure Mews General Webhook endpoint (per-tenant secret token + authoritative `reservations/getAll` re-fetch); validate 200 req/30s rate-limit handling and `429`/`503` recovery. | P2-02 | **M** | Mews Demo reservation edit triggers BullMQ processing & authoritative fetch; simulated 429/503 tests pass cleanly. |

---

## Phase 3 — AI Orchestration & Business Tools

| ID | Task | Dependencies | Size | Concrete Completion Criteria |
| :--- | :--- | :--- | :---: | :--- |
| **P3-01** | **LLM Provider Abstraction (`apps/api/modules/orchestration`)** — Implement `LlmProvider` interface supporting streaming text + Zod-derived JSON tool calling (OpenAI + Anthropic/Gemini adapter) with temperature caps and token metering. | P2-03 | **M** | Provider switch via config passes identical streaming + tool-call integration tests. |
| **P3-02** | **Agent Config & Dynamic Capability-to-Tool Binder** — Add `agent_configs`, `conversation_sessions`, and `tool_invocations` migrations; dynamically expose only adapter-supported & tenant-enabled tools to the LLM. | P3-01 | **M** | Toggling a capability or `read_only_mode` immediately removes write tools from LLM schema and enforces gateway denial. |
| **P3-03** | **Write Confirmation State Machine & Human Escalation** — Implement server-side two-turn confirmation intent tokens for write tools and structured `request_human_handoff` escalation tool. | P3-02 | **L** | Single-turn write attempt rejected; confirmed second turn executes with deterministic `idempotencyKey`; escalation logs structured reason. |
| **P3-04** | **Automated Multi-Turn AI Evaluation Harness** — Build 20+ automated text-turn test cases (Mews availability, rates, PMS 503 outage, prompt injections, double confirmation, escalation). | P3-03 | **M** | 100% pass rate on security/policy/no-fabrication assertions; ≥ 95% overall scenario pass rate in CI/nightly eval. |

---

## Phase 4 — Murf Voice Integration (Finch + Falcon + LiveKit Node.js)

| ID | Task | Dependencies | Size | Concrete Completion Criteria |
| :--- | :--- | :--- | :---: | :--- |
| **P4-01** | **Custom `MurfFalconTTS` Plugin (`packages/voice-murf`)** — Implement `@livekit/agents` `tts.TTS` / `SynthesizeStream` over `wss://global.api.murf.ai/v1/speech/stream-input` (`falcon-2.1`, 24 kHz PCM framing, `context_id` tracking, `{ clear: true }` barge-in cancellation). | P3-04 | **L** | Unit/mock-WS tests verify sample-aligned PCM frames and `< 350 ms` barge-in drop; live TTFB logged (`p50 ≤ 200 ms`). |
| **P4-02** | **Custom `MurfFinchSTT` Plugin (`packages/voice-murf`)** — Implement `@livekit/agents` `stt.STT` / `SpeechStream` over `wss://us-east.api.murf.ai/v1/transcription/stream-input` with `AudioResampler`, binary frame streaming, interim/final events, keepalive, and reconnect. | P3-04 | **L** | Pre-recorded WAV replay tests produce accurate interim & final `SpeechEvent`s; silent WS drop recovers cleanly. |
| **P4-03** | **LiveKit Node.js Voice Worker (`apps/voice-worker`)** — Wire `@livekit/agents` `AgentSession` + Silero VAD + `MurfFinchSTT` + `MurfFalconTTS` + WebSocket pre-warming + spoken tool fillers + scoped internal JWT calls to `apps/api`. | P4-01, P4-02 | **L** | Live WebRTC call queries live Mews Demo PMS end-to-end; worker has zero DB/KMS/PMS credentials; 10-min call shows stable RSS memory. |
| **P4-04** | **Nigerian English Speech & Latency Benchmark** — Execute 30+ utterance Nigerian English corpus benchmark (WER, entity accuracy, Falcon pronunciation, West Africa RTT) and publish Go/Mitigate/Escalate report. | P4-03 | **M** | Formal benchmark report committed to `docs/benchmarks/` with measured p50/p95 latency and Critical Entity Accuracy metrics. |

---

## Phase 5 — Telephony & End-to-End Workflow

| ID | Task | Dependencies | Size | Concrete Completion Criteria |
| :--- | :--- | :--- | :---: | :--- |
| **P5-01** | **SIP Carrier Procurement & LiveKit SIP Trunking** *(Begin KYC in Phase 3)* — Provision target phone numbers (`+234` + staging DID), configure LiveKit Inbound/Outbound SIP Trunks & Dispatch Rules, and add `phone_numbers` routing table. | P4-04 | **M** | Dialing DID routes to the correct tenant room & agent config in `< 3s`. |
| **P5-02** | **Call Session Lifecycle, Consent & Usage Metering (`calls`, `usage`)** — Persist `call_sessions` state machine, consent announcement, encrypted transcript with TTL, and itemized `usage_records` (telephony, Murf STT/TTS, LLM tokens, PMS calls). | P5-01 | **L** | Hung-up/dropped calls finalize within `< 10s` with zero leaked sockets; usage totals reconcile within `±2%` of vendor dashboards. |
| **P5-03** | **Human Handoff & PSTN Resilience Testing** — Implement SIP REFER / warm-bridge transfer to hotel front desk; execute 20 live mobile PSTN end-to-end calls against Mews Demo covering normal queries, barge-in, PMS error, and handoff. | P5-02 | **L** | ≥ 90% clean completion across 20 live mobile calls; transfer succeeds in `< 5s` (or logs callback fallback). |

---

## Phase 6 — Internal Platform Control Center (`apps/control-center`)

| ID | Task | Dependencies | Size | Concrete Completion Criteria |
| :--- | :--- | :--- | :---: | :--- |
| **P6-01** | **Admin API Surface (`/admin/v1/*`) & Staff MFA/RBAC** — Expose audited admin endpoints for tenants, write-only credentials, integrations, agent configs, calls, usage, subscriptions, and DLQ replay with `admin_audit_logs`. | P5-02 | **L** | Server-side RBAC tests pass for all 4 roles (`SUPER_ADMIN`, `FDE_ENGINEER`, `OPS_SUPPORT`, `FINANCE_VIEWER`); zero plaintext secrets returned. |
| **P6-02** | **Next.js Control Center Core Modules** — Build Overview, Client/Tenant Management, Integration Management (with `Test Connection` & capability toggles), and Agent Configuration (versioned publish/rollback). | P6-01 | **XL** | FDE onboards a tenant & tests live Mews Demo integration end-to-end via UI with Playwright smoke suite green. |
| **P6-03** | **Operations, Monitoring & Billing Views** — Build Call History & Timelines (PII-redacted for support), Usage & Cost Analytics, Subscription/Revenue Tracking, Integration Health dashboard, and Audit/DLQ Support Logs. | P6-02 | **L** | All 9 required Control Center modules operational; zero customer-PMS replacement screens exist. |

---

## Phase 7 — Production Readiness & Pilot Deployment

| ID | Task | Dependencies | Size | Concrete Completion Criteria |
| :--- | :--- | :--- | :---: | :--- |
| **P7-01** | **Production IaC, KMS, Backups & CD Pipeline** — Provision managed Postgres (PITR + KMS), Redis (AOF), container hosting (`apps/api`, `apps/voice-worker`, `apps/control-center`), automated migration gate, and backup restore drill. | P6-03 | **L** | Zero-downtime staging-to-prod deploy verified; clean PITR restore test meets RTO `< 30m` / RPO `< 5m`. |
| **P7-02** | **Security Audit, Load/Chaos Testing & Data Retention Jobs** — Run k6 + voice load test (≥ 20 concurrent calls), chaos failover drills, NDPA/GDPR automated transcript purge job, and full tenant isolation sign-off. | P7-01 | **L** | `< 0.5%` error rate under 30-min peak load; all chaos drills degrade gracefully; zero critical/high security findings. |
| **P7-03** | **Vendor Certification & Controlled Pilot Launch** — Complete Mews 48-hour demo soak certification (or pilot PMS production sign-off), onboard Pilot Customer #1 in Read-Only Live Mode for 14 days, establish alerting & weekly FDE review. | P7-02 | **XL** | 14-day live pilot achieves ≥ 99% uptime, zero cross-tenant anomalies, zero unauthorized writes, and verified live PMS grounding. |
