import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  isValidCallTransition,
  maskPhoneNumber,
  type AnswerCallInput,
  type CallStatusValue,
  type CompleteCallInput,
  type CreateSipRouteInput,
  type InitiateTransferInput,
  type ResolveSipDispatchInput,
  type SipTransferModeValue,
  type StartCallSessionInput,
} from '@nexus/contracts';
import {
  CallbackTicketStatus,
  CallStatus,
  CallTransferStatus,
  Prisma,
  SessionChannel,
  SessionStatus,
  SipRouteStatus,
  SipTransferMode,
} from '@nexus/database';
import { redactString } from '@nexus/integration-sdk';
import { CredentialVaultService } from '../credentials/credential-vault.service.js';
import { DatabaseService } from '../database/database.service.js';
import { UsageService, type CallUsageBreakdown } from '../usage/usage.service.js';
import { SIP_TRANSFER_PROVIDER, type SipTransferProvider } from './sip-transfer.provider.js';

export interface CallSessionView {
  id: string;
  tenantId: string;
  sessionId: string | null;
  agentConfigId: string;
  integrationId: string | null;
  channel: string;
  status: CallStatusValue;
  livekitRoomName: string;
  sipCallId: string | null;
  didNumber: string | null;
  callerMasked: string;
  consentAnnounced: boolean;
  consentAcknowledged: boolean;
  outcomeTag: string | null;
  transferMode: string | null;
  transferStatus: string;
  transferTargetMasked: string | null;
  summary: string | null;
  hasEncryptedTranscript: boolean;
  transcriptExpiresAt: string | null;
  latencySummary: Record<string, unknown>;
  failureReason: string | null;
  startedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  durationSeconds: number;
}

export interface CompleteCallResult {
  call: CallSessionView;
  usage: CallUsageBreakdown;
  alreadyFinalized: boolean;
}

const TERMINAL_STATUSES = new Set<CallStatusValue>(['COMPLETED', 'FAILED', 'ABANDONED']);

@Injectable()
export class CallsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly vault: CredentialVaultService,
    private readonly usage: UsageService,
    @Inject(SIP_TRANSFER_PROVIDER) private readonly sipTransfer: SipTransferProvider,
  ) {}

  public async createSipRoute(tenantId: string, input: CreateSipRouteInput) {
    return this.db.runInTenantTx(tenantId, async (tx) => {
      if (input.agentConfigId) {
        const agent = await tx.agentConfig.findFirst({
          where: { id: input.agentConfigId, tenantId },
        });
        if (!agent) {
          throw new NotFoundException('Agent configuration not found for tenant');
        }
      }

      try {
        const created = await tx.sipNumberRoute.create({
          data: {
            id: randomUUID(),
            tenantId,
            agentConfigId: input.agentConfigId ?? null,
            integrationId: input.integrationId ?? null,
            didNumber: input.didNumber,
            sipTrunkId: input.sipTrunkId ?? null,
            transferMode: input.transferMode as SipTransferMode,
            escalationPhone: input.escalationPhone ?? null,
            recordingConsentRequired: input.recordingConsentRequired,
            status: SipRouteStatus.ACTIVE,
          },
        });
        return {
          id: created.id,
          tenantId: created.tenantId,
          didNumber: created.didNumber,
          agentConfigId: created.agentConfigId,
          integrationId: created.integrationId,
          sipTrunkId: created.sipTrunkId,
          transferMode: created.transferMode,
          escalationPhone: created.escalationPhone,
          recordingConsentRequired: created.recordingConsentRequired,
          status: created.status,
          createdAt: created.createdAt.toISOString(),
        };
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw new ConflictException(`DID number ${input.didNumber} is already assigned`);
        }
        throw err;
      }
    });
  }

  public async deleteSipRoute(tenantId: string, routeId: string) {
    return this.db.runInTenantTx(tenantId, async (tx) => {
      const existing = await tx.sipNumberRoute.findFirst({
        where: { id: routeId, tenantId },
      });
      if (!existing) {
        throw new NotFoundException('SIP route not found for tenant');
      }
      await tx.sipNumberRoute.delete({ where: { id: existing.id } });
      return { deleted: true, id: existing.id, didNumber: existing.didNumber };
    });
  }

  /**
   * Reassigns an existing DID (or creates a new route) to `tenantId`.
   * Restricted at controller level to platform operators (`SUPER_ADMIN`, `FDE_ENGINEER`).
   */
  public async upsertSipRouteForTenant(tenantId: string, input: CreateSipRouteInput) {
    await this.db.runAsSystem(async (prisma) => {
      await prisma.sipNumberRoute.deleteMany({
        where: { didNumber: input.didNumber },
      });
    });
    return this.createSipRoute(tenantId, input);
  }

  public async listSipRoutes(tenantId: string) {
    return this.db.runInTenantTx(tenantId, async (tx) => {
      const rows = await tx.sipNumberRoute.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map((r) => ({
        id: r.id,
        tenantId: r.tenantId,
        didNumber: r.didNumber,
        agentConfigId: r.agentConfigId,
        integrationId: r.integrationId,
        sipTrunkId: r.sipTrunkId,
        transferMode: r.transferMode,
        escalationPhone: r.escalationPhone,
        recordingConsentRequired: r.recordingConsentRequired,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
      }));
    });
  }

  /**
   * Inbound LiveKit SIP dispatch resolution: maps dialed DID (`toNumber`) -> tenant + active agent + consent policy.
   * Uses `runAsSystem` because inbound SIP calls arrive knowing only the dialed DID before tenant context exists.
   */
  public async resolveInboundDid(input: ResolveSipDispatchInput) {
    const route = await this.db.runAsSystem((prisma) =>
      prisma.sipNumberRoute.findFirst({
        where: {
          didNumber: input.toNumber,
          status: SipRouteStatus.ACTIVE,
        },
        include: {
          tenant: { select: { id: true, name: true, timezone: true, status: true } },
          agentConfig: true,
        },
      }),
    );

    if (!route || route.tenant.status !== 'ACTIVE') {
      throw new NotFoundException(`No active SIP route found for DID ${input.toNumber}`);
    }

    const agent =
      route.agentConfig ??
      (await this.db.runInTenantTx(route.tenantId, (tx) =>
        tx.agentConfig.findFirst({
          where: { tenantId: route.tenantId, isActive: true },
          orderBy: { createdAt: 'desc' },
        }),
      ));

    if (!agent) {
      throw new NotFoundException('No active AI agent configured for routed tenant');
    }

    return {
      routeId: route.id,
      tenantId: route.tenantId,
      tenantName: route.tenant.name,
      timezone: route.tenant.timezone,
      didNumber: route.didNumber,
      callerMasked: maskPhoneNumber(input.fromNumber),
      agentConfigId: agent.id,
      integrationId: route.integrationId,
      sipTrunkId: route.sipTrunkId,
      transferMode: route.transferMode,
      escalationPhone: route.escalationPhone ?? agent.escalationPhone,
      recordingConsentRequired: route.recordingConsentRequired,
      consentDisclosure: agent.consentDisclosure,
      greetingText: agent.greetingText,
      murfVoiceId: agent.murfVoiceId,
      murfSttModel: agent.murfSttModel,
    };
  }

  public async startCall(tenantId: string, input: StartCallSessionInput): Promise<CallSessionView> {
    return this.db.runInTenantTx(tenantId, async (tx) => {
      const agent = input.agentConfigId
        ? await tx.agentConfig.findFirst({ where: { id: input.agentConfigId, tenantId } })
        : await tx.agentConfig.findFirst({
            where: { tenantId, isActive: true },
            orderBy: { createdAt: 'desc' },
          });

      if (!agent) {
        throw new NotFoundException('No active agent configuration found for tenant');
      }

      if (input.sessionId) {
        const session = await tx.conversationSession.findFirst({
          where: { id: input.sessionId, tenantId },
        });
        if (!session) {
          throw new NotFoundException('Linked conversation session not found for tenant');
        }
      }

      const created = await tx.callSession.create({
        data: {
          id: randomUUID(),
          tenantId,
          sessionId: input.sessionId ?? null,
          agentConfigId: agent.id,
          integrationId: input.integrationId ?? null,
          channel: input.channel as SessionChannel,
          status: CallStatus.RINGING,
          livekitRoomName: input.livekitRoomName,
          sipCallId: input.sipCallId ?? null,
          sipParticipantIdentity: input.sipParticipantIdentity ?? null,
          didNumber: input.didNumber ?? null,
          callerMasked: maskPhoneNumber(input.callerNumber),
        },
      });

      return this.toCallView(created);
    });
  }

  public async answerCall(
    tenantId: string,
    callId: string,
    input: AnswerCallInput,
  ): Promise<CallSessionView> {
    return this.db.runInTenantTx(tenantId, async (tx) => {
      const existing = await tx.callSession.findFirst({ where: { id: callId, tenantId } });
      if (!existing) {
        throw new NotFoundException('Call session not found');
      }

      const currentStatus = existing.status as CallStatusValue;
      if (!isValidCallTransition(currentStatus, 'ACTIVE')) {
        throw new BadRequestException(
          `Cannot transition call from ${currentStatus} to ACTIVE`,
        );
      }

      const updated = await tx.callSession.update({
        where: { id: callId },
        data: {
          status: CallStatus.ACTIVE,
          answeredAt: existing.answeredAt ?? new Date(),
          consentAnnounced: input.consentAnnounced,
          consentAcknowledged: input.consentAcknowledged,
        },
      });

      return this.toCallView(updated);
    });
  }

  /**
   * Executes human handoff via LiveKit SIP REFER or WARM_BRIDGE dial-out.
   * If carrier transfer fails or escalation phone is missing, deterministically creates an OPEN
   * CallbackTicket so no guest request is ever silently dropped.
   */
  public async initiateTransfer(
    tenantId: string,
    callId: string,
    input: InitiateTransferInput,
  ) {
    const context = await this.db.runInTenantTx(tenantId, async (tx) => {
      const call = await tx.callSession.findFirst({
        where: { id: callId, tenantId },
        include: { agentConfig: true },
      });
      if (!call) {
        throw new NotFoundException('Call session not found');
      }

      const currentStatus = call.status as CallStatusValue;
      if (!isValidCallTransition(currentStatus, 'TRANSFERRING')) {
        throw new BadRequestException(
          `Cannot initiate transfer while call is in ${currentStatus} state`,
        );
      }

      const route = call.didNumber
        ? await tx.sipNumberRoute.findFirst({
            where: { tenantId, didNumber: call.didNumber },
          })
        : null;

      await tx.callSession.update({
        where: { id: callId },
        data: { status: CallStatus.TRANSFERRING },
      });

      return { call, route };
    });

    const targetPhone =
      input.targetPhone ??
      context.route?.escalationPhone ??
      context.call.agentConfig.escalationPhone ??
      null;
    const transferMode: SipTransferModeValue =
      input.transferMode ??
      (context.route?.transferMode as SipTransferModeValue | undefined) ??
      'SIP_REFER';

    const transferResult = targetPhone
      ? await this.sipTransfer.executeTransfer({
          roomName: context.call.livekitRoomName,
          participantIdentity: context.call.sipParticipantIdentity ?? 'sip-caller',
          targetPhone,
          mode: transferMode,
          outboundTrunkId: context.route?.sipTrunkId ?? undefined,
          simulateFailure: input.simulateTransferFailure,
        })
      : {
          success: false,
          mode: transferMode,
          provider: 'local-sip-sim' as const,
          errorMessage: 'No escalation phone configured for tenant or SIP route',
        };

    return this.db.runInTenantTx(tenantId, async (tx) => {
      if (transferResult.success && targetPhone) {
        const updated = await tx.callSession.update({
          where: { id: callId },
          data: {
            status: CallStatus.TRANSFERRING,
            transferMode: transferMode as SipTransferMode,
            transferStatus: CallTransferStatus.INITIATED,
            transferTargetMasked: maskPhoneNumber(targetPhone),
            outcomeTag: 'TRANSFERRED',
          },
        });

        return {
          transferred: true,
          transferMode,
          transferId: transferResult.transferId ?? null,
          provider: transferResult.provider,
          call: this.toCallView(updated),
          callbackTicket: null,
        };
      }

      // Deterministic fallback: create OPEN CallbackTicket and keep call cleanly recoverable
      const ticket = await tx.callbackTicket.create({
        data: {
          id: randomUUID(),
          tenantId,
          callSessionId: callId,
          callerMasked: context.call.callerMasked,
          escalationPhone: targetPhone,
          reason: redactString(input.reason),
          notes: input.notes
            ? redactString(input.notes)
            : redactString(transferResult.errorMessage ?? 'Transfer failed'),
          status: CallbackTicketStatus.OPEN,
        },
      });

      const updated = await tx.callSession.update({
        where: { id: callId },
        data: {
          status: CallStatus.ACTIVE,
          transferMode: transferMode as SipTransferMode,
          transferStatus: CallTransferStatus.FAILED_CALLBACK,
          transferTargetMasked: targetPhone ? maskPhoneNumber(targetPhone) : null,
          outcomeTag: 'CALLBACK_SCHEDULED',
          failureReason: transferResult.errorMessage ?? 'Transfer failed',
        },
      });

      return {
        transferred: false,
        transferMode,
        transferId: null,
        provider: transferResult.provider,
        errorMessage: transferResult.errorMessage ?? 'Transfer failed',
        call: this.toCallView(updated),
        callbackTicket: {
          id: ticket.id,
          callSessionId: ticket.callSessionId,
          callerMasked: ticket.callerMasked,
          escalationPhone: ticket.escalationPhone,
          reason: ticket.reason,
          notes: ticket.notes,
          status: ticket.status,
          createdAt: ticket.createdAt.toISOString(),
        },
      };
    });
  }

  /**
   * Idempotent deterministic call completion / mid-call hangup cleanup.
   * Persists envelope-encrypted transcript (with retention TTL), transitions state cleanly,
   * closes linked conversation session, and appends exact metered usage records.
   */
  public async completeCall(
    tenantId: string,
    callId: string,
    input: CompleteCallInput,
  ): Promise<CompleteCallResult> {
    const existing = await this.db.runInTenantTx(tenantId, (tx) =>
      tx.callSession.findFirst({
        where: { id: callId, tenantId },
        include: {
          tenant: { select: { retentionPolicy: true } },
          session: {
            select: {
              id: true,
              status: true,
              totalInputTokens: true,
              totalOutputTokens: true,
              totalToolCalls: true,
            },
          },
        },
      }),
    );

    if (!existing) {
      throw new NotFoundException('Call session not found');
    }

    const currentStatus = existing.status as CallStatusValue;
    if (TERMINAL_STATUSES.has(currentStatus)) {
      const existingUsage = await this.usage.getCallUsage(tenantId, callId);
      return {
        call: this.toCallView(existing),
        usage: existingUsage,
        alreadyFinalized: true,
      };
    }

    if (!isValidCallTransition(currentStatus, input.finalStatus)) {
      throw new BadRequestException(
        `Cannot transition call from ${currentStatus} to ${input.finalStatus}`,
      );
    }

    const endedAt = new Date();
    const billingStart = existing.answeredAt ?? existing.startedAt;
    const computedDuration = Math.max(
      0,
      Math.round((endedAt.getTime() - billingStart.getTime()) / 1000),
    );
    const durationSeconds = input.durationSeconds ?? computedDuration;

    const retentionObj =
      existing.tenant.retentionPolicy && typeof existing.tenant.retentionPolicy === 'object'
        ? (existing.tenant.retentionPolicy as { transcriptTtlDays?: unknown })
        : {};
    const ttlDays =
      typeof retentionObj.transcriptTtlDays === 'number' && retentionObj.transcriptTtlDays > 0
        ? retentionObj.transcriptTtlDays
        : 30;
    const transcriptExpiresAt = new Date(endedAt.getTime() + ttlDays * 86_400_000);

    let encryptedBlob: Awaited<ReturnType<CredentialVaultService['encryptTenantBlob']>> | null =
      null;
    if (input.transcript && input.transcript.length > 0) {
      const redactedTranscript = input.transcript.map((entry) => ({
        role: entry.role,
        text: redactString(entry.text),
        timestamp: entry.timestamp ?? endedAt.toISOString(),
      }));
      encryptedBlob = await this.vault.encryptTenantBlob(tenantId, callId, redactedTranscript);
    }

    const finalTransferStatus =
      existing.transferStatus === CallTransferStatus.INITIATED && input.finalStatus === 'COMPLETED'
        ? CallTransferStatus.COMPLETED
        : existing.transferStatus;

    const resolvedOutcome =
      input.outcomeTag ??
      existing.outcomeTag ??
      (input.finalStatus === 'ABANDONED'
        ? 'ABANDONED'
        : input.finalStatus === 'FAILED'
          ? 'FAILED_UPSTREAM'
          : 'RESOLVED');

    const updatedCall = await this.db.runInTenantTx(tenantId, async (tx) => {
      const updated = await tx.callSession.update({
        where: { id: callId },
        data: {
          status: input.finalStatus as CallStatus,
          endedAt,
          durationSeconds,
          outcomeTag: resolvedOutcome,
          transferStatus: finalTransferStatus,
          summary: input.summary ? redactString(input.summary) : existing.summary,
          failureReason: input.failureReason
            ? redactString(input.failureReason)
            : existing.failureReason,
          latencySummary: (input.latencySummary ?? existing.latencySummary ?? {}) as Prisma.InputJsonValue,
          ...(encryptedBlob
            ? {
                encryptedTranscript: encryptedBlob.encryptedPayload,
                encryptedTranscriptDek: encryptedBlob.encryptedDek,
                transcriptIv: encryptedBlob.iv,
                transcriptAuthTag: encryptedBlob.authTag,
                transcriptKmsKeyId: encryptedBlob.kmsKeyId,
                transcriptExpiresAt,
              }
            : {}),
        },
      });

      if (existing.session && existing.session.status === SessionStatus.ACTIVE) {
        await tx.conversationSession.update({
          where: { id: existing.session.id },
          data: {
            status:
              input.finalStatus === 'FAILED' ? SessionStatus.FAILED : SessionStatus.COMPLETED,
          },
        });
      }

      return updated;
    });

    const telephonySeconds = input.usage?.telephonySeconds ?? durationSeconds;
    const murfSttSeconds = input.usage?.murfSttSeconds ?? 0;
    const murfTtsChars = input.usage?.murfTtsChars ?? 0;
    const llmInputTokens =
      input.usage?.llmInputTokens ?? existing.session?.totalInputTokens ?? 0;
    const llmOutputTokens =
      input.usage?.llmOutputTokens ?? existing.session?.totalOutputTokens ?? 0;
    const pmsApiCalls = input.usage?.pmsApiCalls ?? existing.session?.totalToolCalls ?? 0;

    const usageBreakdown = await this.usage.recordCallUsage(tenantId, {
      callSessionId: callId,
      sessionId: existing.sessionId,
      metrics: [
        { metricType: 'TELEPHONY_SECONDS', quantity: telephonySeconds },
        { metricType: 'MURF_STT_SECONDS', quantity: murfSttSeconds },
        { metricType: 'MURF_TTS_CHARS', quantity: murfTtsChars },
        { metricType: 'LLM_INPUT_TOKENS', quantity: llmInputTokens },
        { metricType: 'LLM_OUTPUT_TOKENS', quantity: llmOutputTokens },
        { metricType: 'PMS_API_CALLS', quantity: pmsApiCalls },
      ],
    });

    return {
      call: this.toCallView(updatedCall),
      usage: usageBreakdown,
      alreadyFinalized: false,
    };
  }

  public async listCalls(tenantId: string): Promise<CallSessionView[]> {
    const rows = await this.db.runInTenantTx(tenantId, (tx) =>
      tx.callSession.findMany({
        where: { tenantId },
        orderBy: { startedAt: 'desc' },
        take: 100,
      }),
    );
    return rows.map((r) => this.toCallView(r));
  }

  public async getCall(tenantId: string, callId: string): Promise<CallSessionView> {
    const row = await this.db.runInTenantTx(tenantId, (tx) =>
      tx.callSession.findFirst({ where: { id: callId, tenantId } }),
    );
    if (!row) {
      throw new NotFoundException('Call session not found');
    }
    return this.toCallView(row);
  }

  public async getDecryptedTranscript(tenantId: string, callId: string) {
    const row = await this.db.runInTenantTx(tenantId, (tx) =>
      tx.callSession.findFirst({ where: { id: callId, tenantId } }),
    );
    if (!row) {
      throw new NotFoundException('Call session not found');
    }
    if (
      !row.encryptedTranscript ||
      !row.encryptedTranscriptDek ||
      !row.transcriptIv ||
      !row.transcriptAuthTag
    ) {
      return {
        callId: row.id,
        transcript: [],
        expiresAt: row.transcriptExpiresAt?.toISOString() ?? null,
      };
    }

    if (row.transcriptExpiresAt && row.transcriptExpiresAt.getTime() <= Date.now()) {
      return {
        callId: row.id,
        expired: true,
        transcript: [],
        expiresAt: row.transcriptExpiresAt.toISOString(),
      };
    }

    const transcript = await this.vault.decryptTenantBlob<
      Array<{ role: string; text: string; timestamp: string }>
    >(tenantId, callId, {
      encryptedPayload: row.encryptedTranscript,
      encryptedDek: row.encryptedTranscriptDek,
      iv: row.transcriptIv,
      authTag: row.transcriptAuthTag,
    });

    return {
      callId: row.id,
      expired: false,
      transcript,
      expiresAt: row.transcriptExpiresAt?.toISOString() ?? null,
    };
  }

  public async listCallbackTickets(tenantId: string) {
    const rows = await this.db.runInTenantTx(tenantId, (tx) =>
      tx.callbackTicket.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    );
    return rows.map((t) => ({
      id: t.id,
      callSessionId: t.callSessionId,
      callerMasked: t.callerMasked,
      escalationPhone: t.escalationPhone,
      reason: t.reason,
      notes: t.notes,
      status: t.status,
      createdAt: t.createdAt.toISOString(),
    }));
  }

  private toCallView(row: {
    id: string;
    tenantId: string;
    sessionId: string | null;
    agentConfigId: string;
    integrationId: string | null;
    channel: string;
    status: string;
    livekitRoomName: string;
    sipCallId: string | null;
    didNumber: string | null;
    callerMasked: string;
    consentAnnounced: boolean;
    consentAcknowledged: boolean;
    outcomeTag: string | null;
    transferMode: string | null;
    transferStatus: string;
    transferTargetMasked: string | null;
    summary: string | null;
    encryptedTranscript: Uint8Array | null;
    transcriptExpiresAt: Date | null;
    latencySummary: unknown;
    failureReason: string | null;
    startedAt: Date;
    answeredAt: Date | null;
    endedAt: Date | null;
    durationSeconds: number;
  }): CallSessionView {
    return {
      id: row.id,
      tenantId: row.tenantId,
      sessionId: row.sessionId,
      agentConfigId: row.agentConfigId,
      integrationId: row.integrationId,
      channel: row.channel,
      status: row.status as CallStatusValue,
      livekitRoomName: row.livekitRoomName,
      sipCallId: row.sipCallId,
      didNumber: row.didNumber,
      callerMasked: row.callerMasked,
      consentAnnounced: row.consentAnnounced,
      consentAcknowledged: row.consentAcknowledged,
      outcomeTag: row.outcomeTag,
      transferMode: row.transferMode,
      transferStatus: row.transferStatus,
      transferTargetMasked: row.transferTargetMasked,
      summary: row.summary,
      hasEncryptedTranscript: Boolean(row.encryptedTranscript),
      transcriptExpiresAt: row.transcriptExpiresAt?.toISOString() ?? null,
      latencySummary:
        row.latencySummary && typeof row.latencySummary === 'object'
          ? (row.latencySummary as Record<string, unknown>)
          : {},
      failureReason: row.failureReason,
      startedAt: row.startedAt.toISOString(),
      answeredAt: row.answeredAt?.toISOString() ?? null,
      endedAt: row.endedAt?.toISOString() ?? null,
      durationSeconds: row.durationSeconds,
    };
  }
}
