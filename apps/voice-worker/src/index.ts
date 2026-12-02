import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ServerOptions,
  cli,
  defineAgent,
  voice,
  type JobContext,
  type JobProcess,
} from '@livekit/agents';
import * as silero from '@livekit/agents-plugin-silero';
import { MurfSpeechProviderFactory } from '@nexus/voice-murf';
import { voiceWorkerEnvSchema } from './config.js';
import { CoreApiClient } from './core-api.client.js';
import { NexusApiLlm } from './nexus-api.llm.js';
import { VoiceLatencyTracker } from './telemetry.js';

const rootEnvPath = resolve(import.meta.dirname, '..', '..', '..', '.env');
if (existsSync(rootEnvPath)) {
  process.loadEnvFile(rootEnvPath);
}
const demoEnvPath = resolve(import.meta.dirname, '..', '..', '..', '.env.voice-demo');
if (existsSync(demoEnvPath)) {
  process.loadEnvFile(demoEnvPath);
}

interface RoomDispatchMetadata {
  tenantId?: string;
  agentConfigId?: string;
  integrationId?: string;
  channel?: 'WEBRTC' | 'SIP_PHONE';
  toNumber?: string;
  fromNumber?: string;
  sipCallId?: string;
  sipParticipantIdentity?: string;
}

function parseRoomMetadata(raw: string | undefined): RoomDispatchMetadata {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as RoomDispatchMetadata;
  } catch {
    return {};
  }
}

export default defineAgent({
  prewarm: async (proc: JobProcess) => {
    proc.userData.vad = await silero.VAD.load();
  },
  entry: async (ctx: JobContext) => {
    const env = voiceWorkerEnvSchema.parse(process.env);
    await ctx.connect();

    const meta = parseRoomMetadata(ctx.room.metadata);

    // Wait briefly for the caller participant (WebRTC or LiveKit SIP) so we can read native
    // LiveKit SIP attributes (`sip.trunkPhoneNumber`, `sip.phoneNumber`, `sip.callID`).
    const callerParticipant = await Promise.race([
      ctx.waitForParticipant(),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1_500)),
    ]);
    const sipAttrs = callerParticipant?.attributes ?? {};
    const toNumber = meta.toNumber ?? sipAttrs['sip.trunkPhoneNumber'];
    const fromNumber = meta.fromNumber ?? sipAttrs['sip.phoneNumber'];
    const sipCallId = meta.sipCallId ?? sipAttrs['sip.callID'];
    const sipParticipantIdentity =
      meta.sipParticipantIdentity ?? (sipAttrs['sip.callID'] ? callerParticipant?.identity : undefined);

    const tracker = new VoiceLatencyTracker();
    const coreApi = new CoreApiClient({
      baseUrl: env.CORE_API_URL,
      bearerToken: env.CORE_API_TOKEN,
    });

    // Resolve tenant + agent from dialed DID on inbound SIP calls, or fall back to room metadata / DEFAULT_TENANT_ID
    let tenantId = meta.tenantId ?? env.DEFAULT_TENANT_ID;
    let agentConfigId = meta.agentConfigId;
    let integrationId = meta.integrationId;
    let channel: 'WEBRTC' | 'SIP_PHONE' = meta.channel ?? (toNumber ? 'SIP_PHONE' : 'WEBRTC');

    if (toNumber) {
      const resolved = await coreApi
        .resolveSipDid({
          toNumber,
          fromNumber,
        })
        .catch(() => null);
      if (resolved) {
        tenantId = resolved.tenantId;
        agentConfigId = resolved.agentConfigId;
        integrationId = resolved.integrationId ?? undefined;
        channel = 'SIP_PHONE';
      }
    }

    if (!tenantId) {
      throw new Error(
        'Room metadata (tenantId or toNumber), SIP DID route, or DEFAULT_TENANT_ID is required to bootstrap voice session',
      );
    }

    const bootstrapped = await coreApi.bootstrapSession({
      tenantId,
      channel,
      agentConfigId,
      integrationId,
    });

    // Register CallSession in Core API (RINGING -> ACTIVE -> COMPLETED/ABANDONED)
    const callRecord = await coreApi
      .startCall({
        tenantId,
        sessionId: bootstrapped.sessionId,
        agentConfigId: bootstrapped.agentConfigId,
        integrationId,
        channel,
        livekitRoomName: ctx.room.name ?? `room-${Date.now()}`,
        sipCallId,
        sipParticipantIdentity,
        didNumber: toNumber,
        callerNumber: fromNumber,
      })
      .catch((err) => {
        console.warn(
          '[VOICE-WORKER] startCall failed (continuing voice session):',
          err instanceof Error ? err.message : String(err),
        );
        return null;
      });

    console.log(
      `[VOICE-WORKER] Joined room "${ctx.room.name}" -> session ${bootstrapped.sessionId}, call ${callRecord?.id ?? 'untracked'} (voice: ${bootstrapped.murfVoiceId}, stt: ${bootstrapped.murfSttModel})`,
    );

    const speechFactory = new MurfSpeechProviderFactory({
      apiKey: env.MURF_API_KEY,
      finchWsUrl: env.MURF_FINCH_WS_URL,
      falconWsUrl: env.MURF_FALCON_WS_URL,
      telemetry: tracker,
    });

    const sttPlugin = speechFactory.createStt({
      model: bootstrapped.murfSttModel,
      language: 'en',
    });
    const ttsPlugin = speechFactory.createTts({
      model: 'falcon-2.1',
      voiceId:
        bootstrapped.murfVoiceId === 'en-GB-ruby' || bootstrapped.murfVoiceId === 'Matthew'
          ? 'Judith'
          : bootstrapped.murfVoiceId,
      style: 'Conversational',
    });

    // Pre-warm Murf connections ahead of the first turn
    sttPlugin.prewarm();
    ttsPlugin.prewarm();

    let callOutcome: 'RESOLVED' | 'TRANSFERRED' | 'CALLBACK_SCHEDULED' | 'ABANDONED' | 'FAILED_UPSTREAM' =
      'RESOLVED';
    let finalized = false;
    const callStartedAtMs = Date.now();

    const coreLlm = new NexusApiLlm({
      coreApi,
      tenantId,
      sessionId: bootstrapped.sessionId,
      fillerDelayMs: env.FILLER_DELAY_MS,
      tracker,
      onEscalation: (esc) => {
        console.log(
          `[VOICE-WORKER] Session ${bootstrapped.sessionId} escalated (${esc.reason}) -> ${esc.escalationPhone ?? 'callback queue'}`,
        );
        if (callRecord) {
          void coreApi
            .initiateTransfer({
              tenantId,
              callId: callRecord.id,
              reason: esc.reason,
              targetPhone: esc.escalationPhone ?? undefined,
            })
            .then((res) => {
              callOutcome = res.transferred ? 'TRANSFERRED' : 'CALLBACK_SCHEDULED';
            })
            .catch((err) => {
              callOutcome = 'CALLBACK_SCHEDULED';
              console.error(
                '[VOICE-WORKER] initiateTransfer error:',
                err instanceof Error ? err.message : String(err),
              );
            });
        }
      },
    });

    const vad = (ctx.proc.userData.vad as silero.VAD | undefined) ?? (await silero.VAD.load());
    const session = new voice.AgentSession({
      vad,
      stt: sttPlugin,
      llm: coreLlm,
      tts: ttsPlugin,
      voiceOptions: {
        allowInterruptions: true,
        minInterruptionDuration: 300,
      },
    });

    await session.start({
      room: ctx.room,
      agent: new voice.Agent({
        instructions: 'Bridge voice turns strictly through Nexus Core API orchestrator.',
      }),
    });

    const openingLine = `${bootstrapped.consentDisclosure} ${bootstrapped.greetingText}`.trim();
    tracker.recordTtsChars(openingLine);
    tracker.recordTranscript('assistant', openingLine);
    await session.say(openingLine);

    if (callRecord) {
      await coreApi
        .answerCall({
          tenantId,
          callId: callRecord.id,
          consentAnnounced: true,
          consentAcknowledged: true,
        })
        .catch(() => {});
    }

    console.log(`[VOICE-WORKER] Greeting spoken for session ${bootstrapped.sessionId} — listening...`);

    ctx.addShutdownCallback(async () => {
      if (finalized) return;
      finalized = true;
      const summary = tracker.getSummary();
      const metered = tracker.getMeteredUsage();
      const durationSeconds = Math.max(1, Math.round((Date.now() - callStartedAtMs) / 1000));

      if (callRecord) {
        await coreApi
          .completeCall({
            tenantId,
            callId: callRecord.id,
            finalStatus: summary.totalTurns === 0 ? 'ABANDONED' : 'COMPLETED',
            outcomeTag: summary.totalTurns === 0 ? 'ABANDONED' : callOutcome,
            durationSeconds,
            transcript: tracker.getTranscript(),
            latencySummary: summary as unknown as Record<string, unknown>,
            usage: {
              telephonySeconds: durationSeconds,
              murfSttSeconds: metered.murfSttSeconds,
              murfTtsChars: metered.murfTtsChars,
            },
          })
          .catch((err) => {
            console.error(
              '[VOICE-WORKER] completeCall failed during shutdown:',
              err instanceof Error ? err.message : String(err),
            );
          });
      }

      console.log(
        `[VOICE-WORKER] Session ${bootstrapped.sessionId} finalized (${durationSeconds}s):`,
        JSON.stringify(summary),
      );
    });
  },
});

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  cli.runApp(
    new ServerOptions({
      agent: import.meta.filename,
      initializeProcessTimeout: 60_000,
      numIdleProcesses: 1,
    }),
  );
}
