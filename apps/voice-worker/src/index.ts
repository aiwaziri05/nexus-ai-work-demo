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

const NOISE_RESISTANT_VAD_OPTIONS = {
  // Note: @livekit/agents-plugin-silero uses MILLISECONDS for durations!
  // Ignore ambient room noise, fan hum, distant TV/chatter, and short pops (<180ms)
  activationThreshold: 0.72,
  minSpeechDuration: 180,
  minSilenceDuration: 420,
  prefixPaddingDuration: 300,
} as const;

export default defineAgent({
  prewarm: async (proc: JobProcess) => {
    proc.userData.vad = await silero.VAD.load(NOISE_RESISTANT_VAD_OPTIONS);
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
    const rawToNumber = meta.toNumber ?? sipAttrs['sip.trunkPhoneNumber'];
    const toNumber =
      rawToNumber && /^\d{7,15}$/.test(rawToNumber.trim())
        ? `+${rawToNumber.trim()}`
        : rawToNumber?.trim();
    const fromNumber = meta.fromNumber ?? sipAttrs['sip.phoneNumber'];
    const sipCallId = meta.sipCallId ?? sipAttrs['sip.callID'];
    const sipParticipantIdentity =
      meta.sipParticipantIdentity ?? (sipAttrs['sip.callID'] ? callerParticipant?.identity : undefined);

    const tracker = new VoiceLatencyTracker();
    const coreApi = new CoreApiClient({
      baseUrl: env.CORE_API_URL,
      bearerToken: env.CORE_API_TOKEN,
      adminApiKey: env.CORE_API_KEY,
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
        .catch((err) => {
          console.warn(
            `[VOICE-WORKER] resolveSipDid failed for ${toNumber}:`,
            err instanceof Error ? err.message : String(err),
          );
          return null;
        });
      if (resolved) {
        if (!env.CORE_API_KEY && env.DEFAULT_TENANT_ID && resolved.tenantId !== env.DEFAULT_TENANT_ID) {
          console.warn(
            `[VOICE-WORKER] SIP route ${toNumber} belongs to tenant ${resolved.tenantId} (${resolved.tenantName}), but CORE_API_TOKEN is scoped to ${env.DEFAULT_TENANT_ID}. Falling back to DEFAULT_TENANT_ID — reassign the SIP route (PUT /v1/tenants/${env.DEFAULT_TENANT_ID}/sip-routes) or set CORE_API_KEY for multi-tenant SIP.`,
          );
          channel = 'SIP_PHONE';
        } else {
          tenantId = resolved.tenantId;
          agentConfigId = resolved.agentConfigId;
          integrationId = resolved.integrationId ?? undefined;
          channel = 'SIP_PHONE';
        }
      }
    }

    if (!tenantId) {
      throw new Error(
        'Room metadata (tenantId or toNumber), SIP DID route, or DEFAULT_TENANT_ID is required to bootstrap voice session',
      );
    }

    let bootstrapped;
    try {
      bootstrapped = await coreApi.bootstrapSession({
        tenantId,
        channel,
        agentConfigId,
        integrationId,
      });
    } catch (err) {
      console.error(
        `[VOICE-WORKER] Failed to bootstrap session for tenant ${tenantId} at ${env.CORE_API_URL}:`,
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }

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

    const vad =
      (ctx.proc.userData.vad as silero.VAD | undefined) ??
      (await silero.VAD.load(NOISE_RESISTANT_VAD_OPTIONS));
    const session = new voice.AgentSession({
      vad,
      stt: sttPlugin,
      llm: coreLlm,
      tts: ttsPlugin,
      turnHandling: {
        // Disable speculative multi-call preemptive generation so every finalized utterance
        // executes exactly ONE clean orchestrated turn (zero duplicate turns / zero filler spam).
        preemptiveGeneration: { enabled: false },
        // Snappy endpointing once the caller actually finishes speaking
        endpointing: {
          mode: 'fixed',
          minDelay: 350,
          maxDelay: 2_200,
        },
        // Require sustained intentional speech (>=650ms AND >=2 words) to interrupt Judith,
        // and automatically resume if background noise caused a false pause.
        interruption: {
          enabled: true,
          discardAudioIfUninterruptible: true,
          minDuration: 650,
          minWords: 2,
          falseInterruptionTimeout: 1_500,
          resumeFalseInterruption: true,
          backchannelBoundary: [1_000, 1_000],
        },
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
    await session.say(openingLine, { allowInterruptions: false });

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
