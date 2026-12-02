CREATE TYPE "TenantStatus" AS ENUM ('ONBOARDING', 'ACTIVE', 'SUSPENDED', 'OFFBOARDED');
CREATE TYPE "TenantIndustry" AS ENUM ('HOTEL', 'CLINIC', 'LOGISTICS', 'REAL_ESTATE');
CREATE TYPE "IntegrationStatus" AS ENUM ('ACTIVE', 'PAUSED', 'DISABLED');
CREATE TYPE "CredentialAuthType" AS ENUM ('API_KEY', 'BEARER_TOKEN', 'CLIENT_ACCESS_TOKENS', 'OAUTH2');
CREATE TYPE "CredentialStatus" AS ENUM ('ACTIVE', 'ROTATING', 'REVOKED');
CREATE TYPE "IdempotencyStatus" AS ENUM ('IN_PROGRESS', 'COMPLETED', 'FAILED_RETRYABLE');
CREATE TYPE "WebhookStatus" AS ENUM ('RECEIVED', 'QUEUED', 'PROCESSING', 'PROCESSED', 'FAILED_DLQ');

CREATE TABLE "tenants" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "industry" "TenantIndustry" NOT NULL DEFAULT 'HOTEL',
    "timezone" TEXT NOT NULL DEFAULT 'Africa/Lagos',
    "status" "TenantStatus" NOT NULL DEFAULT 'ACTIVE',
    "retention_policy" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "tenants_slug_key" ON "tenants"("slug");

CREATE TABLE "integrations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "domain" TEXT NOT NULL,
    "vendor_key" TEXT NOT NULL,
    "is_simulated" BOOLEAN NOT NULL DEFAULT false,
    "status" "IntegrationStatus" NOT NULL DEFAULT 'ACTIVE',
    "read_only_mode" BOOLEAN NOT NULL DEFAULT true,
    "enabled_capabilities" JSONB NOT NULL DEFAULT '[]',
    "vendor_config" JSONB NOT NULL DEFAULT '{}',
    "webhook_secret_hash" TEXT,
    "webhook_token_hash" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "integrations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "integrations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "integrations_webhook_token_hash_key" ON "integrations"("webhook_token_hash");
CREATE UNIQUE INDEX "integrations_tenant_id_domain_vendor_key_key" ON "integrations"("tenant_id", "domain", "vendor_key");
CREATE INDEX "integrations_tenant_id_created_at_idx" ON "integrations"("tenant_id", "created_at" DESC);

CREATE TABLE "credential_records" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "auth_type" "CredentialAuthType" NOT NULL,
    "encrypted_payload" BYTEA NOT NULL,
    "encrypted_dek" BYTEA NOT NULL,
    "kms_key_id" TEXT NOT NULL,
    "iv" BYTEA NOT NULL,
    "auth_tag" BYTEA NOT NULL,
    "key_version" INTEGER NOT NULL,
    "masked_hint" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6),
    "rotated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "CredentialStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "credential_records_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "credential_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "credential_records_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "credential_records_integration_id_key_version_key" ON "credential_records"("integration_id", "key_version");
CREATE INDEX "credential_records_tenant_id_integration_id_status_idx" ON "credential_records"("tenant_id", "integration_id", "status");

CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "operation" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "status" "IdempotencyStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "response_snapshot" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "idempotency_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "idempotency_keys_tenant_id_operation_idempotency_key_key" ON "idempotency_keys"("tenant_id", "operation", "idempotency_key");
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys"("expires_at");

CREATE TABLE "integration_audit_logs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID,
    "correlation_id" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "vendor_key" TEXT NOT NULL,
    "is_simulated" BOOLEAN NOT NULL DEFAULT false,
    "outcome" TEXT NOT NULL,
    "normalized_error_code" TEXT,
    "upstream_http_status" INTEGER,
    "latency_ms" INTEGER NOT NULL,
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "sanitized_metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "integration_audit_logs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "integration_audit_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "integration_audit_logs_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "integrations"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "integration_audit_logs_tenant_id_created_at_idx" ON "integration_audit_logs"("tenant_id", "created_at" DESC);
CREATE INDEX "integration_audit_logs_correlation_id_idx" ON "integration_audit_logs"("correlation_id");

CREATE TABLE "webhook_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "vendor_event_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "status" "WebhookStatus" NOT NULL DEFAULT 'RECEIVED',
    "payload_sha256" TEXT NOT NULL,
    "sanitized_payload" JSONB NOT NULL DEFAULT '{}',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(6),
    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "webhook_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "webhook_events_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "webhook_events_integration_id_vendor_event_id_key" ON "webhook_events"("integration_id", "vendor_event_id");
CREATE INDEX "webhook_events_tenant_id_received_at_idx" ON "webhook_events"("tenant_id", "received_at" DESC);

CREATE TABLE "integration_health_checks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "healthy" BOOLEAN NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "error_code" TEXT,
    "details" TEXT,
    "checked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "integration_health_checks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "integration_health_checks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "integration_health_checks_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "integration_health_checks_tenant_id_integration_id_checked_at_idx" ON "integration_health_checks"("tenant_id", "integration_id", "checked_at" DESC);
