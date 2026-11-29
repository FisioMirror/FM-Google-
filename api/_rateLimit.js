import { createClient } from '@supabase/supabase-js';
import { getCleanSupabaseUrl } from './_supabaseConfig.js';

const buckets = new Map();
let lastCleanupAt = Date.now();

const ENDPOINT_LIMITS = {
  'send-password-reset': { limit: 5, windowMs: 60_000 },
  'process-password-reset': { limit: 6, windowMs: 60_000 },
  'send-token-resend': { limit: 6, windowMs: 60_000 },
  'send-patient-invite-smtp': { limit: 8, windowMs: 60_000 },
  'send-security-email': { limit: 8, windowMs: 60_000 },
  'send-verification-email': { limit: 6, windowMs: 60_000 },
  'verify-turnstile': { limit: 15, windowMs: 60_000 },
  'transcribe-audio': { limit: 25, windowMs: 60_000 },
  'synthesize-speech': { limit: 35, windowMs: 60_000 },
  'push-subscribe': { limit: 20, windowMs: 60_000 },
  'push-send': { limit: 30, windowMs: 60_000 },
  'email-diagnostics': { limit: 20, windowMs: 60_000 },
  default: { limit: 30, windowMs: 60_000 },
};

export function getClientIp(req) {
  const xff = req?.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const first = xff.split(',')[0].trim();
    if (first) return first;
  }
  const realIp =
    req?.headers?.['cf-connecting-ip'] ||
    req?.headers?.['x-real-ip'] ||
    req?.socket?.remoteAddress ||
    req?.connection?.remoteAddress;

  return typeof realIp === 'string' && realIp.trim() ? realIp.trim() : 'unknown';
}

function pruneExpired(now) {
  if (now - lastCleanupAt < 60_000 && buckets.size < 2000) return;
  lastCleanupAt = now;
  for (const [key, entry] of buckets.entries()) {
    if (entry.resetAt <= now) {
      buckets.delete(key);
    }
  }
}

async function syncRateLimitToSupabase(ipEndpointKey, count, windowMs) {
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceRoleKey) return null;

  try {
    const supabaseUrl = getCleanSupabaseUrl();
    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const now = new Date();
    const { data, error } = await supabase
      .from('rate_limits')
      .select('count, last_request')
      .eq('ip', ipEndpointKey)
      .maybeSingle();

    if (error) return null;

    if (data) {
      const lastMs = new Date(data.last_request).getTime();
      const inWindow = now.getTime() - lastMs < windowMs;
      const nextCount = inWindow ? data.count + 1 : 1;
      await supabase
        .from('rate_limits')
        .update({ count: nextCount, last_request: now.toISOString() })
        .eq('ip', ipEndpointKey);
      return nextCount;
    }

    await supabase.from('rate_limits').insert({
      ip: ipEndpointKey,
      count: Math.max(1, count),
      last_request: now.toISOString(),
    });
    return count;
  } catch {
    return null;
  }
}

export async function checkIpRateLimit(req, endpointName = 'default') {
  const ip = getClientIp(req);
  const config = ENDPOINT_LIMITS[endpointName] || ENDPOINT_LIMITS.default;
  const now = Date.now();
  pruneExpired(now);

  const key = `${ip}:${endpointName}`;
  let entry = buckets.get(key);

  if (!entry || entry.resetAt <= now) {
    entry = { count: 1, resetAt: now + config.windowMs };
  } else {
    entry.count += 1;
  }
  buckets.set(key, entry);

  // Best-effort sync to Supabase rate_limits when service role is available
  const dbCount = await syncRateLimitToSupabase(key, entry.count, config.windowMs);
  const effectiveCount = typeof dbCount === 'number' ? Math.max(entry.count, dbCount) : entry.count;

  const remaining = Math.max(0, config.limit - effectiveCount);
  const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

  return {
    allowed: effectiveCount <= config.limit,
    ip,
    limit: config.limit,
    remaining,
    resetAt: Math.ceil(entry.resetAt / 1000),
    retryAfterSec,
  };
}

/**
 * Aplica límite de peticiones por IP sobre req/res.
 * Retorna true si el request puede continuar; false si ya respondió 429.
 */
export async function enforceRateLimit(req, res, endpointName = 'default') {
  if (!req || req.method === 'OPTIONS') return true;
  if (req._rateLimitChecked) return true;
  req._rateLimitChecked = true;

  const result = await checkIpRateLimit(req, endpointName);

  res.setHeader('X-RateLimit-Limit', String(result.limit));
  res.setHeader('X-RateLimit-Remaining', String(result.remaining));
  res.setHeader('X-RateLimit-Reset', String(result.resetAt));

  if (!result.allowed) {
    res.setHeader('Retry-After', String(result.retryAfterSec));
    res.status(429).json({
      success: false,
      error: `Demasiadas peticiones desde tu IP. Por favor espera ${result.retryAfterSec} segundos e inténtalo nuevamente.`,
      retryAfter: result.retryAfterSec,
    });
    return false;
  }

  return true;
}
