import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

interface MemoryBucket {
  count: number;
  resetAt: number;
}

const memoryBuckets = new Map<string, MemoryBucket>();

export interface EdgeRateLimitResult {
  allowed: boolean;
  ip: string;
  limit: number;
  remaining: number;
  retryAfterSec: number;
  headers: Record<string, string>;
}

export function extractClientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return (
    req.headers.get("cf-connecting-ip")?.trim() ||
    req.headers.get("x-real-ip")?.trim() ||
    "unknown"
  );
}

export async function checkEdgeRateLimit(
  supabase: SupabaseClient,
  req: Request,
  endpoint: string,
  maxRequests = 10,
  windowMs = 60_000,
): Promise<EdgeRateLimitResult> {
  const ip = extractClientIp(req);
  const key = `${ip}:${endpoint}`;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  // In-memory isolate protection (always active even if DB table is absent)
  let mem = memoryBuckets.get(key);
  if (!mem || mem.resetAt <= nowMs) {
    mem = { count: 1, resetAt: nowMs + windowMs };
  } else {
    mem.count += 1;
  }
  memoryBuckets.set(key, mem);

  let effectiveCount = mem.count;

  try {
    const { data: rateData, error: selectErr } = await supabase
      .from("rate_limits")
      .select("count, last_request")
      .eq("ip", key)
      .maybeSingle();

    if (!selectErr) {
      if (rateData) {
        const last = new Date(rateData.last_request).getTime();
        const withinWindow = nowMs - last < windowMs;
        const nextCount = withinWindow ? rateData.count + 1 : 1;
        effectiveCount = Math.max(effectiveCount, nextCount);

        await supabase
          .from("rate_limits")
          .update({
            count: nextCount,
            last_request: nowIso,
            endpoint,
          })
          .eq("ip", key);
      } else {
        await supabase.from("rate_limits").insert({
          ip: key,
          count: 1,
          last_request: nowIso,
          endpoint,
        });
      }
    }
  } catch {
    // Fallback silently to in-memory isolate limiter when DB rate_limits isn't ready
  }

  const allowed = effectiveCount <= maxRequests;
  const remaining = Math.max(0, maxRequests - effectiveCount);
  const retryAfterSec = Math.max(1, Math.ceil((mem.resetAt - nowMs) / 1000));

  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(maxRequests),
    "X-RateLimit-Remaining": String(remaining),
    "X-RateLimit-Reset": String(Math.ceil(mem.resetAt / 1000)),
  };

  if (!allowed) {
    headers["Retry-After"] = String(retryAfterSec);
  }

  return { allowed, ip, limit: maxRequests, remaining, retryAfterSec, headers };
}

export function buildRateLimitResponse(
  result: EdgeRateLimitResult,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(
    JSON.stringify({
      error: `Demasiadas peticiones desde tu IP. Espera ${result.retryAfterSec} segundos.`,
      retryAfter: result.retryAfterSec,
    }),
    {
      status: 429,
      headers: {
        ...corsHeaders,
        ...result.headers,
        "Content-Type": "application/json",
      },
    },
  );
}
