-- Create non-superuser runtime role for strict PostgreSQL Row-Level Security enforcement
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    CREATE ROLE app_runtime LOGIN PASSWORD 'app_runtime_dev_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "tenants" TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "integrations" TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "credential_records" TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "idempotency_keys" TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "webhook_events" TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "integration_health_checks" TO app_runtime;

-- Append-only guarantee on integration_audit_logs: INSERT and SELECT only (no UPDATE or DELETE)
GRANT SELECT, INSERT ON TABLE "integration_audit_logs" TO app_runtime;

-- Enable & force Row-Level Security on all tenant-owned tables
ALTER TABLE "integrations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "integrations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_integrations ON "integrations"
  FOR ALL TO app_runtime
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "credential_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "credential_records" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_credentials ON "credential_records"
  FOR ALL TO app_runtime
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "idempotency_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "idempotency_keys" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_idempotency ON "idempotency_keys"
  FOR ALL TO app_runtime
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "integration_audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "integration_audit_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_audit_logs ON "integration_audit_logs"
  FOR ALL TO app_runtime
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "webhook_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "webhook_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_webhooks ON "webhook_events"
  FOR ALL TO app_runtime
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE "integration_health_checks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "integration_health_checks" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_health_checks ON "integration_health_checks"
  FOR ALL TO app_runtime
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
