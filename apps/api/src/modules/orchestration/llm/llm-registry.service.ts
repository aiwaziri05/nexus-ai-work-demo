import { Injectable } from '@nestjs/common';
import { IntegrationError, type LlmProviderKey } from '@nexus/contracts';
import { GeminiLlmProvider } from './gemini-llm.provider.js';
import type { LlmProvider } from './llm-provider.interface.js';
import { MockLlmProvider } from './mock-llm.provider.js';
import { OpenAiLlmProvider } from './openai-llm.provider.js';

@Injectable()
export class LlmRegistryService {
  private readonly providers = new Map<LlmProviderKey, LlmProvider>();

  constructor(
    gemini: GeminiLlmProvider,
    openai: OpenAiLlmProvider,
    mock: MockLlmProvider,
  ) {
    this.providers.set(gemini.providerKey, gemini);
    this.providers.set(openai.providerKey, openai);
    this.providers.set(mock.providerKey, mock);
  }

  public resolve(providerKey: string): LlmProvider {
    const provider = this.providers.get(providerKey as LlmProviderKey);
    if (!provider) {
      throw new IntegrationError({
        code: 'VALIDATION_ERROR',
        message: `Unsupported LLM provider "${providerKey}"`,
        retryable: false,
      });
    }
    return provider;
  }
}
