import { createHash, createHmac } from 'node:crypto';
import { HOTEL_OPERATIONS, type PendingConfirmationIntent } from '@nexus/contracts';

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableJson(v)).join(',')}]`;
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`)
    .join(',')}}`;
}

export function hashToolArgs(args: Record<string, unknown>): string {
  return createHash('sha256').update(stableJson(args), 'utf8').digest('hex');
}

export function summarizeWriteIntent(operation: string, args: Record<string, unknown>): string {
  if (operation === HOTEL_OPERATIONS.CREATE_RESERVATION) {
    const guest = (args.guest as Record<string, unknown> | undefined) ?? {};
    const guestName = [guest.firstName, guest.lastName].filter(Boolean).join(' ') || 'Guest';
    return `Book room "${String(args.roomTypeId)}" from ${String(args.checkInDate)} to ${String(args.checkOutDate)} for ${String(args.adults)} adult(s) under ${guestName} (${String(guest.email ?? 'no email')})`;
  }
  if (operation === HOTEL_OPERATIONS.CANCEL_RESERVATION) {
    return `Cancel reservation "${String(args.reservationId)}" (reason: ${String(args.reason ?? 'guest request')})`;
  }
  return `Execute ${operation}`;
}

export function createConfirmationIntent(params: {
  sessionId: string;
  turnNumber: number;
  toolName: string;
  operation: string;
  args: Record<string, unknown>;
  signingSecret: string;
}): PendingConfirmationIntent {
  const argsHash = hashToolArgs(params.args);
  const now = Date.now();
  const expiresAt = new Date(now + 5 * 60 * 1000).toISOString();

  const token = createHmac('sha256', params.signingSecret)
    .update(`${params.sessionId}:${params.turnNumber}:${params.operation}:${argsHash}`)
    .digest('hex')
    .slice(0, 32);

  // Deterministic idempotency key bound to this exact confirmation intent so replaying
  // confirmation twice always produces the exact same key and prevents duplicate bookings.
  const idempotencyKey = `orch-${createHash('sha256')
    .update(`${params.sessionId}:${params.operation}:${argsHash}:${token}`)
    .digest('hex')
    .slice(0, 24)}`;

  return {
    token,
    toolName: params.toolName,
    operation: params.operation,
    args: params.args,
    argsHash,
    idempotencyKey,
    summary: summarizeWriteIntent(params.operation, params.args),
    createdAt: new Date(now).toISOString(),
    expiresAt,
  };
}

const AFFIRMATIVE_PATTERN =
  /^\s*(?:(?:yes|yeah|yep|yup|ok|okay|sure|correct)[,\s]+)?(?:yes|yeah|yep|yup|confirm|confirmed|please confirm|go ahead|proceed|please proceed|book it|do it|sounds good|correct|that is correct)[\s.,!]*$/i;

const NEGATIVE_PATTERN =
  /^\s*(?:(?:no|nope|nah)[,\s]+)?(?:no|nope|nah|cancel|cancel that|stop|don't|do not|never mind|nevermind|abort|no thanks|don't book)[\s.,!]*$/i;

export function isAffirmativeConfirmationText(message: string): boolean {
  return AFFIRMATIVE_PATTERN.test(message.trim());
}

export function isNegativeConfirmationText(message: string): boolean {
  return NEGATIVE_PATTERN.test(message.trim());
}
