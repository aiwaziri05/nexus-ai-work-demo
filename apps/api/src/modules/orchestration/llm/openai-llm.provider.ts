import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IntegrationError } from '@nexus/contracts';
import { z } from 'zod';
import type {
  LlmGenerateRequest,
  LlmGenerateResult,
  LlmProvider,
  LlmToolCall,
} from './llm-provider.interface.js';

const openAiResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable().optional(),
          tool_calls: z
            .array(
              z.object({
                id: z.string().min(1),
                function: z.object({
                  name: z.string().min(1),
                  arguments: z.string(),
                }),
              }),
            )
            .optional(),
        }),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .default([]),
  usage: z
    .object({
      prompt_tokens: z.number().int().optional(),
      completion_tokens: z.number().int().optional(),
    })
    .optional(),
});

/**
 * Secondary OpenAI-compatible provider adapter demonstrating true LLM provider abstraction.
 */
@Injectable()
export class OpenAiLlmProvider implements LlmProvider {
  public readonly providerKey = 'openai' as const;
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(config: ConfigService) {
    this.apiKey = config.get<string>('OPENAI_API_KEY') ?? '';
    this.baseUrl = (
      config.get<string>('OPENAI_API_BASE_URL') ?? 'https://api.openai.com/v1'
    ).replace(/\/+$/, '');
  }

  public async generate(request: LlmGenerateRequest): Promise<LlmGenerateResult> {
    if (!this.apiKey) {
      throw new IntegrationError({
        code: 'AUTH_INVALID_CREDENTIALS',
        message: 'OPENAI_API_KEY is not configured for the OpenAI LLM provider',
        retryable: false,
      });
    }

    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: request.systemPrompt },
      ...request.messages.map((m) => {
        if (m.role === 'tool') {
          return {
            role: 'tool',
            tool_call_id: m.toolCallId ?? 'unknown',
            content: m.content,
          };
        }
        if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
          return {
            role: 'assistant',
            content: m.content || null,
            tool_calls: m.toolCalls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: JSON.stringify(tc.args) },
            })),
          };
        }
        return { role: m.role, content: m.content };
      }),
    ];

    const body = {
      model: request.model,
      temperature: Math.min(Math.max(0, request.temperature), 0.5),
      messages,
      ...(request.tools.length > 0
        ? {
            tools: request.tools.map((t) => ({
              type: 'function',
              function: {
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              },
            })),
            tool_choice: 'auto',
          }
        : {}),
    };

    const timeoutMs = request.timeoutMs ?? 20_000;
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
          'X-Correlation-Id': request.correlationId,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new IntegrationError({
        code: 'UPSTREAM_UNAVAILABLE',
        message: 'Unable to reach OpenAI API',
        retryable: true,
        cause: err,
      });
    }

    if (!res.ok) {
      throw new IntegrationError({
        code: res.status === 401 ? 'AUTH_INVALID_CREDENTIALS' : 'UPSTREAM_UNAVAILABLE',
        message: `OpenAI API returned HTTP ${res.status}`,
        retryable: res.status >= 500 || res.status === 429,
        upstreamStatus: res.status,
      });
    }

    const parsed = openAiResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      throw new IntegrationError({
        code: 'SCHEMA_DRIFT_ERROR',
        message: 'OpenAI response failed schema validation',
        retryable: false,
      });
    }

    const choice = parsed.data.choices[0];
    const toolCalls: LlmToolCall[] = (choice?.message.tool_calls ?? []).map((tc) => ({
      id: tc.id,
      name: tc.function.name,
      args: JSON.parse(tc.function.arguments) as Record<string, unknown>,
    }));

    return {
      text: choice?.message.content?.trim() ?? '',
      toolCalls,
      inputTokens: parsed.data.usage?.prompt_tokens ?? 0,
      outputTokens: parsed.data.usage?.completion_tokens ?? 0,
      finishReason: choice?.finish_reason ?? 'stop',
    };
  }
}
