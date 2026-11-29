export const MEDIAPIPE_CACHE_NAME = 'mediapipe-assets';
export const MEDIAPIPE_POSE_VERSION = '0.5.1675469404';
export const MEDIAPIPE_DRAWING_VERSION = '0.3.1675466124';

export const MEDIAPIPE_POSE_CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/pose@${MEDIAPIPE_POSE_VERSION}`;
export const MEDIAPIPE_DRAWING_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/drawing_utils@${MEDIAPIPE_DRAWING_VERSION}/drawing_utils.js`;

const CORE_POSE_FILES = [
  'pose.js',
  'pose_web.binarypb',
  'pose_solution_packed_assets_loader.js',
  'pose_solution_packed_assets.data',
  'pose_solution_simd_wasm_bin.js',
  'pose_solution_simd_wasm_bin.wasm',
  'pose_solution_wasm_bin.js',
  'pose_solution_wasm_bin.wasm',
] as const;

const MODEL_FILE_BY_COMPLEXITY: Record<0 | 1 | 2, string> = {
  0: 'pose_landmark_lite.tflite',
  1: 'pose_landmark_full.tflite',
  2: 'pose_landmark_heavy.tflite',
};

let warmPromise: Promise<void> | null = null;
let scriptsPromise: Promise<void> | null = null;

export function getDeviceDefaultComplexity(): 0 | 1 | 2 {
  const cores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
  const mem = (typeof navigator !== 'undefined' && (navigator as { deviceMemory?: number }).deviceMemory) || 4;
  return cores >= 8 && mem >= 4 ? 2 : 1;
}

async function cacheAssetIfMissing(cache: Cache, url: string): Promise<void> {
  try {
    const existing = await cache.match(url);
    if (existing) return;
    const response = await fetch(url, { mode: 'cors', credentials: 'omit' });
    if (response.ok || response.type === 'opaque') {
      await cache.put(url, response);
    }
  } catch {
    // Best-effort warming; ignore transient CDN errors
  }
}

/**
 * Pre-warms MediaPipe Pose scripts, WASM binaries, and TFLite model inside
 * CacheStorage ('mediapipe-assets') so offline AR sessions work without CDN access.
 */
export async function warmMediaPipeCache(options?: {
  modelComplexity?: 0 | 1 | 2;
}): Promise<void> {
  if (typeof window === 'undefined' || typeof caches === 'undefined') return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (warmPromise) return warmPromise;

  const preferred = options?.modelComplexity ?? getDeviceDefaultComplexity();

  warmPromise = (async () => {
    try {
      const cache = await caches.open(MEDIAPIPE_CACHE_NAME);

      const coreUrls = [
        MEDIAPIPE_DRAWING_URL,
        ...CORE_POSE_FILES.map((file) => `${MEDIAPIPE_POSE_CDN}/${file}`),
        // Always warm lite (2.8MB) + full (6.4MB) for reliable offline execution
        `${MEDIAPIPE_POSE_CDN}/${MODEL_FILE_BY_COMPLEXITY[0]}`,
        `${MEDIAPIPE_POSE_CDN}/${MODEL_FILE_BY_COMPLEXITY[1]}`,
      ];

      if (preferred === 2) {
        coreUrls.push(`${MEDIAPIPE_POSE_CDN}/${MODEL_FILE_BY_COMPLEXITY[2]}`);
      }

      // Fetch in small batches to avoid saturating bandwidth on low-end devices
      const BATCH_SIZE = 3;
      for (let i = 0; i < coreUrls.length; i += BATCH_SIZE) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) break;
        const batch = coreUrls.slice(i, i + BATCH_SIZE);
        await Promise.all(batch.map((url) => cacheAssetIfMissing(cache, url)));
      }
    } catch {
      // CacheStorage may be blocked in restricted iframes/incognito
    }
  })().finally(() => {
    warmPromise = null;
  });

  return warmPromise;
}

/**
 * Checks CacheStorage when offline and picks the highest-accuracy TFLite model
 * already available locally so Pose never fails trying to fetch an uncached model.
 */
export async function getBestAvailableOfflineComplexity(
  preferred: 0 | 1 | 2
): Promise<0 | 1 | 2> {
  if (typeof navigator === 'undefined' || navigator.onLine) return preferred;
  if (typeof caches === 'undefined') return preferred;

  try {
    const cache = await caches.open(MEDIAPIPE_CACHE_NAME);
    const candidates: Array<0 | 1 | 2> =
      preferred === 2 ? [2, 1, 0] : preferred === 1 ? [1, 0, 2] : [0, 1, 2];

    for (const complexity of candidates) {
      const url = `${MEDIAPIPE_POSE_CDN}/${MODEL_FILE_BY_COMPLEXITY[complexity]}`;
      const hit = await cache.match(url);
      if (hit) return complexity;
    }
  } catch {
    // Ignore cache inspection error
  }
  return preferred;
}

export async function hasOfflineMediaPipeCore(): Promise<boolean> {
  if (typeof window !== 'undefined' && (window as { Pose?: unknown }).Pose) return true;
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open(MEDIAPIPE_CACHE_NAME);
    const hit = await cache.match(`${MEDIAPIPE_POSE_CDN}/pose.js`);
    return Boolean(hit);
  } catch {
    return false;
  }
}

function loadScriptTag(src: string, attr: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${src}"], script[data-mp-cache="${attr}"]`
    );
    if (existing) {
      if (attr === 'pose' && (window as { Pose?: unknown }).Pose) {
        resolve();
        return;
      }
      if (existing.dataset.loaded === '1') {
        resolve();
        return;
      }
      const onLoad = () => {
        existing.dataset.loaded = '1';
        resolve();
      };
      const onError = () => reject(new Error(`Failed loading ${src}`));
      existing.addEventListener('load', onLoad, { once: true });
      existing.addEventListener('error', onError, { once: true });
      // In case <script defer> already finished before listener attached
      window.setTimeout(() => {
        if (attr === 'pose' && (window as { Pose?: unknown }).Pose) resolve();
      }, 250);
      return;
    }

    const script = document.createElement('script');
    script.src = src;
    script.crossOrigin = 'anonymous';
    script.dataset.mpCache = attr;
    script.onload = () => {
      script.dataset.loaded = '1';
      resolve();
    };
    script.onerror = () => reject(new Error(`Failed loading ${src}`));
    document.head.appendChild(script);
  });
}

/**
 * Ensures window.Pose is initialized even if initial page load happened offline
 * and the device later reconnected, or when <script defer> is still completing.
 */
export async function ensureMediaPipeLoaded(): Promise<any> {
  if (typeof window === 'undefined') throw new Error('No window context');
  const win = window as { Pose?: any };
  if (win.Pose) return win.Pose;

  if (!scriptsPromise) {
    scriptsPromise = (async () => {
      await loadScriptTag(`${MEDIAPIPE_POSE_CDN}/pose.js`, 'pose');
      void loadScriptTag(MEDIAPIPE_DRAWING_URL, 'drawing_utils').catch(() => {});
    })().finally(() => {
      scriptsPromise = null;
    });
  }

  await scriptsPromise;
  if (!win.Pose) {
    throw new Error('MediaPipe Pose unavailable');
  }
  return win.Pose;
}
