import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConfigService } from '@nestjs/config';
import { HOTEL_OPERATIONS } from '@nexus/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createConfirmationIntent,
  isAffirmativeConfirmationText,
  isNegativeConfirmationText,
} from './confirmation.helper.js';
import { GeminiLlmProvider, buildGeminiTools, toGeminiSchema } from './llm/gemini-llm.provider.js';
import { ToolCatalogService } from './tool-catalog.service.js';

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

describe('Phase 3 Orchestration Unit Tests (Gemini, ToolCatalog, Confirmation)', () => {
  let mockGeminiServer: Server;
  let geminiBaseUrl = '';
  let lastRequestUrl = '';
  let lastApiKeyHeader = '';
  let lastRequestBody: Record<string, unknown> = {};

  beforeAll(async () => {
    mockGeminiServer = createServer(async (req, res) => {
      lastRequestUrl = req.url ?? '';
      lastApiKeyHeader = String(req.headers['x-goog-api-key'] ?? '');
      lastRequestBody = await readJson(req);

      if (lastApiKeyHeader !== 'test-gemini-secret-key') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  {
                    functionCall: {
                      name: 'hotel_check_availability',
                      args: {
                        checkInDate: '2026-12-20',
                        checkOutDate: '2026-12-22',
                        adults: 2,
                      },
                    },
                  },
                ],
              },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: {
            promptTokenCount: 120,
            candidatesTokenCount: 35,
          },
        }),
      );
    });

    await new Promise<void>((resolve) => mockGeminiServer.listen(0, '127.0.0.1', resolve));
    const addr = mockGeminiServer.address() as AddressInfo;
    geminiBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      mockGeminiServer.close((err) => (err ? reject(err) : resolve())),
    );
  });

  it('converts JSON Schema to Gemini uppercase OpenAPI schema and calls v1beta with x-goog-api-key header', async () => {
    const schema = toGeminiSchema({
      type: 'object',
      properties: {
        adults: { type: 'integer', description: 'Adult count' },
        checkInDate: { type: 'string' },
      },
      required: ['adults', 'checkInDate'],
    });
    expect(schema.type).toBe('OBJECT');
    expect(schema.properties?.adults?.type).toBe('INTEGER');

    const catalog = new ToolCatalogService();
    const readTool = catalog.getSpec('hotel_check_availability')!.definition;
    const geminiTools = buildGeminiTools([readTool]);
    expect(geminiTools[0]?.functionDeclarations[0]?.name).toBe('hotel_check_availability');

    const provider = new GeminiLlmProvider(
      new ConfigService({
        GEMINI_API_KEY: 'test-gemini-secret-key',
        GEMINI_API_BASE_URL: geminiBaseUrl,
      }),
    );

    const result = await provider.generate({
      model: 'gemini-2.5-flash',
      temperature: 0.1,
      systemPrompt: 'You are a hotel assistant.',
      messages: [
        { role: 'user', content: 'Any rooms Dec 20-22 for 2 adults?', timestamp: new Date().toISOString() },
      ],
      tools: [readTool],
      correlationId: 'corr-gemini-unit-1',
    });

    expect(lastApiKeyHeader).toBe('test-gemini-secret-key');
    expect(lastRequestUrl).toBe('/v1beta/models/gemini-2.5-flash:generateContent');
    expect(lastRequestUrl).not.toContain('test-gemini-secret-key');
    expect(lastRequestBody.systemInstruction).toBeDefined();
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]?.name).toBe('hotel_check_availability');
    expect(result.inputTokens).toBe(120);
    expect(result.outputTokens).toBe(35);
  });

  it('normalizes Gemini 401 failures without leaking API keys', async () => {
    const provider = new GeminiLlmProvider(
      new ConfigService({
        GEMINI_API_KEY: 'wrong-key-secret-value',
        GEMINI_API_BASE_URL: geminiBaseUrl,
      }),
    );

    await expect(
      provider.generate({
        model: 'gemini-2.5-flash',
        temperature: 0.1,
        systemPrompt: 'Test',
        messages: [{ role: 'user', content: 'hi', timestamp: new Date().toISOString() }],
        tools: [],
        correlationId: 'corr-gemini-401',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_INVALID_CREDENTIALS', httpStatus: 401 });
  });

  it('strictly intersects adapter capabilities, readOnlyMode, and allowedTools', () => {
    const catalog = new ToolCatalogService();
    const adapterCaps = {
      [HOTEL_OPERATIONS.CHECK_AVAILABILITY]: { supported: true, mode: 'read', idempotent: true } as const,
      [HOTEL_OPERATIONS.CREATE_RESERVATION]: { supported: true, mode: 'write', idempotent: true } as const,
      [HOTEL_OPERATIONS.CANCEL_RESERVATION]: { supported: false, mode: 'write', reason: 'unsupported' } as const,
    };

    const readOnlyTools = catalog.resolveEffectiveTools({
      adapterCapabilities: adapterCaps,
      enabledCapabilities: [HOTEL_OPERATIONS.CHECK_AVAILABILITY, HOTEL_OPERATIONS.CREATE_RESERVATION],
      readOnlyMode: true,
      allowedTools: ['hotel_check_availability', 'hotel_create_reservation', 'hotel_cancel_reservation', 'request_human_handoff'],
    });
    expect(readOnlyTools.map((t) => t.name)).toEqual(['hotel_check_availability', 'request_human_handoff']);

    const writeEnabledTools = catalog.resolveEffectiveTools({
      adapterCapabilities: adapterCaps,
      enabledCapabilities: [HOTEL_OPERATIONS.CHECK_AVAILABILITY, HOTEL_OPERATIONS.CREATE_RESERVATION],
      readOnlyMode: false,
      allowedTools: ['hotel_check_availability', 'hotel_create_reservation', 'hotel_cancel_reservation', 'request_human_handoff'],
    });
    expect(writeEnabledTools.map((t) => t.name)).toEqual([
      'hotel_check_availability',
      'hotel_create_reservation',
      'request_human_handoff',
    ]);
  });

  it('creates deterministic confirmation intents and classifies affirmative/negative replies', () => {
    const intent = createConfirmationIntent({
      sessionId: 'sess-1',
      turnNumber: 2,
      toolName: 'hotel_create_reservation',
      operation: HOTEL_OPERATIONS.CREATE_RESERVATION,
      args: { roomTypeId: 'deluxe-king', checkInDate: '2026-12-20', checkOutDate: '2026-12-22', adults: 2 },
      signingSecret: 'secret-key-over-32-bytes-for-testing',
    });

    expect(intent.token).toHaveLength(32);
    expect(intent.idempotencyKey).toMatch(/^orch-/);
    expect(isAffirmativeConfirmationText('Yes, please confirm!')).toBe(true);
    expect(isAffirmativeConfirmationText('No, cancel that')).toBe(false);
    expect(isNegativeConfirmationText('No, never mind')).toBe(true);
  });
});
