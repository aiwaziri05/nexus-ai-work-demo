CREATE TYPE "SipRouteStatus" AS ENUM ('ACTIVE', 'PAUSED');
CREATE TYPE "SipTransferMode" AS ENUM ('SIP_REFER', 'WARM_BRIDGE');
CREATE TYPE "CallStatus" AS ENUM ('RINGING', 'ACTIVE', 'TRANSFERRING', 'COMPLETED', 'FAILED', 'ABANDONED');
CREATE TYPE "CallTransferStatus" AS ENUM ('NONE', 'INITIATED', 'COMPLETED', 'FAILED_CALLBACK');
CREATE TYPE "CallbackTicketStatus" AS ENUM ('OPEN', 'RESOLVED');
CREATE TYPE "UsageMetricType" AS ENUM (
  'TELEPHONY_SECONDS',
  'MURF_STT_SECONDS',
  'MURF_TTS_CHARS',
  'LLM_INPUT_TOKENS',
  'LLM_OUTPUT_TOKENS',
  'PMS_API_CALLS'
);

CREATE TABLE "sip_number_routes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "agent_config_id" UUID,
    "integration_id" UUID,
    "did_number" TEXT NOT NULL,
    "sip_trunk_id" TEXT,
    "transfer_mode" "SipTransferMode" NOT NULL DEFAULT 'SIP_REFER',
    "escalation_phone" TEXT,
    "recording_consent_required" BOOLEAN NOT NULL DEFAULT true,
    "status" "SipRouteStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sip_number_routes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sip_number_routes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "sip_number_routes_agent_config_id_fkey" FOREIGN KEY ("agent_config_id") REFERENCES "agent_configs"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "sip_number_routes_did_number_key" ON "sip_number_routes"("did_number");
CREATE INDEX "sip_number_routes_tenant_id_status_idx" ON "sip_number_routes"("tenant_id", "status");

CREATE TABLE "call_sessions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "session_id" UUID,
    "agent_config_id" UUID NOT NULL,
    "integration_id" UUID,
    "channel" "SessionChannel" NOT NULL DEFAULT 'SIP_PHONE',
    "status" "CallStatus" NOT NULL DEFAULT 'RINGING',
    "livekit_room_name" TEXT NOT NULL,
    "sip_call_id" TEXT,
    "sip_participant_identity" TEXT,
    "did_number" TEXT,
    "caller_masked" TEXT NOT NULL,
    "consent_announced" BOOLEAN NOT NULL DEFAULT false,
    "consent_acknowledged" BOOLEAN NOT NULL DEFAULT false,
    "outcome_tag" TEXT,
    "transfer_mode" "SipTransferMode",
    "transfer_status" "CallTransferStatus" NOT NULL DEFAULT 'NONE',
    "transfer_target_masked" TEXT,
    "summary" TEXT,
    "encrypted_transcript" BYTEA,
    "encrypted_transcript_dek" BYTEA,
    "transcript_iv" BYTEA,
    "transcript_auth_tag" BYTEA,
    "transcript_kms_key_id" TEXT,
    "transcript_expires_at" TIMESTAMPTZ(6),
    "latency_summary" JSONB NOT NULL DEFAULT '{}',
    "failure_reason" TEXT,
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answered_at" TIMESTAMPTZ(6),
    "ended_at" TIMESTAMPTZ(6),
    "duration_seconds" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "call_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "call_sessions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "call_sessions_agent_config_id_fkey" FOREIGN KEY ("agent_config_id") REFERENCES "agent_configs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "call_sessions_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "conversation_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "call_sessions_session_id_key" ON "call_sessions"("session_id");
CREATE INDEX "call_sessions_tenant_id_started_at_idx" ON "call_sessions"("tenant_id", "started_at" DESC);
CREATE INDEX "call_sessions_tenant_id_status_idx" ON "call_sessions"("tenant_id", "status");
CREATE INDEX "call_sessions_livekit_room_name_idx" ON "call_sessions"("livekit_room_name");

CREATE TABLE "callback_tickets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "call_session_id" UUID NOT NULL,
    "caller_masked" TEXT NOT NULL,
    "escalation_phone" TEXT,
    "reason" TEXT NOT NULL,
    "notes" TEXT,
    "status" "CallbackTicketStatus" NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "callback_tickets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "callback_tickets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "callback_tickets_call_session_id_fkey" FOREIGN KEY ("call_session_id") REFERENCES "call_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "callback_tickets_tenant_id_status_created_at_idx" ON "callback_tickets"("tenant_id", "status", "created_at" DESC);

CREATE TABLE "usage_records" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "call_session_id" UUID,
    "session_id" UUID,
    "metric_type" "UsageMetricType" NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL,
    "unit_cost_usd_micros" INTEGER NOT NULL,
    "total_cost_usd_micros" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "usage_records_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "usage_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "usage_records_call_session_id_fkey" FOREIGN KEY ("call_session_id") REFERENCES "call_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "usage_records_call_session_id_metric_type_key" ON "usage_records"("call_session_id", "metric_type");
CREATE INDEX "usage_records_tenant_id_recorded_at_idx" ON "usage_records"("tenant_id", "recorded_at" DESC);
CREATE INDEX "usage_records_tenant_id_metric_type_recorded_at_idx" ON "usage_records"("tenant_id", "metric_type", "recorded_at" DESC);

-- Grant permissions to app_runtime (usage_records is strictly APPEND-ONLY: SELECT + INSERT only)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "sip_number_routes" TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "call_sessions" TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "callback_tickets" TO app_runtime;
GRANT SELECT, INSERT ON TABLE "usage_records" TO app_runtime;

ALTER TABLE "sip_number_routes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sip_number_routes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_sip_number_routes ON "sip_number_routes"
  FOR ALL TO app_runtime
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "call_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "call_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_call_sessions ON "call_sessions"
  FOR ALL TO app_runtime
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "callback_tickets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "callback_tickets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_callback_tickets ON "callback_tickets"
  FOR ALL TO app_runtime
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "usage_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "usage_records" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_usage_records ON "usage_records"
  FOR ALL TO app_runtime
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
