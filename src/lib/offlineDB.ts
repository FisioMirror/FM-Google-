const DB_NAME = 'fisiomirror-offline';
const DB_VERSION = 2;

export const OFFLINE_QUEUE_EVENT = 'fisiomirror:sync-queue-updated';

export interface OfflineARSessionPayload {
  paciente_id: string;
  patientName: string;
  ejercicio_nombre: string;
  duracion_segundos: number;
  repeticiones: number;
  calidad_ejecucion: number;
  calidad_promedio: number;
  ejercicios: Array<Record<string, unknown>>;
  adherencia: number;
  notas: string | null;
  metricas: Record<string, unknown>;
  compensaciones_detectadas: { tipo: string } | null;
  dolor_reportado: number | null;
  reportData?: {
    dolor_antes: number;
    dolor_despues: number;
    fatiga: number;
    comentario: string;
  };
  achievementTitle?: string;
  achievementMessage?: string;
}

export interface OfflinePainReportPayload {
  paciente_id: string;
  patientName: string;
  nivel: number;
  context?: string;
}

export interface OfflineGamificationSyncPayload {
  user_id: string;
  points: number;
  streak_days: number;
  last_session_date: string | null;
  practiced_exercises: string[];
  achievements: Array<{
    id: string;
    unlocked: boolean;
    unlockedAt: string | null;
    progress: number;
  }>;
}

export type OfflineQueueItem =
  | {
      id: string;
      type: 'ar_session';
      createdAt: string;
      attempts: number;
      lastError?: string;
      payload: OfflineARSessionPayload;
    }
  | {
      id: string;
      type: 'pain_report';
      createdAt: string;
      attempts: number;
      lastError?: string;
      payload: OfflinePainReportPayload;
    }
  | {
      id: string;
      type: 'gamification_sync';
      createdAt: string;
      attempts: number;
      lastError?: string;
      payload: OfflineGamificationSyncPayload;
    };

export type NewOfflineQueueItem =
  | { type: 'ar_session'; payload: OfflineARSessionPayload }
  | { type: 'pain_report'; payload: OfflinePainReportPayload }
  | { type: 'gamification_sync'; payload: OfflineGamificationSyncPayload };

let dbInstance: IDBDatabase | null = null;

function emitQueueCount(count: number) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OFFLINE_QUEUE_EVENT, { detail: { count } }));
}

function openDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbInstance) return Promise.resolve(dbInstance);

  return new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('patient_exercises')) {
        db.createObjectStore('patient_exercises', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('rutinas')) {
        db.createObjectStore('rutinas', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('sync_queue')) {
        const queueStore = db.createObjectStore('sync_queue', { keyPath: 'id' });
        queueStore.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };

    request.onsuccess = () => {
      dbInstance = request.result;
      dbInstance.onversionchange = () => {
        dbInstance?.close();
        dbInstance = null;
      };
      resolve(dbInstance);
    };

    request.onerror = () => resolve(null);
  });
}

export async function saveExercises(exercises: Record<string, unknown>[]): Promise<void> {
  const db = await openDB();
  if (!db) return;
  const tx = db.transaction('patient_exercises', 'readwrite');
  const store = tx.objectStore('patient_exercises');
  store.clear();
  exercises.forEach((ex) => store.put(ex));
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export async function getExercises<T = Record<string, unknown>>(): Promise<T[]> {
  const db = await openDB();
  if (!db) return [];
  return new Promise((resolve) => {
    const tx = db.transaction('patient_exercises', 'readonly');
    const store = tx.objectStore('patient_exercises');
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result as T[]);
    req.onerror = () => resolve([]);
  });
}

export async function saveRoutine(routine: Record<string, unknown>): Promise<void> {
  const db = await openDB();
  if (!db) return;
  const tx = db.transaction('rutinas', 'readwrite');
  tx.objectStore('rutinas').put(routine);
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export async function getRoutine<T = Record<string, unknown>>(): Promise<T | null> {
  const db = await openDB();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction('rutinas', 'readonly');
    const req = tx.objectStore('rutinas').getAll();
    req.onsuccess = () => resolve((req.result?.[0] as T) ?? null);
    req.onerror = () => resolve(null);
  });
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  const db = await openDB();
  if (!db) return;
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put({ key, value });
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export async function getMeta<T = unknown>(key: string): Promise<T | null> {
  const db = await openDB();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction('meta', 'readonly');
    const req = tx.objectStore('meta').get(key);
    req.onsuccess = () => resolve((req.result as { key: string; value: T })?.value ?? null);
    req.onerror = () => resolve(null);
  });
}

export async function getSyncQueue(): Promise<OfflineQueueItem[]> {
  const db = await openDB();
  if (!db) return [];
  return new Promise((resolve) => {
    const tx = db.transaction('sync_queue', 'readonly');
    const store = tx.objectStore('sync_queue');
    const req = store.getAll();
    req.onsuccess = () => {
      const items = (req.result as OfflineQueueItem[]) || [];
      items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      resolve(items);
    };
    req.onerror = () => resolve([]);
  });
}

export async function getPendingSyncCount(): Promise<number> {
  const db = await openDB();
  if (!db) return 0;
  return new Promise((resolve) => {
    const tx = db.transaction('sync_queue', 'readonly');
    const req = tx.objectStore('sync_queue').count();
    req.onsuccess = () => resolve(req.result || 0);
    req.onerror = () => resolve(0);
  });
}

export async function enqueueOfflineAction(
  item: NewOfflineQueueItem
): Promise<OfflineQueueItem | null> {
  const db = await openDB();
  if (!db) return null;

  const entry: OfflineQueueItem = {
    ...item,
    id: `sync-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
    attempts: 0,
  } as OfflineQueueItem;

  const ok = await new Promise<boolean>((resolve) => {
    const tx = db.transaction('sync_queue', 'readwrite');
    tx.objectStore('sync_queue').put(entry);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
  });

  if (!ok) return null;
  const count = await getPendingSyncCount();
  emitQueueCount(count);
  return entry;
}

export async function updateSyncQueueItem(item: OfflineQueueItem): Promise<void> {
  const db = await openDB();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction('sync_queue', 'readwrite');
    tx.objectStore('sync_queue').put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  const count = await getPendingSyncCount();
  emitQueueCount(count);
}

export async function removeSyncQueueItem(id: string): Promise<void> {
  const db = await openDB();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction('sync_queue', 'readwrite');
    tx.objectStore('sync_queue').delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  const count = await getPendingSyncCount();
  emitQueueCount(count);
}

export async function clearSyncQueue(): Promise<void> {
  const db = await openDB();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction('sync_queue', 'readwrite');
    tx.objectStore('sync_queue').clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  emitQueueCount(0);
}

export async function clearAll(): Promise<void> {
  const db = await openDB();
  if (!db) return;
  const tx = db.transaction(['patient_exercises', 'rutinas', 'meta'], 'readwrite');
  tx.objectStore('patient_exercises').clear();
  tx.objectStore('rutinas').clear();
  tx.objectStore('meta').clear();
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}
