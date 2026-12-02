import {
  computeUsageCostUsdMicros,
  e164PhoneSchema,
  isValidCallTransition,
  maskPhoneNumber,
} from '@nexus/contracts';
import { describe, expect, it } from 'vitest';

describe('Phase 5 Telephony Contracts — State Machine, Phone Masking & Usage Cost Math', () => {
  it('enforces valid call lifecycle transitions and blocks terminal regressions', () => {
    expect(isValidCallTransition('RINGING', 'ACTIVE')).toBe(true);
    expect(isValidCallTransition('RINGING', 'ABANDONED')).toBe(true);
    expect(isValidCallTransition('ACTIVE', 'TRANSFERRING')).toBe(true);
    expect(isValidCallTransition('ACTIVE', 'COMPLETED')).toBe(true);
    expect(isValidCallTransition('TRANSFERRING', 'COMPLETED')).toBe(true);
    expect(isValidCallTransition('TRANSFERRING', 'ACTIVE')).toBe(true);

    // Invalid / terminal transitions
    expect(isValidCallTransition('RINGING', 'TRANSFERRING')).toBe(false);
    expect(isValidCallTransition('RINGING', 'COMPLETED')).toBe(false);
    expect(isValidCallTransition('COMPLETED', 'ACTIVE')).toBe(false);
    expect(isValidCallTransition('ABANDONED', 'COMPLETED')).toBe(false);
    expect(isValidCallTransition('FAILED', 'ACTIVE')).toBe(false);
  });

  it('validates E.164 numbers and masks caller PII cleanly', () => {
    expect(e164PhoneSchema.safeParse('+2348012345678').success).toBe(true);
    expect(e164PhoneSchema.safeParse('+442071234567').success).toBe(true);
    expect(e164PhoneSchema.safeParse('08012345678').success).toBe(false);

    expect(maskPhoneNumber('+2348012345678')).toBe('+23480****5678');
    expect(maskPhoneNumber(undefined)).toBe('anonymous');
    expect(maskPhoneNumber('1234')).toBe('***');
  });

  it('computes exact integer USD-micros usage costs across all 6 billing metrics', () => {
    // 120s telephony @ 250 micros/sec = 30,000 micros ($0.03)
    expect(computeUsageCostUsdMicros('TELEPHONY_SECONDS', 120).totalCostUsdMicros).toBe(30_000);
    // 60s Murf STT @ 150 micros/sec = 9,000 micros ($0.009)
    expect(computeUsageCostUsdMicros('MURF_STT_SECONDS', 60).totalCostUsdMicros).toBe(9_000);
    // 500 chars Murf Falcon TTS @ 30 micros/char = 15,000 micros ($0.015)
    expect(computeUsageCostUsdMicros('MURF_TTS_CHARS', 500).totalCostUsdMicros).toBe(15_000);
    // 2,000 LLM input tokens @ 300 micros/1k = 600 micros
    expect(computeUsageCostUsdMicros('LLM_INPUT_TOKENS', 2_000).totalCostUsdMicros).toBe(600);
    // 400 LLM output tokens @ 2,500 micros/1k = 1,000 micros
    expect(computeUsageCostUsdMicros('LLM_OUTPUT_TOKENS', 400).totalCostUsdMicros).toBe(1_000);
    // 3 PMS API calls @ 100 micros/call = 300 micros
    expect(computeUsageCostUsdMicros('PMS_API_CALLS', 3).totalCostUsdMicros).toBe(300);
    // Negative / NaN safely clamp to 0
    expect(computeUsageCostUsdMicros('TELEPHONY_SECONDS', -10).totalCostUsdMicros).toBe(0);
  });
});
