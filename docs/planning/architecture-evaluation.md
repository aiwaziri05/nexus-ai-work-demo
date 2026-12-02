# Architecture Evaluation & Technology Stack Assessment

This document critically evaluates the existing workspace baseline, validates every layer of the proposed technology stack, identifies incompatibilities and operational risks, defines strict service boundaries, and specifies the target repository structure.

---

## 1. Existing Workspace Baseline Analysis

Before proposing changes, the existing repository (`nexus-ai-work-demo`) was inspected:

| Dimension | Current Workspace State | Architectural Implication |
| :--- | :--- | :--- |
| **Framework** | `@nestjs/core` & `@nestjs/common` `^12.0.1` (`@nestjs/platform-express`) | Cutting-edge **NestJS v12** baseline. Supports native ESM, `StandardSchemaValidationPipe` (native Zod integration without `class-validator`), and first-party reliability/auth packages. |
| **Module System** | Pure ESM (`"type": "module"`, `"module": "nodenext"`, TS `6.0.2`) | All relative imports **must** end in `.js`; `__dirname` is unavailable (use `import.meta.dirname`). Every added dependency (especially Prisma & LiveKit) must be verified for `nodenext` ESM compatibility. |
| **Package Manager** | `npm` (`package-lock.json` present; `README.md` references `pnpm`) | Needs clean one-time conversion to `pnpm` workspaces + Turborepo in Phase 1 (replacing `package-lock.json` with `pnpm-lock.yaml`). |
| **Test & Lint Toolchain** | **Vitest 4.1.2**, **Oxlint 1.58.0**, **Prettier 3.4.2** | Keep Vitest (do **not** revert to Jest; mocks use `vi.fn()`) and Oxlint across the monorepo for fast CI execution. |
| **Observability** | `@nestjs/observe` `^0.3.0` wired in `src/app.module.ts` (unlinked—no `.env`) | Must coordinate with OpenTelemetry so `@nestjs/observe` and custom OTel SDKs do not double-instrument HTTP/DB spans. |
| **Structure** | Single-package NestJS starter (`src/`, `test/`) | Relocate into `apps/api` when initializing the Turborepo monorepo in Phase 1; do not alter existing starter files until Phase 1 begins. |

---

## 2. Proposed Technology Stack Evaluation

Each proposed component is rated as **Adopted**, **Adopted with Conditions**, or **Modified**.

### 2.1 Backend: NestJS v12 + TypeScript (Modular Monolith)
- **Verdict:** **Adopted** (with `@nestjs/platform-node` evaluated as an optional performance upgrade over Express).
- **Assessment:** NestJS v12 is an ideal fit for a multi-tenant integration platform because its module system and dependency injection (DI) naturally enforce adapter registration, per-domain contracts, interceptors (audit logging, correlation IDs), and guards (tenant scoping, RBAC).
- **NestJS v12 First-Party Advantage:** Rather than hand-rolling fragile middleware, leverage NestJS v12's first-party ecosystem where applicable:
  - `@nestjs/config` (validated env configuration),
  - `StandardSchemaValidationPipe` (direct Zod validation in controllers without DTO classes),
  - `@nestjs/throttler` (per-tenant/per-endpoint rate limiting),
  - `@nestjs/terminus` (liveness/readiness & dependency health checks),
  - `@nestjs/bullmq` (first-party queue integration),
  - `@nestjs/authentication` & `@nestjs/authorization` (guard & policy primitives),
  - `@nestjs/resilience` / `@nestjs/idempotency` / `@nestjs/webhooks` (evaluate during Phase 1 before writing custom utilities).
- **Modular Monolith vs. Microservices:** Correct choice for Phases 1–7. Keeps transactional integrity across tenant, integration, idempotency, and audit tables while maintaining strict internal module boundaries so any heavy domain (e.g., webhook ingestion or billing) can be extracted later. **Exception:** The real-time voice runtime (`apps/voice-worker`) **must** run as a separate process from `apps/api` due to long-lived stateful WebRTC/WebSocket connections and CPU-bound VAD inference.

### 2.2 Database: PostgreSQL + Prisma ORM
- **Verdict:** **Adopted with Conditions** (see ADR-003 for Prisma vs. Drizzle trade-off).
- **Assessment:**
  - **PostgreSQL 16+:** Unquestionably the right primary store. Supports ACID transactions, `JSONB` for validated vendor metadata/config snapshots, partial unique indexes for idempotency keys, and native **Row-Level Security (RLS)** for tenant isolation defense-in-depth.
  - **Prisma ORM:** Strong schema readability (`schema.prisma`), mature deterministic migrations (`prisma migrate deploy`), and generated TypeScript types.
- **Conditions & Known Risks in NestJS v12 ESM:**
  1. **Strict ESM (`nodenext`) Output:** Prisma must be configured with explicit ESM-compatible generated client imports (e.g., `prisma-client` generator outputting inside `packages/database/src/generated/prisma` with `.js` imports) and tested immediately in Phase 1 under TypeScript 6 + Vitest.
  2. **PostgreSQL RLS Friction:** Prisma does not natively propagate per-request tenant context into connection pools. Every tenant-scoped transaction using RLS must execute `SELECT set_config('app.current_tenant_id', $1, true)` inside an interactive transaction wrapped via a `TenantPrismaService` / Prisma Client Extension—combined with mandatory repository-level `WHERE tenant_id = ?` clauses.
  3. **Alternative Noted:** NestJS v12 ships first-party `@nestjs/drizzle` (zero codegen, lighter runtime, cleaner raw SQL/RLS ergonomics). We retain Prisma per the proposed stack unless Phase 1 reveals an unresolvable TypeScript 6 / ESM incompatibility, in which case `@nestjs/drizzle` is the pre-vetted fallback.

### 2.3 Validation: Zod
- **Verdict:** **Adopted (Strongly Endorsed)**.
- **Assessment:** Zod v3/v4 implements the Standard Schema specification, enabling a **single source of truth** across:
  1. NestJS HTTP request validation (`StandardSchemaValidationPipe` with `@Body({ schema })`),
  2. External vendor API response validation (never trusting untrusted third-party JSON),
  3. Webhook payload parsing,
  4. LLM structured tool input/output schemas,
  5. Environment variable validation at startup, and
  6. Next.js Control Center form validation in Phase 6.

### 2.4 Background Processing: Redis + BullMQ
- **Verdict:** **Adopted**.
- **Assessment:** Essential for decoupling synchronous API/voice paths from unreliable external systems. Use BullMQ for:
  - Asynchronous webhook event processing (acknowledge vendor webhook in <200 ms, process via worker),
  - Scheduled integration health checks (every 5–15 min per active integration),
  - Retryable post-call tasks (transcript persistence, usage/cost aggregation, CRM/PMS follow-up notifications),
  - Distributed rate-limit token buckets (Redis Lua scripts per vendor/tenant) and distributed locks (critical if/when integrating single-consumer streams like Oracle OHIP).
- **Operational Caution:** Configure Redis with `noeviction` eviction policy and AOF persistence for BullMQ queues; never share a volatile cache-only Redis instance with durable BullMQ jobs.

### 2.5 Voice Stack: Murf.ai (Finch STT + Falcon TTS) + LiveKit Agents for Node.js
- **Verdict:** **Adopted with Critical Engineering Conditions** (see ADR-002 & Section 3 below).
- **Factual Research Findings:**
  1. **Murf Falcon 2.1 (TTS):** Exposes an official bidirectional streaming WebSocket API (`wss://global.api.murf.ai/v1/speech/stream-input`, plus regional hosts including `eu-central`, `us-east`, `uk`, `in`, `uae`). Delivers ~100 ms TTFB, supports raw `PCM`, `WAV`, `MP3`, `ALAW`, `ULAW` at 8–48 kHz, and supports **`context_id` + `"clear": true`** frames for immediate barge-in cancellation without reconnecting.
  2. **Murf Finch 1.0 (STT):** Exposes an official streaming WebSocket API in two regionalized models:
     - `finch_global_1.0` at `wss://us-east.api.murf.ai/v1/transcription/stream-input` (English US/UK/AU + Western European languages),
     - `finch_indic_1.0` at `wss://in.api.murf.ai/v1/transcription/stream-input` (Indian English + Indic languages).
     Accepts binary audio frames (including native 8 kHz µ-law/A-law telephony audio and PCM) and JSON control messages; emits real-time partial transcripts and end-of-turn final transcripts with word-level timestamps.
  3. **LiveKit Plugin Gap:** Murf's official LiveKit plugin (`livekit-plugins-murf`) is **Python-only** and wraps Murf TTS—it is **not** usable in Node.js. There is currently **no** official `@livekit/agents-plugin-murf` npm package.
  4. **Custom TypeScript Adapters Are Feasible:** `@livekit/agents` for Node.js explicitly exposes abstract base classes (`stt.STT` / `stt.SpeechStream` and `tts.TTS` / `tts.SynthesizeStream`) designed for custom providers. Building `MurfFinchSTT` and `MurfFalconTTS` inside `packages/voice-murf` directly over standard WebSockets is straightforward (~400–600 LOC per adapter) and avoids splitting the platform into Python + TypeScript.
  5. **Critical Risks to Validate in Phase 4:**
     - **Nigerian English (`en-NG`) Gap:** Neither Finch 1.0 nor Falcon 2.1 lists native Nigerian English (`en-NG`) in its official language catalog. Recognition accuracy on Nigerian accents, local names/streets (e.g., *Lekki, Ikoyi, Ikeja, Wuse*), and Naira amounts must be empirically benchmarked in Phase 4 before committing to production SLA targets.
     - **Geographic Latency for Finch:** `finch_global_1.0` currently terminates in `us-east`. Audio traveling Nigeria -> LiveKit PoP -> `us-east` Finch -> LLM -> `eu-central`/`global` Falcon -> Nigeria risks pushing turn latency above the 1,200 ms conversational threshold unless carefully co-located and optimized.
     - **LiveKit Node.js Parity:** `@livekit/agents` Node.js is production-ready for core STT/LLM/TTS pipelines and Silero VAD, though cutting-edge semantic turn-detection models often land in Python first. Validate turn-taking quality during the Phase 4 voice spike.

### 2.6 AI Layer: LLM Provider Abstraction + Structured Tool Calling
- **Verdict:** **Adopted**.
- **Assessment:** Do **not** couple business logic or voice sessions to a single LLM vendor SDK. Define a strict internal `LlmProvider` interface (or wrap the Vercel AI SDK / provider-agnostic adapter layer) supporting:
  - OpenAI / Anthropic / Google Gemini behind a single streaming interface with deterministic JSON-schema tool calling (derived from Zod schemas),
  - Per-tenant model routing, temperature caps (≤ 0.2 for transactional tool use), and token-budget ceilings,
  - Strict separation between *conversational prompt* and *tool execution policy* (the LLM proposes tool calls; the NestJS Integration Gateway authorizes, validates, and executes them).

### 2.7 Frontend: Next.js + React + TypeScript + Tailwind CSS (Internal Control Center)
- **Verdict:** **Adopted (Deferred to Phase 6)**.
- **Assessment:** Mature, productive stack for the private Internal Platform Control Center (`apps/control-center`). Consumes strictly typed REST/OpenAPI endpoints from `apps/api` (sharing Zod DTO types via `packages/contracts`). Must **not** connect directly to PostgreSQL or external vendor APIs—all control-plane actions flow through `apps/api` so RBAC, audit logging, and credential encryption remain centralized.

### 2.8 Monitoring & Observability: OpenTelemetry + Sentry (+ `@nestjs/observe` Evaluation)
- **Verdict:** **Adopted with Consolidation Rule**.
- **Assessment:**
  - **OpenTelemetry (OTel):** Mandatory vendor-neutral telemetry standard across `apps/api`, `apps/voice-worker`, BullMQ workers, and outbound HTTP/WebSocket calls so a single `traceId` follows a phone call from SIP ingress -> Murf Finch -> LLM -> Integration Gateway -> External PMS -> Murf Falcon.
  - **Sentry:** Adopted for structured exception aggregation, source-mapped stack traces, release regressions, and on-call alerts—configured with strict PII scrubbing (`beforeSend` stripping phone numbers, guest emails, tokens, and transcripts).
  - **Existing `@nestjs/observe` Integration:** The workspace already includes `@nestjs/observe` v0.3.0. In Phase 1, run a quick compatibility check to confirm whether `@nestjs/observe` exports/coexists cleanly with OTel spans in `apps/api` or whether to standardize on OTel OTLP exporters (or NestJS Observe as the OTel backend for `apps/api`) so dual instrumentation never duplicates spans or inflates memory.

### 2.9 Infrastructure & Repository: pnpm + Turborepo + Docker + Managed Cloud + GitHub Actions
- **Verdict:** **Adopted**.
- **Assessment:**
  - **pnpm + Turborepo:** Ideal for sharing `packages/contracts`, `packages/integration-sdk`, `packages/database`, and `packages/voice-murf` with deterministic lockfiles and cached builds/tests.
  - **Docker + Managed Cloud:** Run PostgreSQL (managed RDS/Neon/Supabase-equivalent with KMS & automated backups) and Redis (managed Upstash/ElastiCache with AOF persistence). Deploy `apps/api` and `apps/voice-worker` as containerized services (Fly.io / AWS ECS Fargate / Railway / Render) in regions minimizing latency to both target customers (EU-West / Africa edge) and LiveKit Media PoPs.
  - **GitHub Actions:** Enforce `oxlint`, `tsc --noEmit`, `vitest run` (unit + integration + contract tests), Prisma schema/migration validation, and container build checks on every PR.

---

## 3. Custom Murf TypeScript Adapter Complexity Assessment

Because `livekit-plugins-murf` is Python-only, we must author two custom adapters in `packages/voice-murf`. Here is the honest engineering risk breakdown:

| Component | Technical Scope | Complexity | Key Risks & Mitigations |
| :--- | :--- | :--- | :--- |
| **`MurfFinchSTT`** (`stt.STT` / `stt.SpeechStream`) | Maintain authenticated WebSocket to `wss://us-east.api.murf.ai/v1/transcription/stream-input`, downsample/frame LiveKit PCM `AudioFrame`s into binary frames (or 8 kHz µ-law), parse interim/final JSON transcript frames, map to `stt.SpeechEvent`. | **Medium** (3–5 eng-days) | Audio sample-rate mismatch (LiveKit rooms default 48 kHz; Finch expects telephony/PCM rates) -> use deterministic PCM resampler (`AudioResampler` from `@livekit/rtc-node`). Silent disconnects during long calls -> send keepalive/heartbeat & reconnect with bounded backoff. |
| **`MurfFalconTTS`** (`tts.TTS` / `tts.SynthesizeStream`) | Maintain persistent WebSocket to `wss://global.api.murf.ai/v1/speech/stream-input`, send voice config (`voice_id`, `model: falcon-2.1`, `format: PCM`, `sample_rate: 24000`), stream LLM text tokens tagged with per-turn `context_id`, decode incoming binary/base64 PCM chunks into `AudioFrame`s. | **Medium** (3–5 eng-days) | **Barge-in race conditions:** When user interrupts, immediately send `{ context_id, clear: true }`, discard in-flight buffered frames for stale `context_id`, and emit stream completion cleanly. **Chunk framing:** Buffer partial PCM samples so every emitted `AudioFrame` aligns on 16-bit sample boundaries (avoiding audible clicks/static). |
| **Shared WebSocket Resilience** | Connection pooling/warmup at call start, structured latency metrics (TTFB, jitter, dropped frames), graceful fallback error events. | **Low–Medium** (2 eng-days) | Pre-warm Murf WebSockets when SIP room joins (before greeting) to hide TLS/WS handshake latency (~150–300 ms). |

**Why Python Is NOT Justified Yet:** Writing ~800–1,000 lines of well-tested TypeScript WebSocket adapters is dramatically cheaper to maintain over 18 months than operating a dual-language (NestJS TypeScript + Python LiveKit) monorepo, duplicating Zod/Pydantic tool contracts, and debugging cross-language serialization bugs.

---

## 4. Service Boundaries & Dependency Rules

Strict module boundaries prevent vendor logic from leaking across the platform:

1. **Controllers / Gateways (`apps/api`):** HTTP routing, auth guard enforcement, Zod input validation, response serialization only. **Zero business logic, zero direct Prisma calls, zero vendor HTTP calls.**
2. **Core Domain Modules (`tenants`, `integrations`, `credentials`, `audit`, `webhooks`, `usage`):** Own business rules, tenant isolation checks, idempotency enforcement, and database persistence via repositories.
3. **Integration Gateway (`integration-gateway` module):** The **sole** entry point for executing external business operations. Resolves tenant integration config -> checks capability matrix -> checks tenant permissions -> retrieves decrypted credential via short-lived in-memory lease -> invokes vendor adapter -> validates normalized output -> writes immutable audit record.
4. **Vendor Adapters (`packages/adapters/*`):** Stateless, pure-TypeScript vendor translators implementing shared domain contracts (e.g., `HotelOperations`). Never access our PostgreSQL database directly; receive scoped credentials and `ExecutionContext` (timeout, traceId, idempotencyKey) via method arguments.
5. **AI Orchestration (`ai-orchestration` module):** Maps tenant-approved capabilities to LLM tools, enforces read/write confirmation policies, manages fallback/escalation rules, and invokes the **Integration Gateway**—never calls vendor adapters directly.
6. **Voice Runtime (`apps/voice-worker`):** Manages LiveKit rooms, VAD, Murf Finch STT, Murf Falcon TTS, and conversational turn-taking. Communicates with `apps/api` over authenticated internal service APIs (short-lived JWT / mTLS) for session bootstrap, tool calls, and call lifecycle events.
7. **Internal Control Center (`apps/control-center`):** Admin-only UI calling `/admin/v1/*` on `apps/api`. Zero direct database or vendor access.

---

## 5. Suggested Initial Repository Structure

When Phase 1 initializes the `pnpm` + Turborepo monorepo, relocate the existing NestJS starter into `apps/api` and adopt the following structure:

```text
nexus-ai-work-demo/
├── .github/
│   └── workflows/
│       └── ci.yml                      # Lint, typecheck, unit/integration/contract tests
├── docs/
│   └── planning/                       # Authoritative architecture & planning docs (this package)
├── apps/
│   ├── api/                            # NestJS v12 ESM Modular Monolith (relocated starter)
│   │   ├── src/
│   │   │   ├── main.ts
│   │   │   ├── app.module.ts
│   │   │   ├── common/                 # Guards, interceptors, pipes, correlation IDs, errors
│   │   │   └── modules/
│   │   │       ├── auth/               # Admin & internal service authentication/RBAC
│   │   │       ├── tenants/            # Tenant lifecycle & configuration
│   │   │       ├── credentials/        # Envelope encryption, secret references, rotation
│   │   │       ├── integrations/       # Integration registry, capability discovery, health
│   │   │       ├── gateway/            # Unified operation execution, idempotency, retries
│   │   │       ├── webhooks/           # Signature verification, raw ingress, BullMQ dispatch
│   │   │       ├── audit/              # Append-only audit logging & query service
│   │   │       ├── orchestration/      # Phase 3: LLM abstraction, tool policy, escalation
│   │   │       ├── calls/              # Phase 5: Call sessions, transcripts, handoffs
│   │   │       └── usage/              # Phase 5–6: Metering, cost & billing aggregation
│   │   └── test/                       # E2E API & tenant isolation test suites
│   ├── voice-worker/                   # Phase 4: Standalone Node.js @livekit/agents worker
│   │   └── src/
│   │       ├── index.ts                # Worker entrypoint & room dispatch
│   │       ├── session/                # AgentSession wiring, barge-in, tool bridge to apps/api
│   │       └── telemetry/              # Latency metrics (STT/LLM/TTS TTFB)
│   ├── mock-pms/                       # Phase 1: Standalone HTTP mock external PMS server (test harness ONLY)
│   │   └── src/                        # Deterministic availability, rates, booking, fault-injection
│   └── control-center/                 # Phase 6: Private Next.js internal operations dashboard
│       └── src/
├── packages/
│   ├── contracts/                      # Shared Zod schemas, normalized domain types, error codes
│   │   └── src/
│   │       ├── errors.ts               # Normalized IntegrationError hierarchy
│   │       ├── capabilities.ts         # Capability discovery & unsupported-op descriptors
│   │       └── domains/
│   │           ├── hotel.ts            # HotelOperations contract & canonical DTOs
│   │           ├── clinic.ts           # Future stub interface (not implemented in Phase 1)
│   │           └── logistics.ts        # Future stub interface (not implemented in Phase 1)
│   ├── database/                       # Prisma schema, migrations, TenantPrismaService, RLS helpers
│   ├── integration-sdk/                # BaseHttpClient, retry/backoff, circuit breaker, rate limiter
│   ├── adapters/
│   │   ├── mock-hotel/                 # Phase 1: Adapter talking to apps/mock-pms (clearly marked SIMULATED)
│   │   └── mews/                       # Phase 2: First real production-track adapter (Mews Connector API)
│   ├── voice-murf/                     # Phase 4: Custom TypeScript MurfFinchSTT & MurfFalconTTS plugins
│   └── tsconfig/                       # Shared strict ESM TypeScript configs
├── docker/
│   └── docker-compose.dev.yml          # Local PostgreSQL 16 + Redis 7 + optional LiveKit dev server
├── package.json                        # Root workspace scripts
├── pnpm-workspace.yaml
├── turbo.json
└── AGENTS.md
```

---

## 6. Key Architectural Trade-Offs Summarized

| Decision Area | Chosen Approach | Trade-Off Accepted | Why Worth It |
| :--- | :--- | :--- | :--- |
| **Core Backend Topology** | Modular Monolith (`apps/api`) + Separate Voice Process (`apps/voice-worker`) | Requires internal HTTP/JWT hop between voice worker and API for tool calls (~5–15 ms local network). | Keeps media/WebRTC crashes and VAD CPU spikes completely isolated from core transactional APIs and prevents credentials from entering voice workers. |
| **Voice Runtime Language** | 100% TypeScript (`@livekit/agents` + custom Murf WS adapters) | Must author and maintain `MurfFinchSTT` and `MurfFalconTTS` ourselves. | Eliminates Python runtime, preserves end-to-end Zod type safety, cuts DevOps surface area in half. |
| **Database ORM** | PostgreSQL + Prisma ORM with explicit RLS helper | Slightly more boilerplate for PostgreSQL `SET LOCAL` RLS than raw Drizzle SQL. | Honors proposed stack, superior declarative migrations, clear schema documentation for multi-developer teams. |
| **Vendor Sync Model** | Live API reads (with short 15–60s optional cache for rates/metadata) + webhook invalidation | Subject to vendor API latency and rate limits during calls. | Preserves the golden rule: **customer's system is the source of truth**; we never build a shadow PMS database that drifts out of sync. |
