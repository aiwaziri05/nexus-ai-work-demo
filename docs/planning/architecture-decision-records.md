# Architecture Decision Records (ADRs)

This document records the authoritative architectural decisions made during Phase 0, the alternatives evaluated, the rationale and consequences of each decision, and the open questions requiring resolution before later phases.

---

## ADR-001: Modular Monolith Core API + Isolated Real-Time Voice Worker

- **Status:** Accepted
- **Context:** We need high delivery velocity, transactional integrity across tenants/credentials/idempotency/audit logs, and strong fault isolation for real-time WebRTC/WebSocket voice streams.
- **Decision:** Build the Core Platform (`apps/api`) as a **NestJS v12 Modular Monolith** inside a `pnpm` + Turborepo monorepo, while deploying the real-time voice runtime (`apps/voice-worker`) as a **separate Node.js worker process**.
- **Alternatives Considered:**
  1. *Single process hosting both NestJS HTTP API and LiveKit Agents:* Rejected—stateful media sessions, ONNX Silero VAD CPU spikes, and WebSocket storms could starve HTTP/webhook handlers and expose KMS/DB credentials inside the media plane.
  2. *Full microservices from Day 1 (separate Tenant, Billing, Audit, Integration services):* Rejected—premature distributed-transaction complexity and operational overhead before pilot validation.
- **Consequences:**
  - *Positive:* Clean security boundary (`apps/voice-worker` holds zero DB/KMS/PMS secrets); independent horizontal scaling for voice media workers; ACID transactions inside `apps/api`.
  - *Trade-off:* Adds one local-network internal HTTP/JWT hop (~5–15 ms) per tool call between `apps/voice-worker` and `apps/api`.

---

## ADR-002: Pure TypeScript Voice Runtime with Custom Murf WebSocket Adapters (No Python)

- **Status:** Accepted (with Phase 4 Benchmark Gate)
- **Context:** Murf.ai (**Murf Finch** STT + **Murf Falcon** TTS) is the mandatory initial speech provider, and **LiveKit Agents for Node.js (`@livekit/agents`)** is proposed. Research confirmed that Murf's official LiveKit plugin (`livekit-plugins-murf`) is **Python-only** (and TTS-focused); no official Node.js plugin exists.
- **Decision:** Remain **100% TypeScript/Node.js** and implement custom `@livekit/agents` plugins (`MurfFinchSTT` and `MurfFalconTTS`) in `packages/voice-murf` directly over Murf's official streaming WebSocket APIs (`wss://us-east.api.murf.ai/v1/transcription/stream-input` and `wss://global.api.murf.ai/v1/speech/stream-input`), wrapped behind a clean internal `SpeechProvider` abstraction.
- **Alternatives Considered:**
  1. *Introduce a Python LiveKit worker (`livekit-agents` Python + `livekit-plugins-murf`):* Rejected—even Python's official plugin does not eliminate custom Finch STT integration work, while introducing Python forces a dual-language CI/CD pipeline, duplicates Zod/Pydantic tool schemas, and splits engineering expertise.
  2. *Replace Murf with Deepgram/ElevenLabs:* Rejected—violates the mandatory product constraint to keep Murf as the initial speech provider.
- **Consequences:**
  - *Positive:* Unified TypeScript monorepo, shared Zod tool contracts, full control over Falcon `context_id` barge-in flushing and latency telemetry.
  - *Trade-off:* Engineering owns ~800–1,000 LOC of custom WebSocket + PCM framing code (`packages/voice-murf`).
  - *Reversal Trigger:* Only introduce Python OR enable a secondary fallback STT provider per tenant if Phase 4 empirical benchmarks prove (a) `@livekit/agents` Node.js has an unfixable turn-detection blocker, or (b) Murf Finch fails the Nigerian English Critical Entity Accuracy / West Africa latency SLA gate.

---

## ADR-003: PostgreSQL + Prisma ORM with Defense-in-Depth Row-Level Security

- **Status:** Accepted with Phase 1 Day-1 Verification Gate
- **Context:** The proposed stack specifies PostgreSQL + Prisma ORM, while the existing NestJS v12 starter runs pure ESM (`"module": "nodenext"`, TypeScript 6.0.2) and NestJS v12 also offers first-party `@nestjs/drizzle`.
- **Decision:** Adopt **PostgreSQL 16 + Prisma ORM** inside `packages/database`, wrapped by a mandatory `TenantPrismaService` that executes transaction-local `set_config('app.current_tenant_id', $1, true)` to enforce PostgreSQL `FORCE ROW LEVEL SECURITY` under a non-superuser role.
- **Alternatives Considered:**
  1. *Switch immediately to `@nestjs/drizzle`:* Deferred—Drizzle has slightly cleaner raw SQL/RLS ergonomics and zero codegen, but Prisma matches the proposed stack and offers strong declarative migration tooling (`prisma migrate`).
  2. *Application-only `WHERE tenant_id = ?` without PostgreSQL RLS:* Rejected—a single forgotten `where` clause in any future service would cause a catastrophic cross-tenant data leak.
- **Consequences:**
  - *Positive:* Strong schema readability, deterministic migrations, and database-enforced tenant isolation.
  - *Trade-off:* Requires testing Prisma's ESM generated client output against TypeScript 6 `nodenext` on Day 1 of Phase 1 (`P1-03`). If Prisma hits an unresolvable TS6 ESM bug, `@nestjs/drizzle` is pre-approved as the immediate fallback.

---

## ADR-004: First Real External PMS Target — Mews Connector API

- **Status:** Accepted
- **Context:** Phase 2 requires verifying our adapter architecture against one genuine third-party hotel PMS without being blocked by months-long commercial sales cycles or upfront API paywalls.
- **Decision:** Select **Mews Connector API** as the Phase 2 first real integration target; apply for **Cloudbeds Technology Partner** access in parallel as Target #2; defer **Oracle OPERA Cloud (OHIP)** until an enterprise hotel customer sponsors its commercial subscription and pay-per-call economics.
- **Alternatives Considered:**
  1. *Cloudbeds first:* Deferred to #2—sandbox access is partner-gated (uncertain external approval timeline) and rate limits are tighter (5–10 req/s).
  2. *Oracle OPERA Cloud (OHIP) first:* Rejected—no free sandbox tier, paid Oracle Store subscription, pay-per-call partner billing, and a single-consumer WebSocket stream constraint.
- **Consequences:**
  - *Positive:* Immediate access to live `api.mews-demo.com` and interactive `app.mews-demo.com` UI; non-trivial RPC/tax/time-unit semantics rigorously stress-test our `HotelOperations` abstraction.
  - *Trade-off:* Production go-live on Mews requires completing a formal 48-hour continuous demo certification run (planned for Phase 7).

---

## ADR-005: Capability-Based Domain Contracts & Mandatory `isSimulated` Flag

- **Status:** Accepted
- **Context:** Different external vendors support different subsets of operations, and early Phase 1 validation relies on a mock PMS harness before connecting real third-party systems.
- **Decision:** All business operations flow through versioned domain contracts (`HotelOperations`, and future `ClinicOperations` / `LogisticsOperations`) paired with explicit `getCapabilities()` discovery and a non-optional `readonly isSimulated: boolean` flag on every adapter.
- **Consequences:**
  - *Positive:* AI tools never bind to vendor-specific URLs; unsupported operations fail deterministically with `CAPABILITY_NOT_SUPPORTED` before network I/O; audit logs and dashboards cleanly separate simulated tests from genuine vendor integrations.

---

## ADR-006: AES-256-GCM Envelope Encryption with Tenant-Bound AAD for Credentials

- **Status:** Accepted
- **Context:** The platform must store third-party API tokens and OAuth refresh tokens for multiple competing business tenants.
- **Decision:** Encrypt every tenant credential payload using a unique random 256-bit DEK (AES-256-GCM) with Additional Authenticated Data (`tenant_id:integration_id:key_version`), wrapping each DEK via Cloud KMS (`KmsProvider` interface). Expose credentials strictly as write-only in all Admin APIs.
- **Alternatives Considered:**
  1. *Single static application-level encryption key in `.env`:* Rejected—hard to rotate safely and compromises all tenants if leaked.
  2. *Storing each tenant's credentials as separate AWS Secrets Manager secrets:* Rejected for primary storage—hits secret-count scaling limits, complicates transactional versioning/rotation with PostgreSQL, and increases per-call latency/cost.
- **Consequences:**
  - *Positive:* Cryptographic tenant binding prevents ciphertext swapping; zero-downtime rotation; low latency.

---

## ADR-007: Read-Only Default & Server-Side Two-Turn Confirmation for Writes

- **Status:** Accepted
- **Context:** Voice AI assistants are vulnerable to speech misrecognition (especially accented/noisy PSTN calls) and prompt injection. Erroneous hotel reservations or cancellations cause immediate financial and reputational harm.
- **Decision:** Every newly provisioned integration defaults to `read_only_mode = true`. When write operations (`createReservation`, `cancelReservation`) are explicitly enabled by an FDE, `apps/api` enforces a two-turn server-side `ConfirmationIntent` state machine plus a mandatory `X-Idempotency-Key`.
- **Consequences:**
  - *Positive:* Eliminates single-turn hallucinated bookings and duplicate reservations under retries.
  - *Trade-off:* Adds one brief spoken confirmation exchange (~4–6 seconds) before finalizing a booking—which also mirrors natural hotel front-desk etiquette.

---

## ADR-008: Observability Consolidation — OpenTelemetry + Sentry + `@nestjs/observe` Evaluation

- **Status:** Proposed (Finalize in `P1-10`)
- **Context:** The proposed stack specifies **OpenTelemetry + Sentry**, while the existing NestJS v12 starter already scaffolds **`@nestjs/observe` (`ObserveModule`)** in `src/app.module.ts`.
- **Decision:** Standardize distributed tracing on **OpenTelemetry** across all runtimes (`apps/api`, `apps/voice-worker`, `apps/control-center`) and **Sentry** (with PII scrubbing) for error tracking/alerting. During `P1-10`, benchmark whether `@nestjs/observe` acts cleanly as the NestJS OTel collector/UI for `apps/api` alongside OTel tracing in `apps/voice-worker`, or whether to unify exclusively on a single OTel OTLP exporter to avoid double-instrumentation overhead.

---

## Unresolved Questions Requiring Stakeholder Input

The following decisions do **not** block Phase 1 kickoff, but must be resolved before Phases 4–7:

| # | Question | Blocking Phase | Impact |
| :--- | :--- | :---: | :--- |
| **Q-01** | **Pilot Hotel Geography & PMS:** Is our first paying pilot customer confirmed to be a hotel in Nigeria (or UK/EU/US), and which exact PMS do they currently operate? | Phase 2 / Phase 5 | Determines whether Mews is also our Pilot #1 production adapter or whether a second adapter (e.g., Cloudbeds / eZee / Hotelogix) is needed before Pilot #1. |
| **Q-02** | **Nigerian English Fallback Policy:** If Phase 4 benchmarks show Murf Finch WER exceeds acceptable booking accuracy on Nigerian English accents, do stakeholders approve adding a tenant-configurable fallback STT provider while keeping Murf Falcon TTS? | Phase 4 Gate | Directly determines whether Nigerian pilot callers experience reliable speech recognition. |
| **Q-03** | **Preferred Primary LLM Provider & Budget Ceiling:** Which primary LLM provider (OpenAI, Anthropic, or Google Gemini) has approved commercial accounts and target cost-per-call ceiling? | Phase 3 | Drives `LlmProvider` default adapter prioritization and unit-economics targets. |
| **Q-04** | **Cloud Hosting & KMS Provider:** Are we standardizing managed production infrastructure on AWS (ECS/RDS/ElastiCache/KMS), GCP, or Fly.io + managed Postgres/Redis? | Phase 1 (`AwsKmsProvider`) / Phase 7 | Determines KMS implementation and regional PoP proximity to West Africa / EU-West. |
| **Q-05** | **SIP Carrier & Nigerian `+234` Numbering:** Do we already have a registered Nigerian corporate entity / NCC KYC documentation ready to procure `+234` SIP DIDs (via Africa's Talking, local SIP carrier, or Telnyx)? | Phase 5 (Start KYC in Phase 3) | Telecom KYC in Nigeria can take 2–6 weeks; early initiation prevents Phase 5 schedule slips. |
| **Q-06** | **Call Recording Policy:** Will pilot hotels require transcript-only retention (recommended for lower storage/NDPA risk) or full audio call recordings (requiring stricter consent & encrypted object storage)? | Phase 5 | Shapes storage infrastructure, consent script wording, and retention purge jobs. |
