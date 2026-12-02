import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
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
  private readonly apiKey: string;
  private readonly baseUrl: string;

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

    const model = request.model.replace(/^models\//, '');
    const url = `${this.baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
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
        maxOutputTokens: 1024,
      },
    };

    const timeoutMs = request.timeoutMs ?? 20_000;
    let res: Response | null = null;
    for (let attempt = 0; attempt <= 1; attempt += 1) {
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey,
            'X-Correlation-Id': request.correlationId,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const isTimeout =
          err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        throw new IntegrationError({
          code: isTimeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE',
          message: isTimeout
            ? `Google Gemini request timed out after ${timeoutMs}ms`
            : 'Unable to reach Google Gemini API',
          retryable: true,
          cause: err,
        });
      }

      if ((res.status === 503 || res.status === 429) && attempt === 0) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      break;
    }

    if (!res) {
      throw new IntegrationError({
        code: 'UPSTREAM_UNAVAILABLE',
        message: 'Unable to reach Google Gemini API',
        retryable: true,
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
}
