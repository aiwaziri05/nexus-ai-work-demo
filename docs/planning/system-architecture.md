# System Architecture Specification

This document defines the end-to-end system topology, runtime communication flows, integration gateway architecture, and real-time Murf + LiveKit voice pipeline.

---

## 1. High-Level System Architecture Diagram

```mermaid
flowchart TB
    subgraph ExternalChannels["External Channels & Callers"]
        Caller["Phone Caller / PSTN"]
        SIP["SIP Trunk Provider\n(Telnyx / Twilio / Local NG SIP)"]
        Operator["Internal Operations Team\n(FDE / Support / Admin)"]
    end

    subgraph VoicePlane["Real-Time Voice Plane (Phases 4-5)"]
        LK["LiveKit Server & SIP Gateway\n(WebRTC / SRTP Media)"]
        VW["Voice Worker\n(apps/voice-worker: Node.js + @livekit/agents)"]
        VAD["Silero VAD\n(Turn Detection & Barge-In)"]
        Finch["Murf Finch 1.0\n(Streaming STT WebSocket)"]
        Falcon["Murf Falcon 2.1\n(Streaming TTS WebSocket)"]
    end

    subgraph ControlUI["Internal Platform Control Center (Phase 6)"]
        NextUI["Next.js Admin Dashboard\n(apps/control-center)"]
    end

    subgraph CorePlatform["Core AI Automation Platform (apps/api: NestJS v12 Modular Monolith)"]
        API["HTTP / Webhook Ingress\n(Auth, Rate Limit, Zod Validation)"]
        Orch["AI Orchestration & Tool Policy Engine\n(Phase 3)"]
        Gateway["Integration Gateway\n(Capability Check, Idempotency, Retries)"]
        AdapterReg["Vendor Adapter Registry\n(MockHotel | Mews | Cloudbeds...)"]
        Vault["Credential Vault Service\n(AES-256-GCM Envelope Encryption)"]
        WH["Webhook Processor & Health Probes"]
        Audit["Audit, Call & Usage Metering Service"]
    end

    subgraph DataInfra["Data & Async Infrastructure"]
        PG[("PostgreSQL 16\n(Prisma + Tenant RLS)")]
        Redis[("Redis 7 + BullMQ\n(Queues, Rate Limits, Locks)")]
        KMS["Cloud KMS / Master Key\n(DEK Wrapping)"]
        LLM["LLM Provider Abstraction\n(OpenAI / Anthropic / Gemini)"]
        Obs["Observability\n(OpenTelemetry + Sentry)"]
    end

    subgraph CustomerSystems["Customer Operational Software (Source of Truth)"]
        Mews["Mews Connector API\n(Phase 2 First Target)"]
        OtherPMS["Cloudbeds / Clinics / Logistics\n(Future Adapters)"]
        MockPMS["Mock PMS Harness\n(Phase 1 Test Only)"]
    end

    Caller <--> SIP
    SIP <-->|"SIP/TLS + SRTP"| LK
    LK <-->|"WebRTC Audio Frames"| VW
    VW --> VAD
    VW <-->|"Binary Audio / JSON Transcripts"| Finch
    VW <-->|"Text Chunks + context_id / PCM Audio"| Falcon
    VW <-->|"Authenticated Internal API"| API

    Operator --> NextUI
    NextUI -->|"Admin RBAC REST API"| API

    API --> Orch
    API --> WH
    Orch <-->|"Streaming + Tool Schemas"| LLM
    Orch -->|"Authorized Capability Call"| Gateway
    Gateway --> Vault
    Vault <--> KMS
    Gateway --> AdapterReg
    Gateway --> Audit
    WH --> Redis
    Redis --> Gateway

    AdapterReg <-->|"HTTPS / Normalized DTOs"| Mews
    AdapterReg <-->|"HTTPS / Normalized DTOs"| OtherPMS
    AdapterReg <-.->|"Dev/CI Only"| MockPMS
    Mews -->|"Webhooks"| API

    CorePlatform --> PG
    CorePlatform --> Redis
    CorePlatform -.->|"Traces & Scrubbed Errors"| Obs
    VW -.->|"Voice Latency Metrics"| Obs
```

---

## 2. Environment Separation & Security Boundaries

### 2.1 Core AI Automation Platform (`apps/api` + `apps/voice-worker`)
- **Trust Zone 1 (Public Ingress):** Terminates TLS, validates webhook signatures/tokens, verifies internal service JWTs and admin bearer tokens, enforces per-tenant rate limits (`@nestjs/throttler` + Redis), and strips untrusted headers.
- **Trust Zone 2 (Core Backend — `apps/api`):** Holds database connections, KMS access to unwrap per-tenant Data Encryption Keys (DEKs), vendor adapter execution, and immutable audit writes.
- **Trust Zone 3 (Voice Media Workers — `apps/voice-worker`):** Holds **only** LiveKit credentials, Murf API key, and a scoped short-lived internal token to call `apps/api`. **Never holds database credentials, KMS permissions, or external customer PMS credentials.** If a voice worker is compromised, blast radius is strictly limited to active call sessions and the tenant's explicitly permitted tool endpoints.

### 2.2 Internal Platform Control Center (`apps/control-center`)
- Runs on a separate internal domain (e.g., `admin.internal.platform`), protected by MFA-enforced internal authentication and IP/VPN restrictions in production.
- Never displays raw decrypted external credentials after initial entry (write-only secret fields with masked previews and rotation timestamps).
- Clearly segregated from customer operational systems: internal operators can view call records, integration status, and masked configuration, never edit hotel room inventory or medical records directly.

---

## 3. Core Communication Flows

### 3.1 Phase 1–2 Flow: Backend Integration Execution (No Voice/UI)

This is the foundational flow validated first in Phases 1 and 2:

```mermaid
sequenceDiagram
    autonumber
    participant Caller as Requesting Service / Test Runner
    participant API as NestJS Integration API
    participant GW as Integration Gateway
    participant Vault as Credential Vault + KMS
    participant RL as Redis Rate Limiter & Idempotency
    participant Adapter as Vendor Adapter (Mock / Mews)
    participant Ext as External PMS API
    participant DB as PostgreSQL (Audit & State)

    Caller->>API: POST /v1/tenants/:tenantId/operations/hotel.checkAvailability\n(X-Idempotency-Key, Zod-validated payload)
    API->>GW: executeOperation(tenantId, capability, payload, ctx)
    GW->>DB: Load tenant integration, enabled capabilities & policies
    GW->>GW: Verify capability is supported & enabled for tenant
    GW->>RL: Check idempotency key (for writes) & vendor rate-limit bucket
    GW->>Vault: Unwrap tenant DEK & decrypt vendor credential in memory
    GW->>Adapter: checkAvailability(normalizedInput, credential, execCtx)
    Adapter->>Ext: Vendor-specific HTTPS request (timeout + correlation ID)
    Ext-->>Adapter: Raw vendor JSON response (or HTTP 429/5xx)
    Adapter->>Adapter: Validate raw response with Zod & normalize to canonical DTO
    Adapter-->>GW: NormalizedResult (or NormalizedIntegrationError)
    GW->>DB: Append immutable IntegrationAuditLog (scrubbed metadata, latency, status)
    GW-->>API: Canonical response + traceId
    API-->>Caller: 200 OK (or normalized 4xx/5xx error envelope)
```

### 3.2 Phase 3–5 Flow: Live Voice Call to External Business Operation

```mermaid
sequenceDiagram
    autonumber
    participant Guest as Hotel Guest (Phone)
    participant LK as LiveKit SIP & Room
    participant VW as Voice Worker (@livekit/agents)
    participant Finch as Murf Finch (STT)
    participant API as Core API + AI Orchestrator
    participant LLM as LLM Provider
    participant GW as Integration Gateway -> Mews PMS
    participant Falcon as Murf Falcon (TTS)

    Guest->>LK: Dials hotel phone number (+234...)
    LK->>VW: Dispatch agent to room (metadata: dialedNumber, callerId)
    VW->>API: POST /internal/v1/calls/bootstrap (resolve tenant, agent prompt, allowed tools)
    API-->>VW: Tenant agent config, greeting, sessionToken
    VW->>Finch: Pre-warm WebSocket (finch_global_1.0)
    VW->>Falcon: Pre-warm WebSocket (falcon-2.1, voice_id)
    VW->>Falcon: Synthesize greeting (context_id="turn-0")
    Falcon-->>VW: PCM audio stream -> LiveKit -> Guest

    Guest->>LK: "Do you have a deluxe room available this Friday for 2 nights?"
    LK->>VW: AudioFrames -> Silero VAD + Finch WebSocket
    Finch-->>VW: Interim transcripts -> Final transcript (end-of-turn)
    VW->>API: POST /internal/v1/calls/:callId/turn (transcript)
    API->>LLM: Messages + Tenant System Prompt + Allowed Read Tool Schemas
    LLM-->>API: Tool Call: hotel_check_availability(checkIn, checkOut, guests)
    API->>API: Policy Engine validates tool permission & Zod args
    API->>GW: Execute hotel.checkAvailability via Mews Adapter
    GW-->>API: Normalized rooms + verified prices (or graceful error)
    API->>LLM: Tool result (grounded operational facts)
    LLM-->>API: Streamed spoken response text
    API-->>VW: Streamed response chunks (SSE / chunked stream)
    VW->>Falcon: Stream text chunks (context_id="turn-1")
    Falcon-->>VW: PCM audio chunks -> LiveKit -> Guest

    Note over Guest,Falcon: Barge-In Handling: Silero VAD detects caller speech, sends context_id turn-1 clear=true to Falcon, and flushes audio track.
```

---

## 4. Integration Gateway Pipeline Internals

Every outbound operation passes through a deterministic 9-stage pipeline inside `apps/api/src/modules/gateway/`:

1. **Tenant & Auth Context Verification:** Confirms authenticated caller/service has authority for `tenantId`.
2. **Integration Lookup & Status Gate:** Verifies an `ACTIVE` integration exists for the target domain (`hotel`, `clinic`, etc.) and is not `PAUSED` or `CIRCUIT_OPEN`.
3. **Capability Discovery & Permission Gate:** Checks both (a) adapter capability support (`adapter.getCapabilities()`) and (b) tenant-level policy (`allowedOperations`, `readOnlyMode`, `requiresHumanConfirmation`). Unsupported operations return a normalized `CAPABILITY_NOT_SUPPORTED` error before any network call.
4. **Input Validation:** Validates canonical input against the domain Zod schema in `packages/contracts`.
5. **Idempotency Guard (Write Operations):** Checks `(tenantId, operation, idempotencyKey)` in PostgreSQL/Redis. Replayed requests with matching payload hash return the stored result without calling the vendor; mismatched payload hashes return `409 IDEMPOTENCY_CONFLICT`.
6. **Distributed Rate-Limit & Circuit Breaker:** Acquires a token from the tenant/vendor Redis sliding-window limiter (e.g., respecting Mews' 200 req/30s or Cloudbeds' 10 req/s) and checks circuit breaker state (`CLOSED` / `HALF_OPEN` / `OPEN`).
7. **Just-In-Time Credential Decryption:** Decrypts the tenant's vendor credential in memory via `CredentialVaultService`; never logs, caches in Redis unencrypted, or passes into error stacks.
8. **Adapter Execution with Timeout & Retry Policy:**
   - Strict connect + response timeouts (e.g., 5s for voice-path reads, 10s for writes).
   - Bounded exponential backoff with jitter **only** for transient errors (`429`, `502`, `503`, `504`, network reset) and **never** retries non-idempotent writes after a read timeout (avoids duplicate bookings!).
9. **Output Validation, Error Normalization & Audit Commit:** Validates adapter output against canonical Zod schema, normalizes any vendor error into `IntegrationError`, records structured latency/status in `integration_audit_logs`, and returns the canonical envelope.

---

## 5. Voice Runtime Architecture (`apps/voice-worker` + `packages/voice-murf`)

### 5.1 Real-Time Latency Budget (Target: < 1,200 ms End-to-End Turn Latency)

| Stage | Target Budget | Key Optimization |
| :--- | :--- | :--- |
| PSTN / SIP -> LiveKit Media Ingress | ~80–150 ms | Co-locate LiveKit edge / SIP PoP as close to West Africa / EU-West as carrier allows. |
| VAD End-of-Turn + Murf Finch Finalization | ~250–400 ms | Stream audio continuously over pre-warmed WebSocket; tune VAD silence threshold (~400–500 ms). |
| LLM Time-to-First-Token (without tool call) | ~250–350 ms | Compact system prompts, low-latency streaming models (e.g., `gpt-4o-mini` / `gemini-2.5-flash` / `claude-haiku`), stream sentences immediately. |
| Murf Falcon TTS Time-to-First-Byte | ~100–180 ms | Pre-warmed `wss://global.api.murf.ai/v1/speech/stream-input` (or `eu-central`), raw `PCM` format to avoid MP3 decode overhead. |
| **Total Conversational Turn (No Tool)** | **~700–1,080 ms** | Within natural human turn-taking tolerance. |
| **Tool-Call Turn (e.g., PMS Check)** | **+500–1,500 ms** | Emit natural spoken filler (*"Let me check availability for Friday right now..."*) via Falcon **in parallel** with the PMS API call so callers never experience dead air. |

### 5.2 Audio Format Pipeline
- **Inbound (Caller -> Finch):** LiveKit room publishes 48 kHz mono PCM `AudioFrame`s -> `AudioResampler` converts to 16 kHz 16-bit PCM (or 8 kHz µ-law for telephony parity) -> chunked into 20 ms binary frames sent to Finch WebSocket.
- **Outbound (Falcon -> Caller):** Request `format: "PCM"`, `sample_rate: 24000`, `channel_type: "MONO"` from Falcon -> frame buffer aligns bytes to 10 ms / 20 ms `Int16Array` boundaries -> published as LiveKit `AudioFrame`s.

### 5.3 Failure Modes & Human Escalation
- **Murf WebSocket Drop Mid-Call:** Automatic single fast reconnect (<1s); if reconnect fails, play pre-cached local fallback audio (*"I'm experiencing a brief connection issue—let me transfer you to our front desk"*) and trigger SIP cold/warm transfer to the tenant's configured escalation phone number.
- **PMS Timeout / Unavailable:** Integration Gateway returns normalized `UPSTREAM_UNAVAILABLE`; AI Orchestrator instructs the agent to apologize transparently, collect callback details if configured, or escalate to a human—**never** guess availability or rates.
- **Sensitive Operation Confirmation:** Any state-mutating tool (`createReservation`, `cancelReservation`) requires an explicit two-step confirmation loop (summarize all parameters aloud -> obtain explicit affirmative caller confirmation -> pass unique `idempotencyKey` tied to `(callId, turnId)`).
