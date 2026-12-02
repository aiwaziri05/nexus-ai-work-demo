# AI Business Automation & Integration Platform — Engineering Planning Package

> **Document Status:** Authoritative Planning Blueprint (Phase 0 Deliverable)  
> **Repository Baseline:** `nexus-ai-work-demo` (NestJS v12 ESM + TypeScript 6 + Vitest)  
> **Primary Execution Rule:** Build and prove the **Backend Integration Layer** before building the Voice Runtime, Telephony Layer, or Internal Control Center UI.

---

## 1. Project Vision

We are building a production-oriented **AI Business Automation and Integration Platform** that enables businesses—starting with **hotels (PMS)** and expanding to **clinics (EMR/HMS)**, **logistics (dispatch/TMS)**, and **real estate (CRM)**—to connect intelligent AI voice assistants directly to their existing operational software.

### Non-Negotiable Product Principles

1. **Integration First, Never Replacement:** We are **not** building replacement hotel PMS, clinic management, logistics dispatch, or CRM software. The customer's existing operational system remains the **single source of truth**.
2. **Forward-Deployed Engineering (FDE) Delivery Model:** Every customer onboarding follows a disciplined loop:
   1. Audit the customer's existing software, workflows, APIs, webhooks, auth models, and commercial restrictions.
   2. Configure or build a contract-compliant vendor adapter with explicit capability discovery.
   3. Connect the AI assistant exclusively to approved, permission-checked business operations.
   4. Monitor integration health, latency, call outcomes, and cost continuously.
3. **Zero Fabricated Operational Facts:** The AI assistant must never invent room availability, rates, booking confirmations, appointment slots, or delivery statuses. Every operational fact must come from the connected external system (with explicit fallback or human escalation when unavailable).
4. **Read-Only First, Gated Writes Second:** Every new vendor integration starts with verified read operations before introducing idempotent, confirmation-gated write operations.
5. **Simulated vs. Real Integration Honesty:** Mock external business systems are strictly isolated as test fixtures and development harnesses. They are never presented as production third-party integrations.

---

## 2. Two-Environment Product Scope

The platform consists of two cleanly separated operational environments:

| Environment | Purpose | Primary Consumers | Build Priority |
| :--- | :--- | :--- | :--- |
| **A. Core AI Automation Platform** | Multi-tenant backend integration gateway, adapter runtime, LLM orchestration/tool engine, real-time Murf + LiveKit voice runtime, telephony bridge, audit logging, and usage metering. | External customer systems, phone callers, AI agent sessions, webhooks. | **Phases 1–5 (Immediate Priority)** |
| **B. Internal Platform Control Center** | Private Next.js operations dashboard for our internal team to onboard tenants, manage encrypted credentials/integrations, configure AI agents, review call history, track usage/cost/revenue, and monitor integration health. | Internal FDEs, platform engineers, operations & support staff. *(Not a replacement for customer operational software.)* | **Phase 6 (After Core Proof)** |

---

## 3. Architecture Overview at a Glance

The platform follows a **Modular Monolith + Isolated Real-Time Voice Worker** architecture inside a **pnpm + Turborepo TypeScript monorepo**:

- **`apps/api` (NestJS v12 ESM Modular Monolith):** Owns tenant management, encrypted credential vaulting, vendor integration gateway, adapter registry, webhook ingestion, LLM orchestration & tool authorization, audit trail, usage metering, and internal Control Center APIs.
- **`apps/voice-worker` (Node.js + `@livekit/agents`):** Dedicated stateful real-time media process handling WebRTC/SIP audio, Silero VAD, custom TypeScript **Murf Finch (STT)** and **Murf Falcon (TTS)** WebSocket adapters, and conversational barge-in. Calls `apps/api` for tenant configuration and authorized tool execution—never accesses external PMS credentials directly.
- **`apps/control-center` (Next.js + React + Tailwind CSS — Phase 6):** Private internal operations portal consuming authenticated admin APIs from `apps/api`.
- **Shared Persistence & Async Infrastructure:** PostgreSQL (Prisma ORM + Row-Level Security defense-in-depth) for transactional state and audit logs; Redis + BullMQ for async webhook processing, retries, health probes, and usage aggregation.
- **First Real External Target:** **Mews Connector API** (publicly accessible sandbox, strong API documentation, event support, zero upfront commercial paywall for development), with **Cloudbeds** as the second target once partner onboarding clears, and **Oracle OPERA Cloud (OHIP)** deferred until enterprise customer sponsorship.

---

## 4. Navigation Guide

Read the planning package in the following order:

| # | Document | Purpose & Key Contents |
| :--- | :--- | :--- |
| 1 | **[README.md](./README.md)** | Vision, non-negotiable principles, two-environment scope, and navigation guide. |
| 2 | **[architecture-evaluation.md](./architecture-evaluation.md)** | Critical assessment of the proposed stack, workspace baseline analysis, Murf/LiveKit Node.js feasibility, service boundaries, trade-offs, and target monorepo structure. |
| 3 | **[system-architecture.md](./system-architecture.md)** | Component topology, high-level Mermaid architecture diagram, end-to-end call & tool execution flows, integration pipeline, and Murf + LiveKit voice runtime design. |
| 4 | **[integration-strategy.md](./integration-strategy.md)** | Adapter pattern, domain capability contracts (`HotelOperations` & cross-industry extensibility), capability discovery, Mews vs. Cloudbeds vs. OPERA Cloud research, and webhook/retry strategy. |
| 5 | **[phased-development-roadmap.md](./phased-development-roadmap.md)** | Complete Phase 0–7 execution plan with Mermaid dependency graph, technical tasks, complexity, risks, measurable acceptance criteria, out-of-scope guardrails, and Definition of Done. |
| 6 | **[database-design.md](./database-design.md)** | Multi-tenant PostgreSQL/Prisma data model, tenant isolation & RLS strategy, envelope-encrypted credential references, audit & call/usage schemas, and Mermaid ER diagram. |
| 7 | **[security-and-risk-assessment.md](./security-and-risk-assessment.md)** | Threat model, tenant isolation controls, KMS/envelope encryption, AI tool authorization & prompt-injection defenses, webhook hardening, Nigerian English/latency risks, and NDPA/GDPR data retention. |
| 8 | **[testing-and-quality-strategy.md](./testing-and-quality-strategy.md)** | Unit, integration, vendor contract, mock-harness, voice latency/WER, load/concurrency, and chaos/failure recovery testing strategies using Vitest and automated CI gates. |
| 9 | **[implementation-backlog.md](./implementation-backlog.md)** | Prioritized, dependency-ordered engineering tickets across Phases 1–7 with complexity sizing and concrete completion criteria. |
| 10 | **[architecture-decision-records.md](./architecture-decision-records.md)** | Formal ADRs capturing key architectural choices, rejected alternatives, consequences, and unresolved questions requiring stakeholder decisions. |

---

## 5. Summary of Key Decisions & Open Risks

- **Stay 100% TypeScript/Node.js:** No official `@livekit/agents-plugin-murf` exists for Node.js (Murf's official LiveKit plugin is Python-only), but both **Murf Finch (STT)** and **Murf Falcon (TTS)** expose direct streaming WebSocket APIs. Building custom TypeScript adapters inside `packages/voice-murf` is lower risk than introducing a second Python runtime.
- **Flagged High-Priority Risk — Nigerian English (`en-NG`):** Murf Finch 1.0 (`finch_global_1.0` in `us-east`) and Murf Falcon 2.1 do not officially list a native `en-NG` dialect. Phase 4 includes a mandatory empirical Word Error Rate (WER), pronunciation, and West Africa round-trip latency gate behind a clean speech-provider abstraction.
- **Backend Integration First:** Phases 1 and 2 prove tenant onboarding, encrypted credentials, normalized contracts, idempotent operations, webhook handling, and real Mews Demo PMS exchange completely independently of voice or UI.
