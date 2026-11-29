export async function registerAppServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }

  const isDev = import.meta.env.DEV;
  const host = window.location.hostname || '';

  // En proxies autenticados de preview (ais-dev-*.run.app), Chrome bloquea
  // el registro del Service Worker dev-sw.js por redirección de origen/auth.
  if (isDev && /^ais-dev-.*\.run\.app$/i.test(host)) {
    return null;
  }

  const swUrl = isDev ? '/dev-sw.js?dev-sw' : '/sw.js';
  const swOptions: RegistrationOptions = isDev
    ? { scope: '/', type: 'module' }
    : { scope: '/' };

  try {
    const probe = await fetch(swUrl, {
      method: 'GET',
      redirect: 'manual',
      credentials: 'same-origin',
      cache: 'no-store',
    });

    const contentType = probe.headers.get('content-type') || '';
    if (
      probe.type === 'opaqueredirect' ||
      probe.redirected ||
      !probe.ok ||
      !/javascript/i.test(contentType)
    ) {
      return null;
    }

    const registration = await navigator.serviceWorker.register(swUrl, swOptions);
    return registration;
  } catch {
    return null;
  }
}
