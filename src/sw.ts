import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst, NetworkFirst, StaleWhileRevalidate } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';

const SHARE_CACHE_NAME = 'fisiomirror-share-target-v1';

interface SWNotificationOptions {
  body?: string;
  icon?: string;
  badge?: string;
  tag?: string;
  renotify?: boolean;
  data?: Record<string, unknown>;
  vibrate?: number[];
}

interface SWWindowClient {
  url: string;
  focused?: boolean;
  focus: () => Promise<SWWindowClient>;
  navigate?: (url: string) => Promise<SWWindowClient | null>;
  postMessage: (message: unknown) => void;
}

interface SWGlobal {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
  location: Location;
  skipWaiting: () => Promise<void>;
  registration: ServiceWorkerRegistration & {
    showNotification: (title: string, options?: SWNotificationOptions) => Promise<void>;
  };
  clients: {
    claim: () => Promise<void>;
    matchAll: (options?: { type?: string; includeUncontrolled?: boolean }) => Promise<SWWindowClient[]>;
    openWindow: (url: string) => Promise<SWWindowClient | null>;
  };
  addEventListener: (type: string, listener: (event: any) => void) => void;
}

declare global {
  interface Window {
    __WB_MANIFEST?: Array<{ url: string; revision: string | null }>;
  }
}

const sw = self as unknown as SWGlobal;

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST || []);
void sw.skipWaiting();
clientsClaim();

// 1. MediaPipe Pose & Drawing Utils (CacheFirst 365 días para Espejo AR offline)
registerRoute(
  ({ url }) => url.origin === 'https://cdn.jsdelivr.net' && url.pathname.startsWith('/npm/@mediapipe/'),
  new CacheFirst({
    cacheName: 'mediapipe-assets',
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 60, maxAgeSeconds: 365 * 24 * 60 * 60 }),
    ],
  })
);

// 2. Google Fonts
registerRoute(
  ({ url }) => url.origin === 'https://fonts.googleapis.com',
  new CacheFirst({
    cacheName: 'google-fonts-stylesheets',
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 20, maxAgeSeconds: 365 * 24 * 60 * 60 }),
    ],
  })
);

registerRoute(
  ({ url }) => url.origin === 'https://fonts.gstatic.com',
  new CacheFirst({
    cacheName: 'google-fonts-webfonts',
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 30, maxAgeSeconds: 365 * 24 * 60 * 60 }),
    ],
  })
);

// 3. Supabase REST (solo GET)
registerRoute(
  ({ url, request }) => request.method === 'GET' && /\.supabase\.co$/i.test(url.hostname),
  new NetworkFirst({
    cacheName: 'supabase-cache',
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 50, maxAgeSeconds: 86400 }),
    ],
  })
);

// 4. Imágenes estáticas
registerRoute(
  ({ request }) => request.destination === 'image' || /\.(?:png|jpg|jpeg|svg|webp|ico)$/i.test(request.url),
  new CacheFirst({
    cacheName: 'image-cache',
    plugins: [
      new ExpirationPlugin({ maxEntries: 100, maxAgeSeconds: 604800 }),
    ],
  })
);

// 5. Recursos JS / CSS / Fuentes
registerRoute(
  ({ request }) =>
    request.destination === 'script' ||
    request.destination === 'style' ||
    request.destination === 'font',
  new StaleWhileRevalidate({
    cacheName: 'static-resources',
    plugins: [
      new ExpirationPlugin({ maxEntries: 60, maxAgeSeconds: 86400 }),
    ],
  })
);

// 6. API GETs
registerRoute(
  ({ url, request }) => request.method === 'GET' && url.pathname.startsWith('/api/'),
  new NetworkFirst({
    cacheName: 'api-cache',
    plugins: [
      new ExpirationPlugin({ maxEntries: 20, maxAgeSeconds: 300 }),
    ],
  })
);

// 7. Share Target POST interception (/share-receive)
sw.addEventListener('fetch', (event: any) => {
  const req: Request = event.request;
  const url = new URL(req.url);

  if (req.method === 'POST' && url.pathname === '/share-receive') {
    event.respondWith(
      (async () => {
        try {
          const formData = await req.formData();
          const title = String(formData.get('name') || '');
          const text = String(formData.get('description') || '');
          const sharedUrl = String(formData.get('link') || '');
          const mediaEntries = formData.getAll('media');

          const cache = await caches.open(SHARE_CACHE_NAME);
          const oldKeys = await cache.keys();
          await Promise.all(oldKeys.map((k) => cache.delete(k)));

          const fileMeta: Array<{ key: string; name: string; type: string }> = [];
          let fileIdx = 0;

          for (const item of mediaEntries) {
            if (item && typeof item === 'object' && 'arrayBuffer' in item) {
              const file = item as File;
              const fileKey = `/__shared_file_${fileIdx++}`;
              await cache.put(
                fileKey,
                new Response(file, {
                  headers: {
                    'Content-Type': file.type || 'application/octet-stream',
                    'X-File-Name': encodeURIComponent(file.name || `archivo-${fileIdx}`),
                  },
                })
              );
              fileMeta.push({
                key: fileKey,
                name: file.name || `archivo-${fileIdx}`,
                type: file.type || 'application/octet-stream',
              });
            }
          }

          await cache.put(
            '/__shared_meta__',
            new Response(
              JSON.stringify({
                title,
                text,
                url: sharedUrl,
                files: fileMeta,
                receivedAt: new Date().toISOString(),
              }),
              { headers: { 'Content-Type': 'application/json' } }
            )
          );
        } catch {
          // Ignore malformed share payloads and still redirect safely into the app
        }
        return Response.redirect('/?shared=1', 303);
      })()
    );
  }
});

// 8. Navegación SPA offline (excluyendo /api/ y /share-receive)
try {
  registerRoute(
    new NavigationRoute(createHandlerBoundToURL('/index.html'), {
      denylist: [/^\/api\//, /^\/share-receive$/],
    })
  );
} catch {
  // In Vite dev mode index.html may not be in the precache manifest
}

// 9. Mensajes desde clientes (skipWaiting / badge)
sw.addEventListener('message', (event: any) => {
  const data = event?.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'SKIP_WAITING') {
    void sw.skipWaiting();
  }
  if (data.type === 'SET_BADGE' && typeof data.count === 'number') {
    const nav = navigator as Navigator & {
      setAppBadge?: (count?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (data.count > 0) {
      void nav.setAppBadge?.(data.count);
    } else {
      void nav.clearAppBadge?.();
    }
  }
});

// 10. Notificaciones Web Push reales
sw.addEventListener('push', (event: any) => {
  let payload: {
    title?: string;
    body?: string;
    message?: string;
    icon?: string;
    badge?: string;
    tag?: string;
    unreadCount?: number;
    data?: { url?: string; type?: string };
  } = {};

  if (event?.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { body: event.data.text() };
    }
  }

  const title = payload.title || 'FisioMirror';
  const body = payload.body || payload.message || 'Tienes una nueva actualización clínica.';
  const targetUrl = payload.data?.url || '/';

  const showPromise = sw.registration.showNotification(title, {
    body,
    icon: payload.icon || '/192x192.png',
    badge: payload.badge || '/64x64.png',
    tag: payload.tag || 'fisiomirror-push',
    renotify: true,
    vibrate: [100, 50, 100],
    data: {
      url: targetUrl,
      type: payload.data?.type || 'sistema',
    },
  });

  if (typeof payload.unreadCount === 'number') {
    const nav = navigator as Navigator & {
      setAppBadge?: (count?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (payload.unreadCount > 0) {
      void nav.setAppBadge?.(payload.unreadCount);
    }
  }

  event.waitUntil(showPromise);
});

// 11. Click en notificación: enfocar ventana existente o abrir la ruta clínica
sw.addEventListener('notificationclick', (event: any) => {
  event.notification?.close();
  const rawUrl = String(event.notification?.data?.url || '/');
  const destination = new URL(rawUrl, sw.location.origin).href;

  event.waitUntil(
    (async () => {
      const windowClients = await sw.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      for (const client of windowClients) {
        if (client.url.startsWith(sw.location.origin)) {
          await client.focus();
          client.postMessage({ type: 'PUSH_NAVIGATE', url: rawUrl });
          if (client.navigate) {
            await client.navigate(destination).catch(() => null);
          }
          return;
        }
      }

      await sw.clients.openWindow(destination);
    })()
  );
});
