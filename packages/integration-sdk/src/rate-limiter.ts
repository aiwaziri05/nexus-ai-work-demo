import { IntegrationError } from '@nexus/contracts';
import type { Redis } from 'ioredis';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult>;
}

export class InMemorySlidingWindowRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  public async consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const current = this.now();
    const cutoff = current - windowMs;
    const timestamps = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);

    if (timestamps.length >= limit) {
      const oldest = timestamps[0] ?? current;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - current) / 1000));
      this.buckets.set(key, timestamps);
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }

    timestamps.push(current);
    this.buckets.set(key, timestamps);
    return {
      allowed: true,
      remaining: Math.max(0, limit - timestamps.length),
      retryAfterSeconds: 0,
    };
  }
}

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestScore = tonumber(oldest[2]) or now
  local retryMs = math.max(1000, (oldestScore + window) - now)
  return {0, 0, math.ceil(retryMs / 1000)}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, limit - count - 1, 0}
`;

export class RedisSlidingWindowRateLimiter implements RateLimiter {
  constructor(private readonly redis: Redis) {}

  public async consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const now = Date.now();
    const member = `${now}-${Math.random().toString(36).slice(2, 10)}`;
    const raw = (await this.redis.eval(
      SLIDING_WINDOW_LUA,
      1,
      `rl:${key}`,
      String(now),
      String(windowMs),
      String(limit),
      member,
    )) as [number, number, number];

    return {
      allowed: raw[0] === 1,
      remaining: raw[1],
      retryAfterSeconds: raw[2],
    };
  }
}

export async function assertRateLimit(
  limiter: RateLimiter,
  key: string,
  limit: number,
  windowMs: number,
): Promise<void> {
  const result = await limiter.consume(key, limit, windowMs);
  if (!result.allowed) {
    throw new IntegrationError({
      code: 'RATE_LIMITED',
      message: 'Outbound vendor rate limit exceeded',
      retryable: true,
      retryAfterSeconds: result.retryAfterSeconds,
    });
  }
}
