import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  IntegrationError,
  type BusinessToolDefinition,
  type JsonSchemaProperty,
  type StoredConversationMessage,
} from '@nexus/contracts';
import { z } from 'zod';
import type {
  LlmGenerateRequest,
  LlmGenerateResult,
  LlmProvider,
  LlmStreamChunk,
  LlmToolCall,
} from './llm-provider.interface.js';

interface GeminiSchema {
  type: 'OBJECT' | 'STRING' | 'NUMBER' | 'INTEGER' | 'BOOLEAN' | 'ARRAY';
  description?: string;
  enum?: string[];
  properties?: Record<string, GeminiSchema>;
  required?: string[];
  items?: GeminiSchema;
}

const geminiResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            role: z.string().optional(),
            parts: z
              .array(
                z.object({
                  text: z.string().optional(),
                  thoughtSignature: z.string().optional(),
                  functionCall: z
                    .object({
                      name: z.string().min(1),
                      args: z.record(z.string(), z.unknown()).optional(),
                    })
                    .optional(),
                }),
              )
              .default([]),
          })
          .optional(),
        finishReason: z.string().optional(),
      }),
    )
    .default([]),
  usageMetadata: z
    .object({
      promptTokenCount: z.number().int().optional(),
      candidatesTokenCount: z.number().int().optional(),
    })
    .optional(),
});

export function toGeminiSchema(prop: JsonSchemaProperty): GeminiSchema {
  const typeMap: Record<JsonSchemaProperty['type'], GeminiSchema['type']> = {
    object: 'OBJECT',
    string: 'STRING',
    number: 'NUMBER',
    integer: 'INTEGER',
    boolean: 'BOOLEAN',
    array: 'ARRAY',
  };

  return {
    type: typeMap[prop.type],
    ...(prop.description ? { description: prop.description } : {}),
    ...(prop.enum ? { enum: [...prop.enum] } : {}),
    ...(prop.properties
      ? {
          properties: Object.fromEntries(
            Object.entries(prop.properties).map(([k, v]) => [k, toGeminiSchema(v)]),
          ),
        }
      : {}),
    ...(prop.required ? { required: [...prop.required] } : {}),
    ...(prop.items ? { items: toGeminiSchema(prop.items) } : {}),
  };
}

export function buildGeminiContents(messages: StoredConversationMessage[]): Array<{
  role: 'user' | 'model';
  parts: Array<Record<string, unknown>>;
}> {
  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];

  for (const msg of messages) {
    if (msg.role === 'user') {
      contents.push({
        role: 'user',
        parts: [{ text: msg.content }],
      });
    } else if (msg.role === 'assistant') {
      const parts: Array<Record<string, unknown>> = [];
      if (msg.content.trim().length > 0) {
        parts.push({ text: msg.content });
      }
      for (const tc of msg.toolCalls ?? []) {
        parts.push({
          functionCall: {
            name: tc.name,
            args: tc.args,
          },
          ...(tc.thoughtSignature ? { thoughtSignature: tc.thoughtSignature } : {}),
        });
      }
      if (parts.length > 0) {
        contents.push({ role: 'model', parts });
      }
    } else if (msg.role === 'tool') {
      let responseObj: Record<string, unknown>;
      try {
        const parsed = JSON.parse(msg.content) as unknown;
        responseObj =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : { result: parsed };
      } catch {
        responseObj = { result: msg.content };
      }

      const fnPart = {
        functionResponse: {
          name: msg.toolName ?? 'business_tool',
          response: responseObj,
        },
      };

      // Gemini expects consecutive functionResponse parts grouped in a single user turn
      const prev = contents[contents.length - 1];
      if (prev && prev.role === 'user' && prev.parts.every((p) => 'functionResponse' in p)) {
        prev.parts.push(fnPart);
      } else {
        contents.push({ role: 'user', parts: [fnPart] });
      }
    }
  }

  return contents;
}

export function buildGeminiTools(tools: BusinessToolDefinition[]): Array<{
  functionDeclarations: Array<{
    name: string;
    description: string;
    parameters: GeminiSchema;
  }>;
}> {
  if (tools.length === 0) {
    return [];
  }
  return [
    {
      functionDeclarations: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: toGeminiSchema({
          type: 'object',
          properties: tool.parameters.properties,
          required: tool.parameters.required,
        }),
      })),
    },
  ];
}

/**
 * Primary live LLM provider: Google Gemini via official v1beta Generative Language REST API.
 * Uses `x-goog-api-key` header (never query strings) so credentials never leak in URL logs.
 */
@Injectable()
export class GeminiLlmProvider implements LlmProvider {
  public readonly providerKey = 'gemini' as const;
  private readonly logger = new Logger(GeminiLlmProvider.name);
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fallbackModels = [
    'gemini-3.5-flash',
    'gemini-3-flash-preview',
    'gemini-flash-lite-latest',
    'gemini-3.5-flash-lite',
  ];

  constructor(config: ConfigService) {
    this.apiKey = config.get<string>('GEMINI_API_KEY') ?? '';
    this.baseUrl = (
      config.get<string>('GEMINI_API_BASE_URL') ?? 'https://generativelanguage.googleapis.com'
    ).replace(/\/+$/, '');
  }

  public async generate(request: LlmGenerateRequest): Promise<LlmGenerateResult> {
    if (!this.apiKey) {
      throw new IntegrationError({
        code: 'AUTH_INVALID_CREDENTIALS',
        message: 'GEMINI_API_KEY is not configured for the Google Gemini LLM provider',
        retryable: false,
      });
    }

    const primaryModel = request.model.replace(/^models\//, '');
    const candidateModels = [
      primaryModel,
      ...this.fallbackModels.filter((m) => m !== primaryModel),
    ];
    const geminiTools = buildGeminiTools(request.tools);

    const body = {
      systemInstruction: {
        parts: [{ text: request.systemPrompt }],
      },
      contents: buildGeminiContents(request.messages),
      ...(geminiTools.length > 0
        ? {
            tools: geminiTools,
            toolConfig: {
              functionCallingConfig: { mode: 'AUTO' },
            },
          }
        : {}),
      generationConfig: {
        temperature: Math.min(Math.max(0, request.temperature), 0.5),
        maxOutputTokens: 384,
      },
    };

    const perAttemptTimeoutMs = Math.min(request.timeoutMs ?? 8_000, 12_000);
    let res: Response | null = null;
    let lastNetworkError: unknown = null;

    for (let idx = 0; idx < candidateModels.length; idx += 1) {
      const model = candidateModels[idx]!;
      const url = `${this.baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const isLastCandidate = idx === candidateModels.length - 1;
      const modelBody = model.startsWith('gemini-3')
        ? {
            ...body,
            generationConfig: {
              ...body.generationConfig,
              thinkingConfig: { thinkingLevel: 'minimal' },
            },
          }
        : body;

      try {
        res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey,
            'X-Correlation-Id': request.correlationId,
          },
          body: JSON.stringify(modelBody),
          signal: AbortSignal.timeout(perAttemptTimeoutMs),
        });
      } catch (err) {
        lastNetworkError = err;
        if (!isLastCandidate) {
          this.logger.warn(
            `Gemini model "${model}" failed/timed out — failing over to "${candidateModels[idx + 1]}"`,
          );
          continue;
        }
        const isTimeout =
          err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        throw new IntegrationError({
          code: isTimeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE',
          message: isTimeout
            ? `Google Gemini request timed out after ${perAttemptTimeoutMs}ms`
            : 'Unable to reach Google Gemini API',
          retryable: true,
          cause: err,
        });
      }

      if ((res.status === 503 || res.status === 429 || res.status === 404) && !isLastCandidate) {
        this.logger.warn(
          `Gemini model "${model}" returned HTTP ${res.status} — failing over to "${candidateModels[idx + 1]}"`,
        );
        continue;
      }
      break;
    }

    if (!res) {
      throw new IntegrationError({
        code: 'UPSTREAM_UNAVAILABLE',
        message: 'Unable to reach Google Gemini API',
        retryable: true,
        cause: lastNetworkError,
      });
    }

    if (!res.ok) {
      let apiMsg = `Google Gemini returned HTTP ${res.status}`;
      try {
        const errJson = (await res.json()) as { error?: { message?: string } };
        if (typeof errJson?.error?.message === 'string' && errJson.error.message.length > 0) {
          apiMsg = errJson.error.message.slice(0, 300);
        }
      } catch {
        // ignore unparseable body
      }

      if (res.status === 401 || res.status === 403) {
        throw new IntegrationError({
          code: 'AUTH_INVALID_CREDENTIALS',
          message: 'Google Gemini rejected API key or model access',
          retryable: false,
          upstreamStatus: res.status,
        });
      }
      if (res.status === 400) {
        throw new IntegrationError({
          code: 'VALIDATION_ERROR',
          message: apiMsg,
          retryable: false,
          upstreamStatus: res.status,
        });
      }
      if (res.status === 404) {
        throw new IntegrationError({
          code: 'RESOURCE_NOT_FOUND',
          message: apiMsg,
          retryable: false,
          upstreamStatus: res.status,
        });
      }
      if (res.status === 429) {
        throw new IntegrationError({
          code: 'RATE_LIMITED',
          message: 'Google Gemini rate limit exceeded',
          retryable: true,
          upstreamStatus: res.status,
          retryAfterSeconds: 2,
        });
      }
      throw new IntegrationError({
        code: 'UPSTREAM_UNAVAILABLE',
        message: apiMsg,
        retryable: res.status >= 500,
        upstreamStatus: res.status,
      });
    }

    const parsed = geminiResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      throw new IntegrationError({
        code: 'SCHEMA_DRIFT_ERROR',
        message: 'Google Gemini response failed schema validation',
        retryable: false,
      });
    }

    const candidate = parsed.data.candidates[0];
    const parts = candidate?.content?.parts ?? [];
    const textChunks: string[] = [];
    const toolCalls: LlmToolCall[] = [];

    for (const part of parts) {
      if (part.text) {
        textChunks.push(part.text);
      }
      if (part.functionCall) {
        toolCalls.push({
          id: `gemini-call-${randomUUID().slice(0, 8)}`,
          name: part.functionCall.name,
          args: part.functionCall.args ?? {},
          ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
        });
      }
    }

    return {
      text: textChunks.join('').trim(),
      toolCalls,
      inputTokens: parsed.data.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: parsed.data.usageMetadata?.candidatesTokenCount ?? 0,
      finishReason: candidate?.finishReason ?? 'STOP',
    };
  }

  /**
   * Low-latency SSE token streaming via Gemini `:streamGenerateContent?alt=sse`.
   * Yields text deltas the instant Google sends them so Murf TTS can start speaking
   * the first clause in <1s while the rest of the reply is still generating.
   */
  public async *generateStream(
    request: LlmGenerateRequest,
  ): AsyncGenerator<LlmStreamChunk, LlmGenerateResult, void> {
    if (!this.apiKey) {
      throw new IntegrationError({
        code: 'AUTH_INVALID_CREDENTIALS',
        message: 'GEMINI_API_KEY is not configured for the Google Gemini LLM provider',
        retryable: false,
      });
    }

    const primaryModel = request.model.replace(/^models\//, '');
    const candidateModels = [
      primaryModel,
      ...this.fallbackModels.filter((m) => m !== primaryModel),
    ];
    const geminiTools = buildGeminiTools(request.tools);

    const baseBody = {
      systemInstruction: {
        parts: [{ text: request.systemPrompt }],
      },
      contents: buildGeminiContents(request.messages),
      ...(geminiTools.length > 0
        ? {
            tools: geminiTools,
            toolConfig: {
              functionCallingConfig: { mode: 'AUTO' },
            },
          }
        : {}),
      generationConfig: {
        temperature: Math.min(Math.max(0, request.temperature), 0.5),
        maxOutputTokens: 384,
      },
    };

    const perAttemptTimeoutMs = Math.min(request.timeoutMs ?? 10_000, 15_000);
    let res: Response | null = null;
    let lastNetworkError: unknown = null;

    for (let idx = 0; idx < candidateModels.length; idx += 1) {
      const model = candidateModels[idx]!;
      const url = `${this.baseUrl}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
      const isLastCandidate = idx === candidateModels.length - 1;
      const modelBody = model.startsWith('gemini-3')
        ? {
            ...baseBody,
            generationConfig: {
              ...baseBody.generationConfig,
              thinkingConfig: { thinkingLevel: 'minimal' },
            },
          }
        : baseBody;

      try {
        res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey,
            'X-Correlation-Id': request.correlationId,
          },
          body: JSON.stringify(modelBody),
          signal: AbortSignal.timeout(perAttemptTimeoutMs),
        });
      } catch (err) {
        lastNetworkError = err;
        if (!isLastCandidate) {
          this.logger.warn(
            `Gemini stream "${model}" failed/timed out — failing over to "${candidateModels[idx + 1]}"`,
          );
          continue;
        }
        const isTimeout =
          err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        throw new IntegrationError({
          code: isTimeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE',
          message: isTimeout
            ? `Google Gemini stream timed out after ${perAttemptTimeoutMs}ms`
            : 'Unable to reach Google Gemini API',
          retryable: true,
          cause: err,
        });
      }

      if ((res.status === 503 || res.status === 429 || res.status === 404) && !isLastCandidate) {
        this.logger.warn(
          `Gemini stream "${model}" returned HTTP ${res.status} — failing over to "${candidateModels[idx + 1]}"`,
        );
        continue;
      }
      break;
    }

    if (!res || !res.ok || !res.body) {
      if (res && !res.ok) {
        const status = res.status;
        if (status === 401 || status === 403) {
          throw new IntegrationError({
            code: 'AUTH_INVALID_CREDENTIALS',
            message: 'Google Gemini rejected API key or model access',
            retryable: false,
            upstreamStatus: status,
          });
        }
        if (status === 429) {
          throw new IntegrationError({
            code: 'RATE_LIMITED',
            message: 'Google Gemini rate limit exceeded',
            retryable: true,
            upstreamStatus: status,
            retryAfterSeconds: 2,
          });
        }
        throw new IntegrationError({
          code: 'UPSTREAM_UNAVAILABLE',
          message: `Google Gemini stream returned HTTP ${status}`,
          retryable: status >= 500,
          upstreamStatus: status,
        });
      }
      throw new IntegrationError({
        code: 'UPSTREAM_UNAVAILABLE',
        message: 'Unable to reach Google Gemini API stream',
        retryable: true,
        cause: lastNetworkError,
      });
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = '';
    const textChunks: string[] = [];
    const toolCalls: LlmToolCall[] = [];
    let inputTokens = 0;
    let outputTokens = 0;
    let finishReason = 'STOP';

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        sseBuffer += decoder.decode(value, { stream: true });

        let newlineIdx = sseBuffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const rawLine = sseBuffer.slice(0, newlineIdx).trim();
          sseBuffer = sseBuffer.slice(newlineIdx + 1);
          newlineIdx = sseBuffer.indexOf('\n');

          if (!rawLine.startsWith('data:')) {
            continue;
          }
          const payloadStr = rawLine.slice(5).trim();
          if (!payloadStr || payloadStr === '[DONE]') {
            continue;
          }

          let rawJson: unknown;
          try {
            rawJson = JSON.parse(payloadStr);
          } catch {
            continue;
          }

          const parsed = geminiResponseSchema.safeParse(rawJson);
          if (!parsed.success) {
            continue;
          }

          if (parsed.data.usageMetadata?.promptTokenCount) {
            inputTokens = parsed.data.usageMetadata.promptTokenCount;
          }
          if (parsed.data.usageMetadata?.candidatesTokenCount) {
            outputTokens = parsed.data.usageMetadata.candidatesTokenCount;
          }

          const candidate = parsed.data.candidates[0];
          if (candidate?.finishReason) {
            finishReason = candidate.finishReason;
          }

          for (const part of candidate?.content?.parts ?? []) {
            if (part.text) {
              textChunks.push(part.text);
              yield { type: 'text', text: part.text };
            }
            if (part.functionCall) {
              toolCalls.push({
                id: `gemini-call-${randomUUID().slice(0, 8)}`,
                name: part.functionCall.name,
                args: part.functionCall.args ?? {},
                ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
              });
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    return {
      text: textChunks.join('').trim(),
      toolCalls,
      inputTokens,
      outputTokens,
      finishReason,
    };
  }
}
