import { createClient } from '@supabase/supabase-js';
import { getCleanSupabaseUrl, getCleanSupabaseKey } from './supabase-config.js';
import { enforceRateLimit } from './_rateLimit.js';

const memoryStore = (globalThis.__fisioPushSubs ??= new Map());

function getVapidPublicKey() {
  return (process.env.VAPID_PUBLIC_KEY || process.env.VITE_VAPID_PUBLIC_KEY || '').trim();
}

function getSupabaseClient() {
  const url = getCleanSupabaseUrl();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || getCleanSupabaseKey();
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export function getFallbackSubscriptions(userId) {
  const list = [];
  for (const sub of memoryStore.values()) {
    if (sub.user_id === userId) {
      list.push(sub);
    }
  }
  return list;
}

export function removeFallbackSubscription(endpoint) {
  if (endpoint) memoryStore.delete(endpoint);
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    return res.status(200).end();
  }

  if (!(await enforceRateLimit(req, res, 'push-subscribe'))) {
    return;
  }

  if (req.method === 'GET') {
    const publicKey = getVapidPublicKey();
    return res.status(200).json({
      success: true,
      configured: Boolean(publicKey),
      publicKey: publicKey || null,
    });
  }

  if (req.method === 'POST') {
    try {
      const { userId, subscription, userAgent, platform } = req.body || {};
      const endpoint = subscription?.endpoint;
      const p256dh = subscription?.keys?.p256dh;
      const auth = subscription?.keys?.auth;

      if (!userId || !endpoint || !p256dh || !auth) {
        return res.status(400).json({
          success: false,
          error: 'Datos de suscripción Web Push incompletos',
        });
      }

      const record = {
        user_id: String(userId),
        endpoint: String(endpoint),
        p256dh: String(p256dh),
        auth: String(auth),
        user_agent: userAgent ? String(userAgent).slice(0, 300) : null,
        platform: platform ? String(platform).slice(0, 80) : null,
        updated_at: new Date().toISOString(),
      };

      memoryStore.set(record.endpoint, record);

      const supabase = getSupabaseClient();
      const { error } = await supabase
        .from('push_subscriptions')
        .upsert(record, { onConflict: 'endpoint' });

      return res.status(200).json({
        success: true,
        persistedInDb: !error,
        warning: error ? error.message : undefined,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Error al registrar suscripción push',
      });
    }
  }

  if (req.method === 'DELETE') {
    try {
      const { endpoint, userId } = req.body || {};
      if (!endpoint && !userId) {
        return res.status(400).json({ success: false, error: 'endpoint o userId requerido' });
      }

      if (endpoint) {
        memoryStore.delete(endpoint);
      } else if (userId) {
        for (const [k, v] of memoryStore.entries()) {
          if (v.user_id === userId) memoryStore.delete(k);
        }
      }

      const supabase = getSupabaseClient();
      if (endpoint) {
        await supabase.from('push_subscriptions').delete().eq('endpoint', endpoint);
      } else if (userId) {
        await supabase.from('push_subscriptions').delete().eq('user_id', userId);
      }

      return res.status(200).json({ success: true });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Error al cancelar suscripción push',
      });
    }
  }

  return res.status(405).json({ success: false, error: 'Method not allowed' });
}
