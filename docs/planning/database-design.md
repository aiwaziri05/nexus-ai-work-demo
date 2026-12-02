# Database Design & Multi-Tenant Persistence Architecture

This document defines the initial PostgreSQL + Prisma ORM data model, tenant isolation architecture, envelope-encrypted credential storage, idempotency guarantees, call/usage metering schemas, and immutable audit design.

> **Source-of-Truth Rule:** This database stores **platform operational metadata, integration configurations, encrypted credentials, call/usage telemetry, and audit logs**. It does **NOT** store shadow copies of customer room inventories, guest folios, clinic medical records, or CRM pipelines.

---

## 1. Entity-Relationship Diagram

```mermaid
erDiagram
    TENANTS ||--o{ INTEGRATIONS : "configures"
    TENANTS ||--o{ AGENT_CONFIGS : "owns"
    TENANTS ||--o{ PHONE_NUMBERS : "routes"
    TENANTS ||--o{ CALL_SESSIONS : "receives"
    TENANTS ||--o{ INTEGRATION_AUDIT_LOGS : "records"
    TENANTS ||--o{ USAGE_RECORDS : "accrues"
    TENANTS ||--o{ IDEMPOTENCY_KEYS : "scopes"
    TENANTS ||--o{ TENANT_SUBSCRIPTIONS : "subscribes"

    INTEGRATIONS ||--o{ CREDENTIAL_RECORDS : "authenticates_via"
    INTEGRATIONS ||--o{ WEBHOOK_EVENTS : "ingests"
    INTEGRATIONS ||--o{ INTEGRATION_HEALTH_CHECKS : "monitors"
    INTEGRATIONS ||--o{ INTEGRATION_AUDIT_LOGS : "executes"

    AGENT_CONFIGS ||--o{ PHONE_NUMBERS : "answers"
    AGENT_CONFIGS ||--o{ CALL_SESSIONS : "governs"

    CALL_SESSIONS ||--o{ TOOL_INVOCATIONS : "triggers"
    CALL_SESSIONS ||--o{ USAGE_RECORDS : "meters"
    TOOL_INVOCATIONS }o--o| INTEGRATION_AUDIT_LOGS : "links_to"

    ADMIN_USERS ||--o{ ADMIN_AUDIT_LOGS : "performs"

    TENANTS {
        uuid id PK
        string slug UK
        string name
        string industry
        string timezone
        string status
        jsonb retention_policy
        timestamptz created_at
    }

    INTEGRATIONS {
        uuid id PK
        uuid tenant_id FK
        string domain
        string vendor_key
        boolean is_simulated
        string status
        boolean read_only_mode
        jsonb enabled_capabilities
        jsonb vendor_config
        string webhook_secret_hash
        timestamptz created_at
    }

    CREDENTIAL_RECORDS {
        uuid id PK
        uuid tenant_id FK
        uuid integration_id FK
        string auth_type
        bytea encrypted_payload
        bytea encrypted_dek
        string kms_key_id
        bytea iv
        bytea auth_tag
        int key_version
        timestamptz expires_at
        timestamptz rotated_at
        string status
    }

    AGENT_CONFIGS {
        uuid id PK
        uuid tenant_id FK
        string name
        int version
        string llm_provider
        string llm_model
        string murf_voice_id
        string murf_stt_model
        text system_prompt
        text greeting_text
        text consent_disclosure
        string escalation_phone
        jsonb allowed_tools
        boolean is_active
    }

    PHONE_NUMBERS {
        uuid id PK
        uuid tenant_id FK
        uuid agent_config_id FK
        string e164_number UK
        string sip_provider
        string livekit_trunk_id
        string status
    }

    CALL_SESSIONS {
        uuid id PK
        uuid tenant_id FK
        uuid agent_config_id FK
        string livekit_room_id UK
        string external_call_sid
        string caller_number_masked
        string status
        string escalation_reason
        boolean consent_acknowledged
        timestamptz started_at
        timestamptz ended_at
        int duration_seconds
        jsonb latency_summary
        bytea encrypted_transcript
        timestamptz transcript_expires_at
    }

    TOOL_INVOCATIONS {
        uuid id PK
        uuid tenant_id FK
        uuid call_session_id FK
        uuid audit_log_id FK
        string tool_name
        string idempotency_key
        boolean confirmation_required
        boolean confirmation_verified
        string status
        int latency_ms
        jsonb sanitized_args
        timestamptz created_at
    }

    INTEGRATION_AUDIT_LOGS {
        uuid id PK
        uuid tenant_id FK
        uuid integration_id FK
        string correlation_id
        string operation
        string vendor_key
        boolean is_simulated
        string outcome
        string normalized_error_code
        int upstream_http_status
        int latency_ms
        int retry_count
        jsonb sanitized_metadata
        timestamptz created_at
    }

    WEBHOOK_EVENTS {
        uuid id PK
        uuid tenant_id FK
        uuid integration_id FK
        string vendor_event_id
        string event_type
        string status
        string payload_sha256
        jsonb sanitized_payload
        int attempts
        timestamptz received_at
        timestamptz processed_at
    }

    INTEGRATION_HEALTH_CHECKS {
        uuid id PK
        uuid tenant_id FK
        uuid integration_id FK
        boolean healthy
        int latency_ms
        string error_code
        string details
        timestamptz checked_at
    }

    IDEMPOTENCY_KEYS {
        uuid id PK
        uuid tenant_id FK
        string operation
        string idempotency_key
        string request_hash
        string status
        jsonb response_snapshot
        timestamptz created_at
        timestamptz expires_at
    }

    USAGE_RECORDS {
        uuid id PK
        uuid tenant_id FK
        uuid call_session_id FK
        string metric_type
        numeric quantity
        string unit
        numeric unit_cost_usd
        numeric total_cost_usd
        timestamptz recorded_at
    }

    TENANT_SUBSCRIPTIONS {
        uuid id PK
        uuid tenant_id FK
        string plan_code
        string status
        int monthly_minute_quota
        string external_billing_id
        timestamptz current_period_end
    }

    ADMIN_USERS {
        uuid id PK
        string email UK
        string role
        boolean mfa_enabled
        string status
    }

    ADMIN_AUDIT_LOGS {
        uuid id PK
        uuid actor_user_id FK
        uuid target_tenant_id
        string action
        string resource_type
        uuid resource_id
        jsonb redacted_diff
        string ip_address
        timestamptz created_at
    }
```

---

## 2. Multi-Tenant Isolation Strategy (Defense-in-Depth)

Single-database, shared-schema multi-tenancy is the right choice for Phases 1–7 (low operational overhead, easy migrations, clean cross-tenant internal analytics), **provided strict isolation is enforced at three independent layers**:

1. **Application Layer (Mandatory `TenantContext`):** Every tenant-scoped repository method requires an explicit `tenantId` parameter (never optional). Raw `PrismaService` is **not** injected directly into domain services; services use `TenantPrismaService.forTenant(tenantId)` which automatically validates UUID format and scopes queries.
2. **Database Layer (PostgreSQL Row-Level Security — RLS):**
   - Every tenant-owned table (`integrations`, `credential_records`, `agent_configs`, `call_sessions`, `tool_invocations`, `integration_audit_logs`, `webhook_events`, `idempotency_keys`, `usage_records`, `integration_health_checks`) includes a non-null `tenant_id UUID NOT NULL` column and an active RLS policy:
     ```sql
     ALTER TABLE integrations ENABLE ROW LEVEL SECURITY;
     ALTER TABLE integrations FORCE ROW LEVEL SECURITY;

     CREATE POLICY tenant_isolation_policy ON integrations
       USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
       WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
     ```
   - `apps/api` connects to PostgreSQL using a **non-superuser application role** (`app_runtime`) so `FORCE ROW LEVEL SECURITY` cannot be bypassed accidentally.
   - `TenantPrismaService.runInTenantTx(tenantId, fn)` executes `SELECT set_config('app.current_tenant_id', $1, true)` (`is_local = true`, scoped strictly to the current transaction) before running queries—preventing connection-pool context leakage across concurrent requests.
   - Internal Control Center cross-tenant analytics endpoints use an explicitly audited `AdminReadContext` (separate controlled DB role or explicit admin view policy) rather than disabling RLS globally.
3. **Composite Foreign Keys & Indexes:** All tenant-scoped unique constraints and lookup indexes lead with `tenant_id` (e.g., `UNIQUE (tenant_id, vendor_key, domain)`, `UNIQUE (tenant_id, operation, idempotency_key)`, `INDEX (tenant_id, created_at DESC)`).

---

## 3. Core Table Design & Key Invariants

### 3.1 `tenants`
- Represents a business customer (e.g., *Eko Boutique Hotel*, *Victoria Island Clinic*).
- Stores `industry` (`HOTEL`, `CLINIC`, `LOGISTICS`, `REAL_ESTATE`), IANA `timezone` (critical for converting voice requests like *"this Friday"* into exact PMS dates), `status` (`ONBOARDING`, `ACTIVE`, `SUSPENDED`, `OFFBOARDED`), and `retention_policy` JSONB (e.g., `transcriptTtlDays: 30`, `auditRetentionDays: 365`).

### 3.2 `integrations`
- Links a `tenant_id` to one external operational system (`domain`, `vendor_key`, `is_simulated`).
- **`read_only_mode` defaults to `true`** on every newly created integration so write capabilities require an explicit, audited FDE toggle.
- `enabled_capabilities`: Explicit JSONB allowlist of capability names (e.g., `["hotel.checkAvailability", "hotel.getRoomRates", "hotel.getReservation"]`) intersected at runtime with `adapter.getCapabilities()`.
- `vendor_config`: Non-secret vendor metadata validated by adapter-specific Zod schemas (e.g., Mews `serviceId`, `enterpriseTimezone`, `baseUrl`, `grossPricingEnabled`). Never stores secrets.
- `webhook_secret_hash`: SHA-256 / Argon2 hash of the per-integration webhook routing token or HMAC secret reference.

### 3.3 `credential_records` (Envelope Encryption)
- Never stores plaintext API keys, `AccessToken`s, or OAuth refresh tokens.
- Uses **Envelope Encryption**:
  1. Generate a random 256-bit Data Encryption Key (DEK) per credential record.
  2. Encrypt the serialized credential JSON using **AES-256-GCM** with `iv` (96-bit random nonce), `auth_tag` (128-bit), and Additional Authenticated Data (`AAD = tenant_id || ':' || integration_id || ':' || key_version`) — cryptographically binding the ciphertext to its tenant so a copied ciphertext row cannot be decrypted under another tenant!
  3. Wrap (encrypt) the DEK using Cloud KMS (AWS KMS / GCP KMS in prod; local master key provider in dev/CI) and store `encrypted_dek` + `kms_key_id`.
- Supports zero-downtime rotation: old credential row moves to `ROTATING` -> `REVOKED` once the new `ACTIVE` version passes `validateCredentials()`.

### 3.4 `idempotency_keys`
- Unique constraint: `UNIQUE (tenant_id, operation, idempotency_key)`.
- Lifecycle states: `IN_PROGRESS` -> `COMPLETED` | `FAILED_RETRYABLE`.
- Prevents duplicate bookings/reservations under network retries, double confirmations, or BullMQ redeliveries.
- Stores `request_hash` (SHA-256 of canonicalized payload); if a caller reuses an `idempotency_key` with different parameters, the gateway immediately rejects with `409 IDEMPOTENCY_CONFLICT`.
- TTL cleanup job purges expired keys after 24–72 hours.

### 3.5 `integration_audit_logs` (Append-Only)
- Records **every** outbound adapter call (both successes and failures) and webhook trigger.
- Stores `correlation_id`, `tenant_id`, `integration_id`, `operation`, `vendor_key`, `is_simulated`, `outcome`, `normalized_error_code`, `upstream_http_status`, `latency_ms`, `retry_count`, and `sanitized_metadata` (strictly scrubbed of tokens, passwords, card data, and raw guest PII).
- Database role `app_runtime` is granted `INSERT` and `SELECT` only (no `UPDATE` or `DELETE` privileges on `integration_audit_logs` or `admin_audit_logs`).
- Partitioned monthly by `created_at` once volume scales beyond pilot.

### 3.6 `webhook_events`
- Unique constraint: `UNIQUE (integration_id, vendor_event_id)` to guarantee idempotent ingestion.
- Tracks `status` (`RECEIVED`, `QUEUED`, `PROCESSING`, `PROCESSED`, `FAILED_DLQ`), `attempts`, `payload_sha256`, and timestamps.

### 3.7 `call_sessions`, `tool_invocations`, and `usage_records` (Phases 3–6)
- `call_sessions`: Tracks full call lifecycle, masked caller ID, consent acknowledgment flag, latency summary JSONB (`sttP50Ms`, `llmTtftMs`, `ttsTtfbMs`, `totalTurnP50Ms`), and envelope-encrypted transcript with an explicit `transcript_expires_at` column driven by the tenant's retention policy.
- `tool_invocations`: Bridges conversational turns in `call_sessions` to backend executions in `integration_audit_logs`, including `confirmation_required` and `confirmation_verified` flags for auditability of write operations.
- `usage_records`: Immutable append-only metering ledger (`TELEPHONY_SECONDS`, `MURF_STT_SECONDS`, `MURF_TTS_CHARS`, `LLM_INPUT_TOKENS`, `LLM_OUTPUT_TOKENS`, `PMS_API_CALLS`) storing exact quantities and snapshot unit costs for accurate per-tenant profitability and billing reconciliation.

---

## 4. Prisma ESM & Migration Discipline (`packages/database`)

- **Schema Location:** `packages/database/prisma/schema.prisma`.
- **ESM Compatibility:** Configure Prisma client output explicitly for NodeNext ESM and re-export typed client + `TenantPrismaService` from `packages/database/src/index.ts`.
- **Migrations:** All schema changes (including custom SQL for PostgreSQL RLS policies, partial indexes, and role grants) live in version-controlled SQL migration files under `packages/database/prisma/migrations/` and run via `prisma migrate deploy` in CI/CD—never `prisma db push` in staging or production.
- **Zero Auto-Seed in Prod:** Mock tenants and `MockHotelAdapter` seed scripts live strictly under `packages/database/prisma/seed.dev.ts` and abort immediately if `NODE_ENV === 'production'`.
