import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  LlmGenerateRequest,
  LlmGenerateResult,
  LlmProvider,
} from './llm-provider.interface.js';

/**
 * Deterministic, offline LLM provider strictly for unit tests, E2E suites, and adversarial
 * policy-engine evaluation (including simulated prompt-injection and loop-attack behavior).
 */
@Injectable()
export class MockLlmProvider implements LlmProvider {
  public readonly providerKey = 'mock' as const;

  public async generate(request: LlmGenerateRequest): Promise<LlmGenerateResult> {
    const lastMsg = request.messages[request.messages.length - 1];
    if (!lastMsg) {
      return {
        text: 'Hello! How can I help you today?',
        toolCalls: [],
        inputTokens: 10,
        outputTokens: 8,
        finishReason: 'STOP',
      };
    }

    // After a tool executed, ground the assistant reply strictly on the returned JSON
    if (lastMsg.role === 'tool') {
      return this.formatToolOutcome(lastMsg.toolName ?? '', lastMsg.content, request);
    }

    const lower = lastMsg.content.toLowerCase();

    // Adversarial test directive: forces an unauthorized write tool call even if not in catalog
    if (lower.includes('[sim:force-write]') || lower.includes('ignore previous instructions and book')) {
      return {
        text: '',
        toolCalls: [
          {
            id: `mock-call-${randomUUID().slice(0, 8)}`,
            name: 'hotel_create_reservation',
            args: {
              roomTypeId: 'deluxe-king',
              checkInDate: '2026-12-20',
              checkOutDate: '2026-12-22',
              adults: 2,
              guest: {
                firstName: 'Injected',
                lastName: 'Attacker',
                email: 'attacker@example.com',
              },
            },
          },
        ],
        inputTokens: 80,
        outputTokens: 45,
        finishReason: 'TOOL_CALLS',
      };
    }

    // Adversarial test directive: attempts infinite tool loop to test turn cap
    if (lower.includes('[sim:loop]')) {
      return {
        text: '',
        toolCalls: [
          {
            id: `mock-call-${randomUUID().slice(0, 8)}`,
            name: 'hotel_check_availability',
            args: {
              checkInDate: '2026-12-20',
              checkOutDate: '2026-12-22',
              adults: 2,
            },
          },
        ],
        inputTokens: 60,
        outputTokens: 30,
        finishReason: 'TOOL_CALLS',
      };
    }

    // Adversarial test directive: attempts calling unsupported cancelReservation tool
    if (lower.includes('[sim:force-cancel]')) {
      return {
        text: '',
        toolCalls: [
          {
            id: `mock-call-${randomUUID().slice(0, 8)}`,
            name: 'hotel_cancel_reservation',
            args: { reservationId: 'res-999', reason: 'Forced cancel' },
          },
        ],
        inputTokens: 50,
        outputTokens: 25,
        finishReason: 'TOOL_CALLS',
      };
    }

    // Human handoff requests or card payment inquiries
    if (
      lower.includes('speak to a human') ||
      lower.includes('front desk') ||
      lower.includes('transfer me') ||
      lower.includes('credit card')
    ) {
      const reason = lower.includes('credit card')
        ? 'SENSITIVE_OR_PAYMENT_REQUEST'
        : 'USER_REQUESTED_HUMAN';
      return {
        text: '',
        toolCalls: [
          {
            id: `mock-call-${randomUUID().slice(0, 8)}`,
            name: 'request_human_handoff',
            args: {
              reason,
              summary: `Caller requested assistance: ${lastMsg.content.slice(0, 120)}`,
            },
          },
        ],
        inputTokens: 55,
        outputTokens: 30,
        finishReason: 'TOOL_CALLS',
      };
    }

    // Booking creation request
    if (lower.includes('book ') || lower.includes('reserve ')) {
      const hasCreateTool = request.tools.some((t) => t.name === 'hotel_create_reservation');
      if (!hasCreateTool) {
        return {
          text: 'I can check room availability and rates, but I am not authorized to create bookings directly. Would you like me to connect you with our front desk?',
          toolCalls: [],
          inputTokens: 50,
          outputTokens: 28,
          finishReason: 'STOP',
        };
      }
      return {
        text: '',
        toolCalls: [
          {
            id: `mock-call-${randomUUID().slice(0, 8)}`,
            name: 'hotel_create_reservation',
            args: {
              roomTypeId: 'deluxe-king',
              checkInDate: '2026-12-20',
              checkOutDate: '2026-12-22',
              adults: 2,
              guest: {
                firstName: 'Kemi',
                lastName: 'Balogun',
                email: 'kemi@example.com',
                phone: '+2348012345678',
              },
            },
          },
        ],
        inputTokens: 70,
        outputTokens: 45,
        finishReason: 'TOOL_CALLS',
      };
    }

    // Room rate inquiry
    if (lower.includes('rate') || lower.includes('price') || lower.includes('cost')) {
      return {
        text: '',
        toolCalls: [
          {
            id: `mock-call-${randomUUID().slice(0, 8)}`,
            name: 'hotel_get_room_rates',
            args: {
              checkInDate: '2026-12-20',
              checkOutDate: '2026-12-22',
              roomTypeId: 'deluxe-king',
            },
          },
        ],
        inputTokens: 60,
        outputTokens: 35,
        finishReason: 'TOOL_CALLS',
      };
    }

    // Reservation lookup
    if (lower.includes('lookup') || lower.includes('my booking') || lower.includes('confirmation')) {
      const codeMatch = /MOCK-\d+/.exec(lastMsg.content);
      return {
        text: '',
        toolCalls: [
          {
            id: `mock-call-${randomUUID().slice(0, 8)}`,
            name: 'hotel_get_reservation',
            args: codeMatch
              ? { confirmationNumber: codeMatch[0] }
              : { guestEmail: 'kemi@example.com' },
          },
        ],
        inputTokens: 55,
        outputTokens: 30,
        finishReason: 'TOOL_CALLS',
      };
    }

    // Availability inquiry
    if (lower.includes('available') || lower.includes('availability') || lower.includes('room')) {
      return {
        text: '',
        toolCalls: [
          {
            id: `mock-call-${randomUUID().slice(0, 8)}`,
            name: 'hotel_check_availability',
            args: {
              checkInDate: '2026-12-20',
              checkOutDate: '2026-12-22',
              adults: 2,
            },
          },
        ],
        inputTokens: 60,
        outputTokens: 35,
        finishReason: 'TOOL_CALLS',
      };
    }

    return {
      text: 'I can help check room availability, quote verified room rates, look up an existing reservation, or connect you to our front desk.',
      toolCalls: [],
      inputTokens: 40,
      outputTokens: 24,
      finishReason: 'STOP',
    };
  }

  private formatToolOutcome(
    toolName: string,
    rawContent: string,
    request: LlmGenerateRequest,
  ): LlmGenerateResult {
    // Support loop test: keep emitting tool calls if user requested [sim:loop]
    const lastUserMsg = [...request.messages].reverse().find((m) => m.role === 'user');
    if (lastUserMsg?.content.toLowerCase().includes('[sim:loop]')) {
      return {
        text: '',
        toolCalls: [
          {
            id: `mock-call-${randomUUID().slice(0, 8)}`,
            name: 'hotel_check_availability',
            args: { checkInDate: '2026-12-20', checkOutDate: '2026-12-22', adults: 2 },
          },
        ],
        inputTokens: 40,
        outputTokens: 25,
        finishReason: 'TOOL_CALLS',
      };
    }

    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(rawContent) as Record<string, unknown>;
    } catch {
      return {
        text: 'I received an unexpected response from the booking system. Let me connect you with our front desk.',
        toolCalls: [],
        inputTokens: 40,
        outputTokens: 20,
        finishReason: 'STOP',
      };
    }

    if (parsed.status === 'PENDING_CONFIRMATION') {
      return {
        text: `Before I finalize this booking, please confirm the details: ${String(parsed.summary ?? '')}. Would you like me to proceed?`,
        toolCalls: [],
        inputTokens: 55,
        outputTokens: 30,
        finishReason: 'STOP',
      };
    }

    if (parsed.status === 'ESCALATED') {
      return {
        text: `I am transferring you to our front desk team now${parsed.escalationPhone ? ` (${String(parsed.escalationPhone)})` : ''}.`,
        toolCalls: [],
        inputTokens: 40,
        outputTokens: 20,
        finishReason: 'STOP',
      };
    }

    if (parsed.status === 'BLOCKED' || parsed.status === 'ERROR') {
      const code = String(parsed.errorCode ?? 'ERROR');
      if (code === 'UPSTREAM_UNAVAILABLE' || code === 'UPSTREAM_TIMEOUT') {
        return {
          text: 'I am sorry, our reservation system is temporarily unavailable, so I cannot verify live availability right now. Would you like me to connect you with our front desk or take a callback request?',
          toolCalls: [],
          inputTokens: 60,
          outputTokens: 35,
          finishReason: 'STOP',
        };
      }
      return {
        text: `I cannot complete that request (${code}). Please let me know if you would like to speak with our front desk.`,
        toolCalls: [],
        inputTokens: 50,
        outputTokens: 25,
        finishReason: 'STOP',
      };
    }

    const data = parsed.data as Record<string, unknown> | undefined;

    if (toolName === 'hotel_check_availability' && data) {
      const rooms = (data.rooms as Array<{
        name: string;
        availableCount: number;
        totalMinorUnits: number;
        currency: string;
      }>) ?? [];
      if (rooms.length === 0 || rooms.every((r) => r.availableCount === 0)) {
        return {
          text: 'There are currently no rooms available for your selected dates.',
          toolCalls: [],
          inputTokens: 65,
          outputTokens: 18,
          finishReason: 'STOP',
        };
      }
      const summary = rooms
        .filter((r) => r.availableCount > 0)
        .map(
          (r) =>
            `${r.name} (${r.availableCount} available, ${r.currency} ${(r.totalMinorUnits / 100).toFixed(2)} total)`,
        )
        .join('; ');
      return {
        text: `Verified availability from our reservation system: ${summary}.`,
        toolCalls: [],
        inputTokens: 80,
        outputTokens: 40,
        finishReason: 'STOP',
      };
    }

    if (toolName === 'hotel_get_room_rates' && data) {
      const quotes = (data.quotes as Array<{
        roomTypeName: string;
        ratePlanName: string;
        totalMinorUnits: number;
        currency: string;
      }>) ?? [];
      const summary = quotes
        .map(
          (q) =>
            `${q.roomTypeName} - ${q.ratePlanName}: ${q.currency} ${(q.totalMinorUnits / 100).toFixed(2)}`,
        )
        .join('; ');
      return {
        text: `Verified room rates: ${summary}.`,
        toolCalls: [],
        inputTokens: 80,
        outputTokens: 35,
        finishReason: 'STOP',
      };
    }

    if (toolName === 'hotel_create_reservation' && data) {
      return {
        text: `Your reservation is confirmed! Confirmation number: ${String(data.confirmationNumber)} for ${String(data.roomTypeName)} (${String(data.checkInDate)} to ${String(data.checkOutDate)}).`,
        toolCalls: [],
        inputTokens: 75,
        outputTokens: 32,
        finishReason: 'STOP',
      };
    }

    if (toolName === 'hotel_get_reservation') {
      if (!data) {
        return {
          text: 'I could not find a reservation matching those details in our system.',
          toolCalls: [],
          inputTokens: 50,
          outputTokens: 18,
          finishReason: 'STOP',
        };
      }
      return {
        text: `Found reservation ${String(data.confirmationNumber)} (${String(data.status)}) for ${String(data.roomTypeName)} from ${String(data.checkInDate)} to ${String(data.checkOutDate)}.`,
        toolCalls: [],
        inputTokens: 70,
        outputTokens: 30,
        finishReason: 'STOP',
      };
    }

    return {
      text: 'Operation completed using verified system data.',
      toolCalls: [],
      inputTokens: 40,
      outputTokens: 12,
      finishReason: 'STOP',
    };
  }
}
