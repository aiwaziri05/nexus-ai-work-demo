import type {
  BusinessToolDefinition,
  LlmProviderKey,
  StoredConversationMessage,
} from '@nexus/contracts';

export interface LlmToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  thoughtSignature?: string;
}

export interface LlmGenerateRequest {
  model: string;
  temperature: number;
  systemPrompt: string;
  messages: StoredConversationMessage[];
  tools: BusinessToolDefinition[];
  correlationId: string;
  timeoutMs?: number;
}

export interface LlmGenerateResult {
  text: string;
  toolCalls: LlmToolCall[];
  inputTokens: number;
  outputTokens: number;
  finishReason: string;
}

export type LlmStreamChunk = {
  type: 'text';
  text: string;
};

export interface LlmProvider {
  readonly providerKey: LlmProviderKey;
  generate(request: LlmGenerateRequest): Promise<LlmGenerateResult>;
  generateStream?(request: LlmGenerateRequest): AsyncGenerator<LlmStreamChunk, LlmGenerateResult, void>;
}
