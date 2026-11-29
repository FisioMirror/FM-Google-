const PUSH_PREF_KEY = 'fisio-notif-push';

export type PushPermissionState = NotificationPermission | 'unsupported';

export interface PushStatusInfo {
  supported: boolean;
  permission: PushPermissionState;
  subscribed: boolean;
  vapidConfigured: boolean;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator
  );
}

export function getPushPermission(): PushPermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export function isPushPreferenceEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  const val = localStorage.getItem(PUSH_PREF_KEY);
  return val === null ? true : val === 'true';
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function fetchVapidPublicKey(): Promise<string | null> {
  const envKey = (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined)?.trim();
  if (envKey) return envKey;

  try {
    const res = await fetch('/api/push?action=subscribe', { method: 'GET' });
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data?.publicKey === 'string' && data.publicKey.trim() ? data.publicKey.trim() : null;
  } catch {
    return null;
  }
}

export async function getPushStatus(): Promise<PushStatusInfo> {
  const supported = isPushSupported();
  const permission = getPushPermission();
  if (!supported) {
    return { supported: false, permission, subscribed: false, vapidConfigured: false };
  }

  let subscribed = false;
  let vapidConfigured = Boolean((import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined)?.trim());

  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg?.pushManager) {
      const sub = await reg.pushManager.getSubscription();
      subscribed = Boolean(sub);
    }
    if (!vapidConfigured) {
      const key = await fetchVapidPublicKey();
      vapidConfigured = Boolean(key);
    }
  } catch {
    // ignore
  }

  return {
    supported,
    permission,
    subscribed,
    vapidConfigured,
  };
}

export async function subscribeToPushNotifications(userId: string): Promise<{
  ok: boolean;
  mode: 'web-push' | 'local-sw' | 'denied' | 'unsupported';
  message: string;
}> {
  if (!isPushSupported()) {
    return {
      ok: false,
      mode: 'unsupported',
      message: 'Este navegador no soporta notificaciones push del sistema.',
    };
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }

  if (permission !== 'granted') {
    localStorage.setItem(PUSH_PREF_KEY, 'false');
    return {
      ok: false,
      mode: 'denied',
      message: 'Permiso de notificaciones bloqueado en el navegador.',
    };
  }

  localStorage.setItem(PUSH_PREF_KEY, 'true');

  try {
    const existingReg = await navigator.serviceWorker.getRegistration();
    const reg =
      existingReg ||
      (await Promise.race<ServiceWorkerRegistration | undefined>([
        navigator.serviceWorker.ready,
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1500)),
      ]));
    const publicKey = await fetchVapidPublicKey();

    if (publicKey && reg?.pushManager) {
      let subscription = await reg.pushManager.getSubscription();
      if (!subscription) {
        const applicationServerKey = urlBase64ToUint8Array(publicKey);
        subscription = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationServerKey.buffer as ArrayBuffer,
        });
      }

      const subJson = subscription.toJSON();
      await fetch('/api/push?action=subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          subscription: subJson,
          userAgent: navigator.userAgent,
          platform: navigator.platform || 'web',
        }),
      });

      return {
        ok: true,
        mode: 'web-push',
        message: 'Suscripción Web Push real activada en este dispositivo.',
      };
    }

    return {
      ok: true,
      mode: 'local-sw',
      message: 'Alertas nativas del navegador activadas (Service Worker listo).',
    };
  } catch (err) {
    console.warn('[Push] Subscription fallback:', err);
    return {
      ok: true,
      mode: 'local-sw',
      message: 'Alertas locales del dispositivo activadas.',
    };
  }
}

export async function unsubscribeFromPushNotifications(userId?: string): Promise<void> {
  if (typeof window !== 'undefined') {
    localStorage.setItem(PUSH_PREF_KEY, 'false');
  }
  if (!isPushSupported()) return;

  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager?.getSubscription();
    if (sub) {
      const endpoint = sub.endpoint;
      await sub.unsubscribe();
      await fetch('/api/push?action=subscribe', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint, userId }),
      }).catch(() => {});
    }
  } catch {
    // ignore
  }
}

export async function showServiceWorkerNotification(params: {
  title: string;
  body: string;
  link?: string;
  type?: string;
  tag?: string;
}): Promise<boolean> {
  if (!isPushSupported() || Notification.permission !== 'granted') {
    return false;
  }

  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg?.showNotification) {
      await reg.showNotification(params.title, {
        body: params.body,
        icon: '/192x192.png',
        badge: '/64x64.png',
        tag: params.tag || `fisiomirror-${params.type || 'notif'}`,
        data: {
          url: params.link || '/',
          type: params.type || 'sistema',
        },
      });
      return true;
    }
    new Notification(params.title, {
      body: params.body,
      icon: '/192x192.png',
    });
    return true;
  } catch {
    return false;
  }
}

export async function dispatchRemoteWebPush(params: {
  userId: string;
  title: string;
  message: string;
  link?: string | null;
  type?: string;
}): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  try {
    await fetch('/api/push?action=send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: params.userId,
        title: params.title,
        message: params.message,
        link: params.link || '/',
        type: params.type || 'sistema',
      }),
    });
  } catch {
    // Best-effort dispatch; never block notification insert
  }
}

export async function sendTestPushNotification(userId?: string): Promise<{
  ok: boolean;
  message: string;
}> {
  if (!isPushSupported()) {
    return { ok: false, message: 'Tu navegador no soporta notificaciones push.' };
  }

  if (Notification.permission !== 'granted') {
    const res = await subscribeToPushNotifications(userId || 'local-user');
    if (!res.ok) {
      return { ok: false, message: res.message };
    }
  }

  let remoteSent = false;
  if (userId) {
    try {
      const resp = await fetch('/api/push?action=send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          title: 'FisioMirror · Prueba Push',
          message: 'Las notificaciones en tiempo real están funcionando correctamente en este dispositivo.',
          link: '/settings',
          type: 'sistema',
        }),
      });
      const json = await resp.json().catch(() => null);
      remoteSent = Boolean(json?.sent && json.sent > 0);
    } catch {
      remoteSent = false;
    }
  }

  if (!remoteSent) {
    await showServiceWorkerNotification({
      title: 'FisioMirror · Prueba Push',
      body: 'Las notificaciones en tiempo real están activas en este dispositivo.',
      link: '/settings',
      type: 'sistema',
      tag: 'fisiomirror-test-push',
    });
  }

  return {
    ok: true,
    message: remoteSent
      ? 'Notificación Web Push enviada por servidor.'
      : 'Notificación de prueba mostrada en tu dispositivo.',
  };
}

export function syncAppBadge(unreadCount: number): void {
  if (typeof navigator === 'undefined') return;
  const nav = navigator as Navigator & {
    setAppBadge?: (count?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };

  try {
    if (unreadCount > 0) {
      void nav.setAppBadge?.(unreadCount);
    } else {
      void nav.clearAppBadge?.();
    }
  } catch {
    // ignore unsupported environments
  }

  if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
    navigator.serviceWorker.controller.postMessage({
      type: 'SET_BADGE',
      count: unreadCount,
    });
  }
}
