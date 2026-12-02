import { MurfFalconTTS, type MurfFalconTtsOptions } from './murf-falcon.tts.js';
import { MurfFinchSTT, type MurfFinchSttOptions } from './murf-finch.stt.js';
import type {
  SpeechProviderFactory,
  VoiceTelemetrySink,
} from './speech-provider.interface.js';

export * from './pcm-framer.js';
export * from './speech-provider.interface.js';
export * from './murf-finch.stt.js';
export * from './murf-falcon.tts.js';
export * from './nigerian-english-benchmark.js';

export interface MurfSpeechFactoryConfig {
  apiKey: string;
  finchWsUrl?: string;
  falconWsUrl?: string;
  telemetry?: VoiceTelemetrySink;
}

export class MurfSpeechProviderFactory implements SpeechProviderFactory {
  public readonly providerName = 'murf';

  constructor(private readonly config: MurfSpeechFactoryConfig) {}

  public createStt(options: { model: string; language?: string }): MurfFinchSTT {
    const sttOpts: MurfFinchSttOptions = {
      apiKey: this.config.apiKey,
      wsUrl: this.config.finchWsUrl,
      model: options.model,
      language: options.language,
      telemetry: this.config.telemetry,
    };
    return new MurfFinchSTT(sttOpts);
  }

  public createTts(options: {
    voiceId: string;
    model?: string;
    locale?: string;
    style?: string;
  }): MurfFalconTTS {
    const ttsOpts: MurfFalconTtsOptions = {
      apiKey: this.config.apiKey,
      wsUrl: this.config.falconWsUrl,
      model: options.model,
      voiceId: options.voiceId,
      locale: options.locale,
      style: options.style,
      telemetry: this.config.telemetry,
    };
    return new MurfFalconTTS(ttsOpts);
  }
}
