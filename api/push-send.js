import { setVapidDetails, sendNotification } from 'web-push';
import { createClient } from '@supabase/supabase-js';
import { getCleanSupabaseUrl, getCleanSupabaseKey } from './supabase-config.js';
import { enforceRateLimit } from './_rateLimit.js';
import { getFallbackSubscriptions, removeFallbackSubscription } from './push-subscribe.js';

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

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    return res.status(200).end();
  }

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
