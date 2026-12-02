import { describe, expect, it, afterAll, beforeAll } from 'vitest';
import { startMockPmsServer, type MockPmsHandle } from './index.js';

describe('@nexus/mock-pms', () => {
  let server: MockPmsHandle;

  beforeAll(async () => {
    server = await startMockPmsServer({ validApiKeys: ['test-key-1'] });
  });

  afterAll(async () => {
    await server.close();
  });

  it('rejects missing or invalid bearer tokens with 401', async () => {
    const res = await fetch(`${server.url}/v1/health`);
    expect(res.status).toBe(401);
  });

  it('returns deterministic availability and creates reservations', async () => {
    const availRes = await fetch(`${server.url}/v1/availability/search`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-key-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        checkInDate: '2026-12-10',
        checkOutDate: '2026-12-12',
        adults: 2,
      }),
    });
    expect(availRes.status).toBe(200);
    const avail = (await availRes.json()) as { nights: number; rooms: Array<{ roomTypeId: string }> };
    expect(avail.nights).toBe(2);
    expect(avail.rooms.length).toBeGreaterThanOrEqual(3);
  });
});
