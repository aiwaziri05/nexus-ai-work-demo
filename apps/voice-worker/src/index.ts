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
    const tenantId = meta.tenantId ?? env.DEFAULT_TENANT_ID;
    if (!tenantId) {
      throw new Error('Room metadata.tenantId or DEFAULT_TENANT_ID is required to bootstrap voice session');
    }

    const tracker = new VoiceLatencyTracker();
    const coreApi = new CoreApiClient({
      baseUrl: env.CORE_API_URL,
      bearerToken: env.CORE_API_TOKEN,
    });

    const bootstrapped = await coreApi.bootstrapSession({
      tenantId,
      channel: meta.channel ?? 'WEBRTC',
      agentConfigId: meta.agentConfigId,
      integrationId: meta.integrationId,
    });
    console.log(
      `[VOICE-WORKER] Joined room "${ctx.room.name}" -> session ${bootstrapped.sessionId} (voice: ${bootstrapped.murfVoiceId}, stt: ${bootstrapped.murfSttModel})`,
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

    await session.say(`${bootstrapped.consentDisclosure} ${bootstrapped.greetingText}`);
    console.log(`[VOICE-WORKER] Greeting spoken for session ${bootstrapped.sessionId} — listening...`);

    ctx.addShutdownCallback(async () => {
      console.log(
        `[VOICE-WORKER] Session ${bootstrapped.sessionId} latency summary:`,
        JSON.stringify(tracker.getSummary()),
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
