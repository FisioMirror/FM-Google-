export const PWA_IMPORTED_EVENT = 'fisiomirror:pwa-imported-payload';
const SHARE_CACHE_NAME = 'fisiomirror-share-target-v1';

export interface PWAImportedPayload {
  source: 'share_target' | 'file_handler';
  title?: string;
  text?: string;
  url?: string;
  files: File[];
  receivedAt: string;
}

let pendingPayload: PWAImportedPayload | null = null;

export function setPendingPWAPayload(payload: PWAImportedPayload) {
  pendingPayload = payload;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PWA_IMPORTED_EVENT, { detail: payload }));
  }
}

export function peekPendingPWAPayload(): PWAImportedPayload | null {
  return pendingPayload;
}

export function consumePendingPWAPayload(): PWAImportedPayload | null {
  const current = pendingPayload;
  pendingPayload = null;
  return current;
}

/**
 * Lee archivos y metadatos enviados desde Web Share Target (guardados por sw.ts en CacheStorage)
 */
export async function readAndClearSharedTargetPayload(): Promise<PWAImportedPayload | null> {
  if (typeof caches === 'undefined') return null;

  try {
    const cache = await caches.open(SHARE_CACHE_NAME);
    const metaResp = await cache.match('/__shared_meta__');
    if (!metaResp) return null;

    const meta = (await metaResp.json()) as {
      title?: string;
      text?: string;
      url?: string;
      files?: Array<{ key: string; name: string; type: string }>;
      receivedAt?: string;
    };

    const files: File[] = [];
    for (const fileInfo of meta.files || []) {
      const fileResp = await cache.match(fileInfo.key);
      if (fileResp) {
        const blob = await fileResp.blob();
        const fileName = fileInfo.name || 'archivo-compartido';
        files.push(new File([blob], fileName, { type: fileInfo.type || blob.type }));
      }
    }

    const keys = await cache.keys();
    await Promise.all(keys.map((k) => cache.delete(k)));

    return {
      source: 'share_target',
      title: meta.title || undefined,
      text: meta.text || undefined,
      url: meta.url || undefined,
      files,
      receivedAt: meta.receivedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/**
 * Traduce un protocolo web+fisiomirror://... a una ruta interna segura de la app
 */
export function resolveCustomProtocolRoute(rawProtocolParam: string | null): string | null {
  if (!rawProtocolParam) return null;
  try {
    const decoded = decodeURIComponent(rawProtocolParam).trim();
    const cleaned = decoded
      .replace(/^web\+fisiomirror:\/\//i, '')
      .replace(/^web\+fisiomirror:/i, '')
      .replace(/^\/+/, '');

    if (!cleaned) return '/';

    const [head, ...rest] = cleaned.split('/');
    const tail = rest.join('/');

    switch (head.toLowerCase()) {
      case 'ejercicios':
      case 'exercises':
        return '/exercises';
      case 'espejo':
      case 'ar-mirror':
      case 'mirror':
        return '/ar-mirror';
      case 'asistente':
      case 'ai-assistant':
      case 'physi':
        return '/ai-assistant';
      case 'herramientas':
      case 'tools':
        return '/tools';
      case 'estadisticas':
      case 'stats':
        return '/stats';
      case 'configuracion':
      case 'settings':
        return '/settings';
      case 'perfil':
      case 'profile':
        return '/profile';
      case 'ocr':
      case 'ocr-scanner':
        return '/ocr-scanner';
      case 'paciente':
      case 'patient':
        return tail ? `/paciente/${encodeURIComponent(tail)}` : '/patients';
      case 'pacientes':
      case 'patients':
        return '/patients';
      default:
        return '/';
    }
  } catch {
    return null;
  }
}
