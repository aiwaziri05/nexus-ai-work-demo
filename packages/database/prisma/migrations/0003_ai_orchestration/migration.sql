CREATE TYPE "SessionChannel" AS ENUM ('TEXT_SIM', 'WEBRTC', 'SIP_PHONE');
CREATE TYPE "SessionStatus" AS ENUM ('ACTIVE', 'ESCALATED', 'COMPLETED', 'FAILED');
CREATE TYPE "ToolInvocationStatus" AS ENUM ('SUCCESS', 'BLOCKED', 'PENDING_CONFIRMATION', 'ERROR', 'ESCALATED');

CREATE TABLE "agent_configs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "llm_provider" TEXT NOT NULL DEFAULT 'gemini',
    "llm_model" TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
    "temperature" DOUBLE PRECISION NOT NULL DEFAULT 0.1,
    "murf_voice_id" TEXT NOT NULL DEFAULT 'en-GB-ruby',
    "murf_stt_model" TEXT NOT NULL DEFAULT 'finch_global_1.0',
    "system_prompt" TEXT NOT NULL,
    "greeting_text" TEXT NOT NULL,
    "consent_disclosure" TEXT NOT NULL,
    "escalation_phone" TEXT,
    "allowed_tools" JSONB NOT NULL DEFAULT '[]',
    "max_tool_calls_per_turn" INTEGER NOT NULL DEFAULT 3,
    "max_tool_calls_per_session" INTEGER NOT NULL DEFAULT 10,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_configs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "agent_configs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "agent_configs_tenant_id_is_active_created_at_idx" ON "agent_configs"("tenant_id", "is_active", "created_at" DESC);

CREATE TABLE "conversation_sessions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "agent_config_id" UUID NOT NULL,
    "integration_id" UUID,
    "channel" "SessionChannel" NOT NULL DEFAULT 'TEXT_SIM',
    "status" "SessionStatus" NOT NULL DEFAULT 'ACTIVE',
    "escalation_reason" TEXT,
    "messages" JSONB NOT NULL DEFAULT '[]',
    "pending_confirmation" JSONB,
    "completed_tokens" JSONB NOT NULL DEFAULT '[]',
    "turn_count" INTEGER NOT NULL DEFAULT 0,
    "total_tool_calls" INTEGER NOT NULL DEFAULT 0,
    "total_input_tokens" INTEGER NOT NULL DEFAULT 0,
    "total_output_tokens" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "conversation_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "conversation_sessions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "conversation_sessions_agent_config_id_fkey" FOREIGN KEY ("agent_config_id") REFERENCES "agent_configs"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "conversation_sessions_tenant_id_created_at_idx" ON "conversation_sessions"("tenant_id", "created_at" DESC);

CREATE TABLE "tool_invocations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "audit_log_id" UUID,
    "tool_name" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "idempotency_key" TEXT,
    "confirmation_required" BOOLEAN NOT NULL DEFAULT false,
    "confirmation_verified" BOOLEAN NOT NULL DEFAULT false,
    "status" "ToolInvocationStatus" NOT NULL,
    "error_code" TEXT,
    "latency_ms" INTEGER NOT NULL,
    "sanitized_args" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tool_invocations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tool_invocations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "tool_invocations_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "conversation_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "tool_invocations_tenant_id_session_id_created_at_idx" ON "tool_invocations"("tenant_id", "session_id", "created_at" DESC);

-- Grant permissions to app_runtime and enable FORCE ROW LEVEL SECURITY on all new tenant tables
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "agent_configs" TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "conversation_sessions" TO app_runtime;
GRANT SELECT, INSERT ON TABLE "tool_invocations" TO app_runtime;

ALTER TABLE "agent_configs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "agent_configs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_agent_configs ON "agent_configs"
  FOR ALL TO app_runtime
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "conversation_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "conversation_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_conversation_sessions ON "conversation_sessions"
  FOR ALL TO app_runtime
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "tool_invocations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tool_invocations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_tool_invocations ON "tool_invocations"
  FOR ALL TO app_runtime
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
