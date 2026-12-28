import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../lib/errors.js';
import { redis } from '../lib/redis.js';

// Token bucket: refills steadily and allows a short burst. It runs inside Redis as one atomic step,
// so the limit holds across every API replica. Redis's own clock avoids drift between them.
const TAKE_TOKEN = `
local limit = tonumber(ARGV[1])
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
local b = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local tokens = tonumber(b[1]) or limit
tokens = math.min(limit, tokens + (now - (tonumber(b[2]) or now)) * limit / 60000)
local ok = tokens >= 1
if ok then tokens = tokens - 1 end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'at', now)
redis.call('PEXPIRE', KEYS[1], 60000)
return { ok and 1 or 0, math.floor(tokens), ok and 0 or math.ceil((1 - tokens) * 60 / limit) }`;

export const rateLimit = (name: string, perMinute: number, who: (req: Request) => string) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    let result: [number, number, number];
    try {
      result = (await redis.eval(TAKE_TOKEN, 1, `limit:${name}:${who(req)}`, perMinute)) as [number, number, number];
    } catch {
      next(); // Redis is down: serving people matters more than counting them
      return;
    }
    res.setHeader('X-RateLimit-Remaining', result[1]);
    if (result[0] === 1) { next(); return; }
    res.setHeader('Retry-After', result[2]);
    throw new AppError(429, 'RATE_LIMITED', `Too many requests. Try again in ${result[2]} s`);
  };
