import { createHmac, randomUUID } from "node:crypto";

const limit = 5;
const windowMs = 24 * 60 * 60 * 1000;
const globalDailyLimit = 25;

// Pruning, checking, and recording a question run together on Redis.
export const quotaScript = `
local userKey = KEYS[1]
local ipKey = KEYS[2]
local globalKey = KEYS[3]
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local member = ARGV[3]
local globalLimit = tonumber(ARGV[4])
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local day = math.floor(now / 86400000)

redis.call('ZREMRANGEBYSCORE', userKey, '-inf', now - window)
local userCount = redis.call('ZCARD', userKey)
local accepted = 0
local reset = 0

if member ~= '' and ipKey then
  redis.call('ZREMRANGEBYSCORE', ipKey, '-inf', now - window)
  local ipCount = redis.call('ZCARD', ipKey)
  local globalCount = tonumber(redis.call('GET', globalKey) or '0')
  local globalReset = (day + 1) * 86400000

  if userCount >= limit then
    local oldest = redis.call('ZRANGE', userKey, 0, 0, 'WITHSCORES')
    reset = tonumber(oldest[2]) + window
  end
  if ipCount >= limit then
    local oldest = redis.call('ZRANGE', ipKey, 0, 0, 'WITHSCORES')
    reset = math.max(reset, tonumber(oldest[2]) + window)
  end
  if globalCount >= globalLimit then reset = math.max(reset, globalReset) end

  if reset == 0 then
    redis.call('ZADD', ipKey, now, member)
    redis.call('PEXPIRE', ipKey, window)
    redis.call('INCR', globalKey)
    redis.call('PEXPIREAT', globalKey, globalReset)
  end
end

if member ~= '' and userCount < limit and reset == 0 then
  redis.call('ZADD', userKey, now, member)
  redis.call('PEXPIRE', userKey, window)
  userCount = userCount + 1
  accepted = 1
end

if reset == 0 then
  local oldest = redis.call('ZRANGE', userKey, 0, 0, 'WITHSCORES')
  if oldest[2] then reset = tonumber(oldest[2]) + window end
end
return {accepted, limit - userCount, reset}
`;

export async function tutorQuota(userId: string, consume = false, clientIp?: string) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  const hashSecret = process.env.TUTOR_QUOTA_HASH_SECRET;
  if (!url || !token) throw new Error("Tutor quota is not configured");

  const production = process.env.VERCEL_ENV === "production";
  const prefix = "scribbler:{tutor-production}:v1";
  const keys = [production ? `${prefix}:user:${userId}` : `scribbler:tutor:v1:${userId}`];
  if (production && consume) {
    if (!hashSecret || !clientIp) throw new Error("Production tutor quota is not configured");
    const ipDigest = createHmac("sha256", hashSecret).update(clientIp).digest("hex");
    keys.push(`${prefix}:ip:${ipDigest}`, `${prefix}:daily`);
  }

  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(["EVAL", quotaScript, keys.length, ...keys, limit, windowMs, consume ? randomUUID() : "", globalDailyLimit]),
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("Tutor Redis request failed");
  const { result } = await response.json();
  if (!Array.isArray(result) || result.length !== 3 || !result.every(Number.isSafeInteger)) {
    throw new Error("Tutor Redis returned an invalid result");
  }
  const [accepted, remaining, reset] = result;
  return { accepted: accepted === 1, usage: { limit, remaining, nextAvailableAt: reset || null } };
}
