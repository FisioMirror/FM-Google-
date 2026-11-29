import { setVapidDetails, sendNotification } from 'web-push';
import { createClient } from '@supabase/supabase-js';
import { getCleanSupabaseUrl, getCleanSupabaseKey } from './_supabaseConfig.js';
import { enforceRateLimit } from './_rateLimit.js';

const memoryStore = (globalThis.__fisioPushSubs ??= new Map());

function getVapidConfig() {
  const publicKey = (process.env.VAPID_PUBLIC_KEY || process.env.VITE_VAPID_PUBLIC_KEY || '').trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = (process.env.VAPID_SUBJECT || 'mailto:soporte@fisiomirror.me').trim();
  return { publicKey, privateKey, subject };
}

function getSupabaseClient() {
  const url = getCleanSupabaseUrl();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || getCleanSupabaseKey();
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function getFallbackSubscriptions(userId) {
  const list = [];
  for (const sub of memoryStore.values()) {
    if (sub.user_id === userId) {
      list.push(sub);
    }
  }
  return list;
}

function removeFallbackSubscription(endpoint) {
  if (endpoint) memoryStore.delete(endpoint);
}

function isSendRequest(req) {
  const action = String(req?.query?.action || '').toLowerCase();
  if (action === 'send') return true;
  if (action === 'subscribe') return false;

  const url = String(req?.url || '');
  if (url.includes('push-send')) return true;
  if (url.includes('push-subscribe')) return false;

  return req?.method === 'POST' && Boolean(req?.body?.title) && !req?.body?.subscription;
}

async function handleSubscribe(req, res) {
  if (!(await enforceRateLimit(req, res, 'push-subscribe'))) {
    return;
  }

  if (req.method === 'GET') {
    const { publicKey } = getVapidConfig();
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

async function handleSend(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  if (!(await enforceRateLimit(req, res, 'push-send'))) {
    return;
  }

  try {
    const { userId, title, message, link, type, tag, unreadCount } = req.body || {};

    if (!userId || !title) {
      return res.status(400).json({
        success: false,
        error: 'userId y title son requeridos',
      });
    }

    const { publicKey, privateKey, subject } = getVapidConfig();
    if (!publicKey || !privateKey) {
      return res.status(200).json({
        success: false,
        skipped: true,
        reason: 'VAPID_NOT_CONFIGURED',
      });
    }

    setVapidDetails(subject, publicKey, privateKey);

    const supabase = getSupabaseClient();
    const { data: dbSubs } = await supabase
      .from('push_subscriptions')
      .select('endpoint, p256dh, auth')
      .eq('user_id', String(userId));

    const fallbackSubs = getFallbackSubscriptions(String(userId));
    const uniqueByEndpoint = new Map();

    for (const row of [...(dbSubs || []), ...fallbackSubs]) {
      if (row?.endpoint && row?.p256dh && row?.auth) {
        uniqueByEndpoint.set(row.endpoint, row);
      }
    }

    const targets = Array.from(uniqueByEndpoint.values());
    if (targets.length === 0) {
      return res.status(200).json({
        success: true,
        sent: 0,
        reason: 'NO_SUBSCRIPTIONS',
      });
    }

    const payload = JSON.stringify({
      title: String(title),
      body: String(message || ''),
      icon: '/192x192.png',
      badge: '/64x64.png',
      tag: tag ? String(tag) : `fisiomirror-${type || 'notif'}`,
      data: {
        url: link ? String(link) : '/',
        type: type ? String(type) : 'sistema',
      },
      unreadCount: typeof unreadCount === 'number' ? unreadCount : undefined,
    });

    let sent = 0;
    let expired = 0;

    await Promise.all(
      targets.map(async (sub) => {
        try {
          await sendNotification(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.p256dh,
                auth: sub.auth,
              },
            },
            payload
          );
          sent += 1;
        } catch (pushErr) {
          const statusCode = pushErr?.statusCode;
          if (statusCode === 404 || statusCode === 410) {
            expired += 1;
            removeFallbackSubscription(sub.endpoint);
            await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
          }
        }
      })
    );

    return res.status(200).json({
      success: true,
      sent,
      expired,
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Error al enviar notificación Web Push',
    });
  }
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    return res.status(200).end();
  }

  if (isSendRequest(req)) {
    return handleSend(req, res);
  }
  return handleSubscribe(req, res);
}
