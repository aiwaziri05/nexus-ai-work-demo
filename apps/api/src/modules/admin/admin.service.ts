import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import type {
  AdminAuditLogQuery,
  AdminCallsQuery,
  AdminLoginInput,
  CreateAdminUserInput,
  CreateAgentConfigInput,
  CreateIntegrationInput,
  CreateTenantInput,
  UpdateAgentConfigInput,
  UpdateIntegrationInput,
  UpdateTenantInput,
  UpsertCredentialInput,
  UpsertSubscriptionInput,
} from '@nexus/contracts';
import {
  AdminRole,
  AdminUserStatus,
  Prisma,
  SubscriptionPlanCode,
  SubscriptionStatus,
  TenantStatus,
  WebhookStatus,
} from '@nexus/database';
import { redactString, redactUnknown } from '@nexus/integration-sdk';
import type { AuthPrincipal } from '../auth/auth.types.js';
import { TokenService } from '../auth/token.service.js';
import { CallsService } from '../calls/calls.service.js';
import { CredentialVaultService } from '../credentials/credential-vault.service.js';
import { DatabaseService } from '../database/database.service.js';
import { IntegrationsService } from '../integrations/integrations.service.js';
import { OrchestrationService } from '../orchestration/orchestration.service.js';
import { TenantsService } from '../tenants/tenants.service.js';
import { WebhookQueueService } from '../webhooks/webhook-queue.service.js';
import { hashPassword, verifyPassword } from './password-hash.js';

export interface AdminActorContext {
  principal: AuthPrincipal;
  ipAddress?: string;
}

const DEV_STAFF_SEEDS: ReadonlyArray<{
  email: string;
  name: string;
  role: AdminRole;
}> = [
  { email: 'admin@nexus.local', name: 'Platform Super Admin', role: AdminRole.SUPER_ADMIN },
  { email: 'fde@nexus.local', name: 'Lead Forward-Deployed Engineer', role: AdminRole.FDE_ENGINEER },
  { email: 'ops@nexus.local', name: 'Operations Support Specialist', role: AdminRole.OPS_SUPPORT },
  { email: 'finance@nexus.local', name: 'Finance & Billing Analyst', role: AdminRole.FINANCE_VIEWER },
];

const DEV_BOOTSTRAP_PASSWORD = 'NexusAdmin!2026';

@Injectable()
export class AdminService implements OnModuleInit {
  constructor(
    private readonly db: DatabaseService,
    private readonly tokens: TokenService,
    private readonly tenants: TenantsService,
    private readonly integrations: IntegrationsService,
    private readonly vault: CredentialVaultService,
    private readonly orchestration: OrchestrationService,
    private readonly calls: CallsService,
    private readonly webhookQueue: WebhookQueueService,
  ) {}

  public async onModuleInit(): Promise<void> {
    // Seed local dev/test RBAC staff accounts ONLY outside production
    if (process.env.NODE_ENV === 'production') {
      return;
    }
    const existingCount = await this.db.runAsSystem((prisma) => prisma.adminUser.count());
    if (existingCount > 0) {
      return;
    }
    const passwordHash = hashPassword(DEV_BOOTSTRAP_PASSWORD);
    await this.db.runAsSystem(async (prisma) => {
      for (const seed of DEV_STAFF_SEEDS) {
        await prisma.adminUser.upsert({
          where: { email: seed.email },
          update: {},
          create: {
            id: randomUUID(),
            email: seed.email,
            name: seed.name,
            role: seed.role,
            passwordHash,
            mfaEnabled: true,
            status: AdminUserStatus.ACTIVE,
          },
        });
      }
    });
  }

  public async login(input: AdminLoginInput, ipAddress?: string) {
    const email = input.email.toLowerCase();
    const user = await this.db.runAsSystem((prisma) =>
      prisma.adminUser.findUnique({ where: { email } }),
    );

    // Timing-safe password check even when user does not exist
    const dummyHash = hashPassword('dummy-timing-equal-secret');
    const passwordOk = verifyPassword(input.password, user?.passwordHash ?? dummyHash);
    if (!user || !passwordOk || user.status !== AdminUserStatus.ACTIVE) {
      throw new UnauthorizedException('Invalid staff credentials or suspended account');
    }

    // MFA enforcement: in non-production accept standard 6-digit dev code `123456` or env override
    const expectedMfa = process.env.ADMIN_DEV_MFA_CODE?.trim() || '123456';
    if (user.mfaEnabled && process.env.NODE_ENV !== 'production' && input.mfaCode !== expectedMfa) {
      throw new UnauthorizedException('Invalid 6-digit MFA verification code');
    }

    await this.db.runAsSystem((prisma) =>
      prisma.adminUser.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      }),
    );

    const token = this.tokens.issueAdminToken({
      subject: user.id,
      role: user.role,
      ttlSeconds: 8 * 3600,
    });

    await this.recordAudit({
      actorUserId: user.id,
      actorSubject: user.email,
      actorRole: user.role,
      action: 'ADMIN_LOGIN',
      resourceType: 'admin_user',
      resourceId: user.id,
      redactedDiff: { mfaVerified: true },
      ipAddress,
    });

    return {
      accessToken: token.accessToken,
      expiresAt: token.expiresAt,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        mfaEnabled: user.mfaEnabled,
      },
    };
  }

  public async getCurrentStaffProfile(principal: AuthPrincipal) {
    if (principal.authScheme === 'api_key') {
      return {
        id: null,
        email: 'internal-api-key@nexus.local',
        name: 'Platform API Key',
        role: principal.role,
        mfaEnabled: true,
      };
    }

    const user = await this.db.runAsSystem((prisma) =>
      prisma.adminUser.findUnique({ where: { id: principal.subject } }),
    );
    if (!user) {
      return {
        id: principal.subject,
        email: principal.subject,
        name: principal.subject,
        role: principal.role,
        mfaEnabled: true,
      };
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      mfaEnabled: user.mfaEnabled,
      lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    };
  }

  public async listAdminUsers() {
    const users = await this.db.runAsSystem((prisma) =>
      prisma.adminUser.findMany({ orderBy: { createdAt: 'asc' } }),
    );
    return users.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      mfaEnabled: u.mfaEnabled,
      status: u.status,
      lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
      createdAt: u.createdAt.toISOString(),
    }));
  }

  public async createAdminUser(input: CreateAdminUserInput, actor: AdminActorContext) {
    const email = input.email.toLowerCase();
    try {
      const created = await this.db.runAsSystem((prisma) =>
        prisma.adminUser.create({
          data: {
            id: randomUUID(),
            email,
            name: input.name,
            role: input.role as AdminRole,
            passwordHash: hashPassword(input.password),
            mfaEnabled: input.mfaEnabled,
            status: AdminUserStatus.ACTIVE,
          },
        }),
      );

      await this.recordAuditFromActor(actor, {
        action: 'ADMIN_USER_CREATED',
        resourceType: 'admin_user',
        resourceId: created.id,
        redactedDiff: { email: created.email, role: created.role, mfaEnabled: created.mfaEnabled },
      });

      return {
        id: created.id,
        email: created.email,
        name: created.name,
        role: created.role,
        mfaEnabled: created.mfaEnabled,
        status: created.status,
        createdAt: created.createdAt.toISOString(),
      };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException(`Admin user ${email} already exists`);
      }
      throw err;
    }
  }

  /**
   * 1. Overview & Analytics (cross-tenant audited AdminReadContext)
   */
  public async getOverview() {
    return this.db.runAsSystem(async (prisma) => {
      const [
        tenants,
        integrations,
        calls,
        usageRows,
        subscriptions,
        healthChecks,
        openCallbacks,
        dlqWebhooks,
      ] = await Promise.all([
        prisma.tenant.findMany({ select: { id: true, status: true, industry: true } }),
        prisma.integration.findMany({
          select: {
            id: true,
            tenantId: true,
            vendorKey: true,
            status: true,
            readOnlyMode: true,
            isSimulated: true,
          },
        }),
        prisma.callSession.findMany({
          select: {
            id: true,
            status: true,
            outcomeTag: true,
            durationSeconds: true,
            startedAt: true,
          },
          orderBy: { startedAt: 'desc' },
          take: 500,
        }),
        prisma.usageRecord.findMany({
          select: { metricType: true, quantity: true, totalCostUsdMicros: true },
        }),
        prisma.tenantSubscription.findMany({
          select: { status: true, monthlyFeeUsdCents: true, planCode: true },
        }),
        prisma.integrationHealthCheck.findMany({
          orderBy: { checkedAt: 'desc' },
          take: 100,
        }),
        prisma.callbackTicket.count({ where: { status: 'OPEN' } }),
        prisma.webhookEvent.count({ where: { status: WebhookStatus.FAILED_DLQ } }),
      ]);

      const activeTenants = tenants.filter((t) => t.status === TenantStatus.ACTIVE).length;
      const totalCalls = calls.length;
      const resolvedCalls = calls.filter(
        (c) => c.status === 'COMPLETED' && c.outcomeTag !== 'FAILED_UPSTREAM',
      ).length;
      const escalatedCalls = calls.filter(
        (c) => c.outcomeTag === 'TRANSFERRED' || c.outcomeTag === 'CALLBACK_SCHEDULED',
      ).length;
      const totalDurationSeconds = calls.reduce((acc, c) => acc + c.durationSeconds, 0);

      // Deduplicate latest health check per integration
      const latestHealthByInt = new Map<string, { healthy: boolean; latencyMs: number }>();
      for (const hc of healthChecks) {
        if (!latestHealthByInt.has(hc.integrationId)) {
          latestHealthByInt.set(hc.integrationId, { healthy: hc.healthy, latencyMs: hc.latencyMs });
        }
      }
      const healthyIntegrations = [...latestHealthByInt.values()].filter((h) => h.healthy).length;
      const degradedIntegrations = [...latestHealthByInt.values()].filter((h) => !h.healthy).length;

      const totalCostUsdMicros = usageRows.reduce((acc, r) => acc + r.totalCostUsdMicros, 0);
      const totalMrrUsdCents = subscriptions
        .filter((s) => s.status === SubscriptionStatus.ACTIVE)
        .reduce((acc, s) => acc + s.monthlyFeeUsdCents, 0);

      return {
        tenants: {
          total: tenants.length,
          active: activeTenants,
        },
        integrations: {
          total: integrations.length,
          readOnlyCount: integrations.filter((i) => i.readOnlyMode).length,
          realVendorCount: integrations.filter((i) => !i.isSimulated).length,
          healthyProbes: healthyIntegrations,
          degradedProbes: degradedIntegrations,
        },
        calls: {
          total: totalCalls,
          resolved: resolvedCalls,
          escalated: escalatedCalls,
          resolutionRatePct: totalCalls > 0 ? Number(((resolvedCalls / totalCalls) * 100).toFixed(1)) : 100,
          escalationRatePct: totalCalls > 0 ? Number(((escalatedCalls / totalCalls) * 100).toFixed(1)) : 0,
          totalDurationSeconds,
          openCallbacks,
        },
        financials: {
          mrrUsd: Number((totalMrrUsdCents / 100).toFixed(2)),
          platformCostUsd: Number((totalCostUsdMicros / 1_000_000).toFixed(4)),
          dlqWebhooks,
        },
      };
    });
  }

  /**
   * 2. Client & Tenant Management
   */
  public async listTenantsDetailed() {
    const rows = await this.db.runAsSystem((prisma) =>
      prisma.tenant.findMany({
        orderBy: { createdAt: 'desc' },
        include: {
          subscription: true,
          _count: {
            select: {
              integrations: true,
              agentConfigs: true,
              callSessions: true,
              sipRoutes: true,
            },
          },
        },
      }),
    );

    return rows.map((t) => ({
      id: t.id,
      slug: t.slug,
      name: t.name,
      industry: t.industry,
      timezone: t.timezone,
      status: t.status,
      retentionPolicy: t.retentionPolicy,
      counts: t._count,
      subscription: t.subscription
        ? {
            planCode: t.subscription.planCode,
            status: t.subscription.status,
            monthlyFeeUsdCents: t.subscription.monthlyFeeUsdCents,
            monthlyMinuteQuota: t.subscription.monthlyMinuteQuota,
          }
        : null,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    }));
  }

  public async createTenantAudited(input: CreateTenantInput, actor: AdminActorContext) {
    const created = await this.tenants.create(input);
    await this.recordAuditFromActor(actor, {
      targetTenantId: created.id,
      action: 'TENANT_CREATED',
      resourceType: 'tenant',
      resourceId: created.id,
      redactedDiff: { after: { slug: created.slug, name: created.name, industry: created.industry } },
    });
    return created;
  }

  public async updateTenantAudited(
    tenantId: string,
    input: UpdateTenantInput,
    actor: AdminActorContext,
  ) {
    const before = await this.tenants.findById(tenantId);
    const updated = await this.db.runAsSystem((prisma) =>
      prisma.tenant.update({
        where: { id: tenantId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.status !== undefined ? { status: input.status as TenantStatus } : {}),
          ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
          ...(input.retentionPolicy !== undefined
            ? { retentionPolicy: input.retentionPolicy as Prisma.InputJsonValue }
            : {}),
        },
      }),
    );

    await this.recordAuditFromActor(actor, {
      targetTenantId: tenantId,
      action: 'TENANT_UPDATED',
      resourceType: 'tenant',
      resourceId: tenantId,
      redactedDiff: {
        before: { name: before.name, status: before.status, timezone: before.timezone },
        after: { name: updated.name, status: updated.status, timezone: updated.timezone },
      },
    });

    return {
      id: updated.id,
      slug: updated.slug,
      name: updated.name,
      industry: updated.industry,
      timezone: updated.timezone,
      status: updated.status,
      retentionPolicy: updated.retentionPolicy,
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  /**
   * 3. Integration Management (Write-Only Secrets — NEVER returns plaintext credentials!)
   */
  public async listTenantIntegrationsWithMeta(tenantId: string) {
    const items = await this.integrations.listForTenant(tenantId);
    const enriched = await Promise.all(
      items.map(async (item) => {
        const [caps, credMeta, latestHealth] = await Promise.all([
          this.integrations.discoverCapabilities(tenantId, item.id),
          this.vault.listMetadata(tenantId, item.id),
          this.db.runInTenantTx(tenantId, (tx) =>
            tx.integrationHealthCheck.findFirst({
              where: { tenantId, integrationId: item.id },
              orderBy: { checkedAt: 'desc' },
            }),
          ),
        ]);
        const activeCred = credMeta.find((c) => c.status === 'ACTIVE') ?? null;
        return {
          ...item,
          adapterCapabilities: caps.adapterCapabilities,
          effectiveAllowedOperations: caps.effectiveAllowedOperations,
          activeCredential: activeCred
            ? {
                id: activeCred.id,
                authType: activeCred.authType,
                keyVersion: activeCred.keyVersion,
                maskedHint: activeCred.maskedHint,
                rotatedAt: activeCred.rotatedAt,
                status: activeCred.status,
              }
            : null,
          latestHealth: latestHealth
            ? {
                healthy: latestHealth.healthy,
                latencyMs: latestHealth.latencyMs,
                errorCode: latestHealth.errorCode,
                checkedAt: latestHealth.checkedAt.toISOString(),
              }
            : null,
        };
      }),
    );
    return enriched;
  }

  public async createIntegrationAudited(
    tenantId: string,
    input: CreateIntegrationInput,
    actor: AdminActorContext,
  ) {
    const created = await this.integrations.create(tenantId, input);
    await this.recordAuditFromActor(actor, {
      targetTenantId: tenantId,
      action: 'INTEGRATION_CREATED',
      resourceType: 'integration',
      resourceId: created.id,
      redactedDiff: {
        domain: created.domain,
        vendorKey: created.vendorKey,
        readOnlyMode: created.readOnlyMode,
        enabledCapabilities: created.enabledCapabilities,
      },
    });
    return created;
  }

  public async updateIntegrationAudited(
    tenantId: string,
    integrationId: string,
    input: UpdateIntegrationInput,
    actor: AdminActorContext,
  ) {
    const before = await this.integrations.getForTenant(tenantId, integrationId);
    const updated = await this.integrations.update(tenantId, integrationId, input);
    await this.recordAuditFromActor(actor, {
      targetTenantId: tenantId,
      action: 'INTEGRATION_UPDATED',
      resourceType: 'integration',
      resourceId: integrationId,
      redactedDiff: {
        before: {
          status: before.status,
          readOnlyMode: before.readOnlyMode,
          enabledCapabilities: before.enabledCapabilities,
        },
        after: {
          status: updated.status,
          readOnlyMode: updated.readOnlyMode,
          enabledCapabilities: updated.enabledCapabilities,
        },
      },
    });
    return updated;
  }

  public async vaultCredentialsAudited(
    tenantId: string,
    integrationId: string,
    input: UpsertCredentialInput,
    actor: AdminActorContext,
  ) {
    const meta = await this.vault.storeCredential(tenantId, integrationId, input);
    await this.recordAuditFromActor(actor, {
      targetTenantId: tenantId,
      action: 'CREDENTIAL_ROTATED',
      resourceType: 'credential_record',
      resourceId: meta.id,
      redactedDiff: {
        integrationId,
        authType: meta.authType,
        keyVersion: meta.keyVersion,
        maskedHint: meta.maskedHint,
        fieldsStored: Object.keys(input.payload),
      },
    });
    return meta;
  }

  public async testIntegrationConnectionAudited(
    tenantId: string,
    integrationId: string,
    actor: AdminActorContext,
  ) {
    const [health, capabilities] = await Promise.all([
      this.integrations.runHealthCheck(tenantId, integrationId),
      this.integrations.discoverCapabilities(tenantId, integrationId),
    ]);
    await this.recordAuditFromActor(actor, {
      targetTenantId: tenantId,
      action: 'INTEGRATION_CONNECTION_TESTED',
      resourceType: 'integration',
      resourceId: integrationId,
      redactedDiff: {
        healthy: health.healthy,
        latencyMs: health.latencyMs,
        errorCode: health.errorCode ?? null,
      },
    });
    return { health, capabilities };
  }

  /**
   * 4. AI Agent Configuration
   */
  public listTenantAgents(tenantId: string) {
    return this.orchestration.listAgentConfigs(tenantId);
  }

  public async createAgentAudited(
    tenantId: string,
    input: CreateAgentConfigInput,
    actor: AdminActorContext,
  ) {
    const created = await this.orchestration.createAgentConfig(tenantId, input);
    await this.recordAuditFromActor(actor, {
      targetTenantId: tenantId,
      action: 'AGENT_CONFIG_CREATED',
      resourceType: 'agent_config',
      resourceId: created.id,
      redactedDiff: {
        name: created.name,
        version: created.version,
        llmProvider: created.llmProvider,
        llmModel: created.llmModel,
        murfVoiceId: created.murfVoiceId,
      },
    });
    return created;
  }

  public async updateAgentAudited(
    tenantId: string,
    agentId: string,
    input: UpdateAgentConfigInput,
    actor: AdminActorContext,
  ) {
    const updated = await this.orchestration.updateAgentConfig(tenantId, agentId, input);
    await this.recordAuditFromActor(actor, {
      targetTenantId: tenantId,
      action: 'AGENT_CONFIG_UPDATED',
      resourceType: 'agent_config',
      resourceId: agentId,
      redactedDiff: {
        updatedFields: Object.keys(input),
        llmModel: updated.llmModel,
        murfVoiceId: updated.murfVoiceId,
        isActive: updated.isActive,
      },
    });
    return updated;
  }

  /**
   * 5. Call Monitoring & History (Server-side RBAC PII Redaction for OPS_SUPPORT & FINANCE_VIEWER)
   */
  public async listCallsCrossTenant(query: AdminCallsQuery) {
    const rows = await this.db.runAsSystem((prisma) =>
      prisma.callSession.findMany({
        where: {
          ...(query.tenantId ? { tenantId: query.tenantId } : {}),
          ...(query.status ? { status: query.status as Prisma.EnumCallStatusFilter } : {}),
          ...(query.outcomeTag ? { outcomeTag: query.outcomeTag } : {}),
        },
        include: {
          tenant: { select: { name: true, slug: true } },
          agentConfig: { select: { name: true, murfVoiceId: true } },
        },
        orderBy: { startedAt: 'desc' },
        take: query.limit,
      }),
    );

    return rows.map((c) => ({
      id: c.id,
      tenantId: c.tenantId,
      tenantName: c.tenant.name,
      sessionId: c.sessionId,
      agentName: c.agentConfig.name,
      murfVoiceId: c.agentConfig.murfVoiceId,
      channel: c.channel,
      status: c.status,
      didNumber: c.didNumber,
      callerMasked: c.callerMasked,
      consentAnnounced: c.consentAnnounced,
      outcomeTag: c.outcomeTag,
      transferStatus: c.transferStatus,
      durationSeconds: c.durationSeconds,
      startedAt: c.startedAt.toISOString(),
      endedAt: c.endedAt?.toISOString() ?? null,
    }));
  }

  public async getCallTimeline(tenantId: string, callId: string, actorRole: string) {
    const call = await this.calls.getCall(tenantId, callId);
    const [toolInvocations, usageRecords, callbackTickets] = await this.db.runInTenantTx(
      tenantId,
      async (tx) => {
        const [tools, usage, callbacks] = await Promise.all([
          call.sessionId
            ? tx.toolInvocation.findMany({
                where: { tenantId, sessionId: call.sessionId },
                orderBy: { createdAt: 'asc' },
              })
            : Promise.resolve([]),
          tx.usageRecord.findMany({
            where: { tenantId, callSessionId: callId },
            orderBy: { metricType: 'asc' },
          }),
          tx.callbackTicket.findMany({
            where: { tenantId, callSessionId: callId },
          }),
        ]);
        return [tools, usage, callbacks] as const;
      },
    );

    // Server-side RBAC redaction: OPS_SUPPORT and FINANCE_VIEWER get masked transcript snippets
    const rawTranscript = await this.calls.getDecryptedTranscript(tenantId, callId);
    const isRestrictedPiiRole = actorRole === 'OPS_SUPPORT' || actorRole === 'FINANCE_VIEWER';
    const transcript = rawTranscript.transcript.map((line) => ({
      ...line,
      text: isRestrictedPiiRole ? redactString(line.text) : line.text,
    }));

    return {
      call,
      piiRedactedForRole: isRestrictedPiiRole,
      transcript,
      toolInvocations: toolInvocations.map((ti) => ({
        id: ti.id,
        toolName: ti.toolName,
        operation: ti.operation,
        auditLogId: ti.auditLogId,
        status: ti.status,
        errorCode: ti.errorCode,
        confirmationRequired: ti.confirmationRequired,
        confirmationVerified: ti.confirmationVerified,
        latencyMs: ti.latencyMs,
        createdAt: ti.createdAt.toISOString(),
      })),
      usage: usageRecords.map((u) => ({
        metricType: u.metricType,
        quantity: u.quantity,
        unit: u.unit,
        provider: u.provider,
        totalCostUsdMicros: u.totalCostUsdMicros,
      })),
      callbackTickets: callbackTickets.map((cb) => ({
        id: cb.id,
        reason: cb.reason,
        status: cb.status,
        createdAt: cb.createdAt.toISOString(),
      })),
    };
  }

  /**
   * 6. Usage & Cost Tracking (Per-tenant COGS vs Revenue Gross Margin)
   */
  public async getUsageOverview() {
    const tenants = await this.db.runAsSystem((prisma) =>
      prisma.tenant.findMany({
        include: {
          subscription: true,
          usageRecords: true,
          callSessions: { select: { durationSeconds: true } },
        },
        orderBy: { name: 'asc' },
      }),
    );

    return tenants.map((t) => {
      const byMetric: Record<string, { quantity: number; costUsd: number }> = {};
      let totalCostMicros = 0;
      for (const u of t.usageRecords) {
        totalCostMicros += u.totalCostUsdMicros;
        const curr = byMetric[u.metricType] ?? { quantity: 0, costUsd: 0 };
        curr.quantity += u.quantity;
        curr.costUsd = Number((curr.costUsd + u.totalCostUsdMicros / 1_000_000).toFixed(6));
        byMetric[u.metricType] = curr;
      }
      const cogsUsd = Number((totalCostMicros / 1_000_000).toFixed(4));
      const mrrUsd = t.subscription ? Number((t.subscription.monthlyFeeUsdCents / 100).toFixed(2)) : 0;
      const grossMarginPct = mrrUsd > 0 ? Number((((mrrUsd - cogsUsd) / mrrUsd) * 100).toFixed(1)) : null;
      const totalMinutes = Number(
        (t.callSessions.reduce((acc, c) => acc + c.durationSeconds, 0) / 60).toFixed(1),
      );

      return {
        tenantId: t.id,
        tenantName: t.name,
        slug: t.slug,
        planCode: t.subscription?.planCode ?? 'PILOT',
        monthlyMinuteQuota: t.subscription?.monthlyMinuteQuota ?? 500,
        usedMinutes: totalMinutes,
        callCount: t.callSessions.length,
        mrrUsd,
        cogsUsd,
        grossMarginPct,
        byMetric,
      };
    });
  }

  /**
   * 7. Subscription & Revenue Management
   */
  public async listSubscriptions() {
    const tenants = await this.db.runAsSystem((prisma) =>
      prisma.tenant.findMany({
        include: {
          subscription: true,
          callSessions: { select: { durationSeconds: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
    );

    return tenants.map((t) => ({
      tenantId: t.id,
      tenantName: t.name,
      slug: t.slug,
      tenantStatus: t.status,
      usedMinutes: Number(
        (t.callSessions.reduce((acc, c) => acc + c.durationSeconds, 0) / 60).toFixed(1),
      ),
      subscription: t.subscription
        ? {
            id: t.subscription.id,
            planCode: t.subscription.planCode,
            status: t.subscription.status,
            monthlyFeeUsdCents: t.subscription.monthlyFeeUsdCents,
            monthlyMinuteQuota: t.subscription.monthlyMinuteQuota,
            externalBillingId: t.subscription.externalBillingId,
            currentPeriodEnd: t.subscription.currentPeriodEnd.toISOString(),
          }
        : null,
    }));
  }

  public async upsertSubscriptionAudited(
    tenantId: string,
    input: UpsertSubscriptionInput,
    actor: AdminActorContext,
  ) {
    await this.tenants.findById(tenantId);
    const periodEnd = input.currentPeriodEnd
      ? new Date(input.currentPeriodEnd)
      : new Date(Date.now() + 30 * 86_400_000);

    const saved = await this.db.runInTenantTx(tenantId, (tx) =>
      tx.tenantSubscription.upsert({
        where: { tenantId },
        create: {
          id: randomUUID(),
          tenantId,
          planCode: input.planCode as SubscriptionPlanCode,
          status: input.status as SubscriptionStatus,
          monthlyFeeUsdCents: input.monthlyFeeUsdCents,
          monthlyMinuteQuota: input.monthlyMinuteQuota,
          externalBillingId: input.externalBillingId ?? null,
          currentPeriodEnd: periodEnd,
        },
        update: {
          planCode: input.planCode as SubscriptionPlanCode,
          status: input.status as SubscriptionStatus,
          monthlyFeeUsdCents: input.monthlyFeeUsdCents,
          monthlyMinuteQuota: input.monthlyMinuteQuota,
          externalBillingId: input.externalBillingId ?? null,
          currentPeriodEnd: periodEnd,
        },
      }),
    );

    await this.recordAuditFromActor(actor, {
      targetTenantId: tenantId,
      action: 'SUBSCRIPTION_UPDATED',
      resourceType: 'tenant_subscription',
      resourceId: saved.id,
      redactedDiff: {
        planCode: saved.planCode,
        status: saved.status,
        monthlyFeeUsdCents: saved.monthlyFeeUsdCents,
        monthlyMinuteQuota: saved.monthlyMinuteQuota,
      },
    });

    return {
      id: saved.id,
      tenantId: saved.tenantId,
      planCode: saved.planCode,
      status: saved.status,
      monthlyFeeUsdCents: saved.monthlyFeeUsdCents,
      monthlyMinuteQuota: saved.monthlyMinuteQuota,
      externalBillingId: saved.externalBillingId,
      currentPeriodEnd: saved.currentPeriodEnd.toISOString(),
    };
  }

  /**
   * 8. Integration Health Monitoring
   */
  public async getIntegrationHealthOverview() {
    const integrations = await this.db.runAsSystem((prisma) =>
      prisma.integration.findMany({
        include: {
          tenant: { select: { name: true, slug: true } },
          healthChecks: { orderBy: { checkedAt: 'desc' }, take: 5 },
          auditLogs: {
            orderBy: { createdAt: 'desc' },
            take: 50,
            select: { outcome: true, latencyMs: true },
          },
          webhooks: {
            where: { status: { in: [WebhookStatus.QUEUED, WebhookStatus.FAILED_DLQ] } },
            select: { status: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
    );

    return integrations.map((i) => {
      const latest = i.healthChecks[0] ?? null;
      const totalAudits = i.auditLogs.length;
      const failedAudits = i.auditLogs.filter((a) => a.outcome !== 'SUCCESS').length;
      const errorRatePct = totalAudits > 0 ? Number(((failedAudits / totalAudits) * 100).toFixed(1)) : 0;
      const avgLatencyMs =
        totalAudits > 0
          ? Math.round(i.auditLogs.reduce((acc, a) => acc + a.latencyMs, 0) / totalAudits)
          : (latest?.latencyMs ?? 0);

      return {
        integrationId: i.id,
        tenantId: i.tenantId,
        tenantName: i.tenant.name,
        domain: i.domain,
        vendorKey: i.vendorKey,
        isSimulated: i.isSimulated,
        status: i.status,
        readOnlyMode: i.readOnlyMode,
        healthy: latest?.healthy ?? null,
        lastCheckedAt: latest?.checkedAt.toISOString() ?? null,
        lastErrorCode: latest?.errorCode ?? null,
        errorRatePct,
        avgLatencyMs,
        queuedWebhooks: i.webhooks.filter((w) => w.status === WebhookStatus.QUEUED).length,
        dlqWebhooks: i.webhooks.filter((w) => w.status === WebhookStatus.FAILED_DLQ).length,
      };
    });
  }

  /**
   * 9. Support & Operational Logs + Webhook DLQ Replay
   */
  public async getIntegrationAuditLogs(query: AdminAuditLogQuery) {
    const rows = await this.db.runAsSystem((prisma) =>
      prisma.integrationAuditLog.findMany({
        where: {
          ...(query.tenantId ? { tenantId: query.tenantId } : {}),
          ...(query.correlationId ? { correlationId: query.correlationId } : {}),
          ...(query.outcome ? { outcome: query.outcome } : {}),
        },
        include: { tenant: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: query.limit,
      }),
    );

    return rows.map((r) => ({
      id: r.id,
      tenantId: r.tenantId,
      tenantName: r.tenant.name,
      integrationId: r.integrationId,
      correlationId: r.correlationId,
      operation: r.operation,
      vendorKey: r.vendorKey,
      isSimulated: r.isSimulated,
      outcome: r.outcome,
      normalizedErrorCode: r.normalizedErrorCode,
      upstreamHttpStatus: r.upstreamHttpStatus,
      latencyMs: r.latencyMs,
      retryCount: r.retryCount,
      sanitizedMetadata: r.sanitizedMetadata,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  public async getAdminAuditLogs(query: AdminAuditLogQuery) {
    const rows = await this.db.runAsSystem((prisma) =>
      prisma.adminAuditLog.findMany({
        where: {
          ...(query.tenantId ? { targetTenantId: query.tenantId } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: query.limit,
      }),
    );

    return rows.map((r) => ({
      id: r.id,
      actorUserId: r.actorUserId,
      actorSubject: r.actorSubject,
      actorRole: r.actorRole,
      targetTenantId: r.targetTenantId,
      action: r.action,
      resourceType: r.resourceType,
      resourceId: r.resourceId,
      redactedDiff: r.redactedDiff,
      ipAddress: r.ipAddress,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  public async getWebhookLogs(tenantId?: string, limit = 50) {
    const rows = await this.db.runAsSystem((prisma) =>
      prisma.webhookEvent.findMany({
        where: tenantId ? { tenantId } : undefined,
        include: { tenant: { select: { name: true } } },
        orderBy: { receivedAt: 'desc' },
        take: limit,
      }),
    );

    return rows.map((w) => ({
      id: w.id,
      tenantId: w.tenantId,
      tenantName: w.tenant.name,
      integrationId: w.integrationId,
      vendorEventId: w.vendorEventId,
      eventType: w.eventType,
      status: w.status,
      attempts: w.attempts,
      lastError: w.lastError,
      receivedAt: w.receivedAt.toISOString(),
      processedAt: w.processedAt?.toISOString() ?? null,
    }));
  }

  public async replayWebhookAudited(
    tenantId: string,
    webhookId: string,
    actor: AdminActorContext,
  ) {
    const event = await this.db.runInTenantTx(tenantId, async (tx) => {
      const existing = await tx.webhookEvent.findFirst({
        where: { id: webhookId, tenantId },
        include: { integration: { select: { vendorKey: true } } },
      });
      if (!existing) {
        throw new NotFoundException('Webhook event not found for tenant');
      }
      await tx.webhookEvent.update({
        where: { id: existing.id },
        data: { status: WebhookStatus.QUEUED, lastError: null },
      });
      return existing;
    });

    await this.webhookQueue.enqueue({
      tenantId,
      integrationId: event.integrationId,
      webhookEventId: event.id,
      vendorKey: event.integration.vendorKey,
      eventType: event.eventType,
      payload:
        event.sanitizedPayload && typeof event.sanitizedPayload === 'object'
          ? (event.sanitizedPayload as Record<string, unknown>)
          : {},
      correlationId: `admin-replay-${randomUUID().slice(0, 8)}`,
    });

    await this.recordAuditFromActor(actor, {
      targetTenantId: tenantId,
      action: 'WEBHOOK_REPLAYED',
      resourceType: 'webhook_event',
      resourceId: webhookId,
      redactedDiff: { vendorEventId: event.vendorEventId, eventType: event.eventType },
    });

    return { replayed: true, webhookId };
  }

  private async recordAuditFromActor(
    actor: AdminActorContext,
    entry: {
      targetTenantId?: string;
      action: string;
      resourceType: string;
      resourceId?: string;
      redactedDiff: Record<string, unknown>;
    },
  ): Promise<void> {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      actor.principal.subject,
    );
    await this.recordAudit({
      actorUserId: isUuid ? actor.principal.subject : null,
      actorSubject: actor.principal.subject,
      actorRole: actor.principal.role,
      targetTenantId: entry.targetTenantId ?? null,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId ?? null,
      redactedDiff: entry.redactedDiff,
      ipAddress: actor.ipAddress,
    });
  }

  private async recordAudit(entry: {
    actorUserId: string | null;
    actorSubject: string;
    actorRole: string;
    targetTenantId?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    redactedDiff: Record<string, unknown>;
    ipAddress?: string;
  }): Promise<void> {
    await this.db.runAsSystem((prisma) =>
      prisma.adminAuditLog.create({
        data: {
          id: randomUUID(),
          actorUserId: entry.actorUserId,
          actorSubject: entry.actorSubject,
          actorRole: entry.actorRole,
          targetTenantId: entry.targetTenantId ?? null,
          action: entry.action,
          resourceType: entry.resourceType,
          resourceId: entry.resourceId ?? null,
          redactedDiff: redactUnknown(entry.redactedDiff) as Prisma.InputJsonValue,
          ipAddress: entry.ipAddress ?? null,
        },
      }),
    );
  }
}
