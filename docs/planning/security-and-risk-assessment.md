# Security, Privacy & Risk Assessment

This document establishes the threat model, multi-tenant security controls, credential protection architecture, AI action safeguards, privacy/compliance posture, and prioritized technical risk register.

---

## 1. Threat Model & Core Security Invariants

Because our platform bridges untrusted public telephone callers (via LLM + voice) directly into private customer operational systems (hotel PMS, clinic software, logistics dispatch), the security blast radius is high. Five security invariants are non-negotiable:

1. **Strict Tenant Isolation:** No bug, prompt injection, or misconfigured query may expose Tenant A's credentials, operational data, or call transcripts to Tenant B.
2. **Least-Privilege Process Separation:** `apps/voice-worker` (exposed to real-time media and untrusted caller audio) never holds PostgreSQL credentials, KMS access, or raw external PMS secrets.
3. **LLM Is Untrusted Input:** Treat every LLM tool call and argument as untrusted input—equivalent to a public internet request. All authorization, capability checks, schema validation, and write-confirmation gates are enforced deterministically in `apps/api`.
4. **Never Persist Unencrypted Secrets:** External vendor credentials exist in plaintext **only** transiently in process memory inside `apps/api` during an outbound adapter call, never in DB plaintext, Redis, Sentry, OpenTelemetry spans, or log streams.
5. **Source-of-Truth Integrity:** The AI assistant never invents operational facts and starts every new customer integration in `read_only_mode = true`.

---

## 2. Security Controls by Domain

### 2.1 Multi-Tenant Isolation
- **Application Layer:** Explicit `tenantId` required on every repository call; internal service JWTs issued to `apps/voice-worker` are scoped strictly to a single `(tenantId, callSessionId)` pair with short TTL (15 min, refreshed per active call).
- **Database Layer:** PostgreSQL Row-Level Security (`ENABLE` + `FORCE ROW LEVEL SECURITY`) on all tenant-owned tables with transaction-local `set_config('app.current_tenant_id', ..., true)` under a non-superuser DB role.
- **Cryptographic Layer:** AES-256-GCM AAD binds every encrypted credential blob to `tenant_id:integration_id:key_version`.

### 2.2 API Authentication & RBAC
- **Internal Service-to-Service (`apps/voice-worker` -> `apps/api`):** Asymmetric signed short-lived JWTs (Ed25519 / RS256) or private-network mTLS with audience (`aud: core-api`), `tenantId`, and `callSessionId` claims.
- **Internal Control Center (`/admin/v1/*`):** Authenticated internal staff sessions with mandatory MFA, short session lifetimes, and strict server-side RBAC:
  - `SUPER_ADMIN`: Full access including tenant deletion, RBAC management, and KMS key rotation triggers.
  - `FDE_ENGINEER`: Tenant onboarding, write-only credential entry/rotation, integration testing, agent config editing, and health diagnostics.
  - `OPS_SUPPORT`: Read-only call timelines (PII-masked), health status, dead-letter webhook inspection.
  - `FINANCE_VIEWER`: Usage, cost, and subscription analytics only; zero access to credentials, prompts, or transcripts.

### 2.3 Secret Management & Encrypted Credentials
- **Platform Secrets** (`MURF_API_KEY`, `LIVEKIT_API_SECRET`, `LLM_API_KEY`, `DATABASE_URL`, KMS credentials): Injected at runtime via Cloud Secrets Manager (AWS Secrets Manager / Vault); never committed to Git (enforced via `gitleaks` in GitHub Actions).
- **Customer Integration Credentials** (Mews `AccessToken`, Cloudbeds OAuth refresh/access tokens, etc.):
  - Stored in `credential_records` using **AES-256-GCM Envelope Encryption** wrapped by a Cloud KMS Customer Managed Key (CMK).
  - Write-only in Admin APIs: `POST/PUT` accepts secrets over TLS and returns only `{ credentialId, maskedHint, keyVersion, rotatedAt }`.
  - OAuth token refresh uses a Redis distributed lock (`lock:oauth-refresh:{integrationId}`) to prevent concurrent refresh-token invalidation races.
  - Automatic log redaction middleware scrubs Authorization headers, `api_key`, `ClientToken`, `AccessToken`, `client_secret`, and credit-card-like patterns across Pino/NestJS logs, OTel attributes, and Sentry `beforeSend`.

### 2.4 AI Action Permissions & Prompt-Injection Defense
- **Dynamic Tool Allowlisting:** If a tenant is in `read_only_mode` or a capability is disabled, the tool schema is **never sent to the LLM** AND the Integration Gateway independently rejects it (`PERMISSION_DENIED`).
- **Two-Step Server-Side Confirmation for Writes:** Sensitive operations (`createReservation`, `cancelReservation`) cannot be executed in a single LLM turn. Turn 1 generates a pending `ConfirmationIntent` (storing exact parameters and a short-lived HMAC token); Turn 2 requires explicit caller affirmation before `apps/api` unlocks execution with a deterministic `idempotencyKey`.
- **Untrusted PMS Data Sanitization:** External guest notes or room descriptions fetched from a PMS could contain indirect prompt injections. All tool return payloads are serialized inside strict structured JSON wrappers with explicit data-only system instructions.
- **No Payment Card Collection Over Voice (Initial Scope):** The AI assistant must **never** ask callers for raw PAN/CVV credit card numbers. If a booking requires prepayment, send an official PMS payment link (if supported) or escalate to a human agent to remain completely outside PCI-DSS Cardholder Data Environment (CDE) scope.

### 2.5 Webhook Security, Rate Limiting, Retries & Timeouts
- **Webhook Verification:** Raw-body HMAC-SHA256 verification (`crypto.timingSafeEqual`) + replay timestamp check (≤ 5 min) for signing vendors; high-entropy per-tenant secret URL token + mandatory authoritative API re-fetch for non-HMAC vendors (such as Mews Connector General Webhooks).
- **Rate Limiting:** Dual-layer throttling:
  1. Inbound protection via `@nestjs/throttler` (Redis-backed) per IP, per tenant, and per webhook endpoint.
  2. Outbound vendor quota protection via Redis sliding-window limiters per `(vendorKey, accessTokenHash)` so we never trigger Cloudbeds IP bans or Mews 429 storms.
- **Retries & Timeouts:**
  - Strict timeouts (`5s` voice-path reads, `10s` writes, `15s` background syncs).
  - Exponential backoff with full jitter **only** on retryable errors (`429`, `502`, `503`, `504`, connection reset).
  - **Zero automatic retries on write timeouts** unless the vendor natively guarantees idempotency on our client-supplied key; otherwise log as `AMBIGUOUS_WRITE` and escalate/reconcile.
  - Per-integration Circuit Breaker (`CLOSED` -> `OPEN` after 5 consecutive upstream 5xx/timeout failures -> `HALF_OPEN` probe after 30s).

### 2.6 Privacy, Consent & Data Retention (NDPA / GDPR Aligned)
- **Customer Consent:** Every inbound phone call plays a configurable opening disclosure (*"Hello, you're speaking with the AI assistant for [Hotel Name]. This call may be transcribed for booking accuracy and quality..."*) before collecting personal data. Callers may request a human immediately at any point.
- **Data Minimization:** Store masked caller numbers in standard logs (`+23480****1234`), encrypt transcripts at rest with per-tenant `transcript_expires_at` (default 30 days), and never retain raw call audio recordings unless explicitly enabled by contract with legal consent.
- **Right to Erasure & Retention Automation:** Scheduled BullMQ retention job purges expired `encrypted_transcript` blobs and PII fields automatically while retaining anonymized `usage_records` and `integration_audit_logs` required for billing and security forensics.
- **Compliance Alignment:** Designed to align with **Nigeria Data Protection Act (NDPA 2023)** and **EU GDPR** (data minimization, lawful basis/consent, cross-border transfer transparency to Murf/LLM sub-processors, breach auditability).

---

## 3. Prioritized Technical & Operational Risk Register

| ID | Risk | Likelihood | Impact | Mitigation Strategy | Trigger / Owner |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **R-01** | **Nigerian English (`en-NG`) WER / pronunciation shortfall on Murf Finch & Falcon** (not officially listed in Murf catalog) | **High** | **High** | Keep Murf as mandatory Phase 4 provider; execute rigorous 30+ prompt Nigerian English benchmark; enforce conversational readback confirmation of dates/names/numbers; keep `SpeechProvider` abstraction clean so a secondary STT/TTS fallback can be enabled per tenant if WER gate (>20% entity error) fails. | Phase 4 Benchmark Gate (Voice Lead) |
| **R-02** | **High end-to-end voice latency from West Africa to Murf Finch `us-east`** (~150–250 ms RTT before inference) | **High** | **High** | Pre-warm WebSockets on room join; use regional Falcon endpoint (`eu-central`/`global`); stream raw PCM; play natural spoken filler during PMS tool calls; evaluate Murf EU/private AWS SageMaker Finch deployment if RTT breaks `< 1,200 ms` p50 budget. | Phase 4 Latency Profiling (Voice Lead) |
| **R-03** | **Custom TypeScript Murf WebSocket adapters (`packages/voice-murf`) barge-in or framing bugs** | **Medium** | **High** | Strict `context_id` epoch tracking + `{ clear: true }` flushing; deterministic 16-bit PCM sample-boundary buffer; comprehensive mock-WebSocket unit & replay tests before live telephony. | Phase 4 Implementation (Voice Lead) |
| **R-04** | **Duplicate hotel reservations under retries or double confirmations** | **Medium** | **Critical** | Mandatory `X-Idempotency-Key` persisted in PostgreSQL with payload hash check; never auto-retry timed-out writes; two-step server-side confirmation state machine; Mews Demo replay tests. | Phases 1–3 (Backend Lead) |
| **R-05** | **Cross-tenant data or credential leakage** | **Low** | **Critical** | Three-layer isolation: explicit `tenantId` repos + PostgreSQL `FORCE RLS` (non-superuser role) + AES-256-GCM AAD bound to `tenantId`; mandatory cross-tenant negative tests in CI. | Phase 1 & Phase 7 Audit (Security / Backend Lead) |
| **R-06** | **Vendor API schema drift silently breaking availability or pricing** | **Medium** | **High** | Strict Zod validation on every external API response; fail fast with `SCHEMA_DRIFT_ERROR`, open alert immediately, and escalate callers to human instead of quoting corrupted numbers. | Phase 1–2 (Integration Lead) |
| **R-07** | **External PMS partner certification or Nigerian `+234` SIP DID KYC delays** | **High** | **Medium** | Start Mews Partner ID + Cloudbeds partner application in Phase 1–2; initiate Nigerian SIP carrier KYC paperwork during Phase 3 (2 months before Phase 5). | Phases 1–3 (FDE / Ops Lead) |
| **R-08** | **Prisma ORM friction with NestJS v12 `nodenext` ESM or PostgreSQL RLS** | **Medium** | **Medium** | Validate Prisma generated client + `TenantPrismaService` RLS transaction pattern on Day 1 of Phase 1; pre-approved fallback to `@nestjs/drizzle` if blocked. | Phase 1 Sprint 1 (Backend Lead) |
| **R-09** | **AI hallucinating availability/rates or obeying prompt injection** | **Medium** | **Critical** | Server-side tool allowlisting, `read_only_mode` default, low LLM temperature (≤0.2), structured tool outputs, automated prompt-injection & PMS-outage eval suite in CI. | Phase 3 Eval Suite (AI Lead) |
| **R-10** | **Runaway LLM/Murf/Telephony spend from abusive or looped calls** | **Medium** | **High** | Hard call max-duration cap (e.g., 15 min), max tool calls per turn (3), per-tenant daily spend circuit breakers, real-time usage metering alerts. | Phases 3–6 (Platform Lead) |
