CREATE TYPE "AdminRole" AS ENUM ('SUPER_ADMIN', 'FDE_ENGINEER', 'OPS_SUPPORT', 'FINANCE_VIEWER');
CREATE TYPE "AdminUserStatus" AS ENUM ('ACTIVE', 'SUSPENDED');
CREATE TYPE "SubscriptionPlanCode" AS ENUM ('PILOT', 'STARTER', 'GROWTH', 'ENTERPRISE');
CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIAL', 'ACTIVE', 'PAST_DUE', 'CANCELLED');

CREATE TABLE "admin_users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "AdminRole" NOT NULL,
    "password_hash" TEXT NOT NULL,
    "mfa_enabled" BOOLEAN NOT NULL DEFAULT true,
    "status" "AdminUserStatus" NOT NULL DEFAULT 'ACTIVE',
    "last_login_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "admin_users_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "admin_users_email_key" ON "admin_users"("email");

CREATE TABLE "admin_audit_logs" (
    "id" UUID NOT NULL,
    "actor_user_id" UUID,
    "actor_subject" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "target_tenant_id" UUID,
    "action" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT,
    "redacted_diff" JSONB NOT NULL DEFAULT '{}',
    "ip_address" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "admin_audit_logs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "admin_audit_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "admin_audit_logs_created_at_idx" ON "admin_audit_logs"("created_at" DESC);
CREATE INDEX "admin_audit_logs_target_tenant_id_created_at_idx" ON "admin_audit_logs"("target_tenant_id", "created_at" DESC);

CREATE TABLE "tenant_subscriptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "plan_code" "SubscriptionPlanCode" NOT NULL DEFAULT 'PILOT',
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'TRIAL',
    "monthly_fee_usd_cents" INTEGER NOT NULL DEFAULT 0,
    "monthly_minute_quota" INTEGER NOT NULL DEFAULT 500,
    "external_billing_id" TEXT,
    "current_period_end" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tenant_subscriptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tenant_subscriptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "tenant_subscriptions_tenant_id_key" ON "tenant_subscriptions"("tenant_id");

-- Grant permissions to app_runtime (admin_audit_logs is strictly APPEND-ONLY: SELECT + INSERT only)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "admin_users" TO app_runtime;
GRANT SELECT, INSERT ON TABLE "admin_audit_logs" TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "tenant_subscriptions" TO app_runtime;

ALTER TABLE "tenant_subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_subscriptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_tenant_subscriptions ON "tenant_subscriptions"
  FOR ALL TO app_runtime
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
