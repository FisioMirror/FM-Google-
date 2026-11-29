import { supabase } from './supabase';
import {
  getSyncQueue,
  getPendingSyncCount,
  removeSyncQueueItem,
  updateSyncQueueItem,
  type OfflineQueueItem,
} from './offlineDB';
import {
  notifyPainReported,
  notifySessionCompleted,
  createNotification,
} from './notificationService';
import { upsertRemoteGamification } from './gamificationService';

export const OFFLINE_SYNCED_EVENT = 'fisiomirror:offline-synced';
export const OFFLINE_SYNC_STATE_EVENT = 'fisiomirror:offline-sync-state';

export interface SyncFlushResult {
  synced: number;
  failed: number;
  remaining: number;
}

const PERMANENT_DB_ERROR_CODES = new Set(['22P02', '23502', '23503', '23505', '42703', '42P01']);

export function isOfflineOrNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (!err) return false;
  const msg = String(
    typeof err === 'object' && 'message' in err ? (err as { message?: unknown }).message : err
  ).toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed') ||
    msg.includes('fetch') && msg.includes('abort') ||
    msg.includes('timeout') ||
    msg.includes('err_internet_disconnected') ||
    msg.includes('offline') ||
    msg.includes('econnrefused') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504')
  );
}

function isPermanentPostgrestError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code || '');
  return PERMANENT_DB_ERROR_CODES.has(code);
}

function emitSyncState(syncing: boolean) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OFFLINE_SYNC_STATE_EVENT, { detail: { syncing } }));
}

async function processQueueItem(item: OfflineQueueItem): Promise<void> {
  if (item.type === 'pain_report') {
    const { paciente_id, nivel, patientName, context } = item.payload;
    const { error } = await supabase.from('pain_reports').insert({
      paciente_id,
      nivel,
    });
    if (error) throw error;

    if (nivel > 0) {
      try {
        const { data: link } = await supabase
          .from('pacientes_terapeutas')
          .select('terapeuta_id')
          .eq('paciente_id', paciente_id)
          .maybeSingle();

        if (link?.terapeuta_id) {
          await notifyPainReported({
            therapistId: link.terapeuta_id,
            patientId: paciente_id,
            patientName: patientName || 'Paciente',
            painLevel: nivel,
            context,
          });
        }
      } catch {
        // Notification failure must not block queue completion
      }
    }
    return;
  }

  if (item.type === 'ar_session') {
    const p = item.payload;
    const { data: sessionData, error: sessionError } = await supabase
      .from('sesiones_completadas')
      .insert({
        paciente_id: p.paciente_id,
        ejercicio_nombre: p.ejercicio_nombre,
        duracion_segundos: p.duracion_segundos,
        repeticiones: p.repeticiones,
        calidad_ejecucion: p.calidad_ejecucion,
        calidad_promedio: p.calidad_promedio,
        ejercicios: p.ejercicios,
        adherencia: p.adherencia,
        notas: p.notas,
        metricas: p.metricas,
        compensaciones_detectadas: p.compensaciones_detectadas,
        dolor_reportado: p.dolor_reportado,
      })
      .select('id')
      .single();

    if (sessionError) throw sessionError;

    if (p.reportData && sessionData?.id) {
      const { error: reportError } = await supabase.from('post_session_reports').insert({
        paciente_id: p.paciente_id,
        sesion_id: sessionData.id,
        dolor_antes: p.reportData.dolor_antes,
        dolor_despues: p.reportData.dolor_despues,
        fatiga_nivel: p.reportData.fatiga,
        comentario: p.reportData.comentario || null,
      });
      if (reportError) {
        console.error('Offline sync post_session_reports warning:', reportError.message);
      }
    }

    try {
      const { data: link } = await supabase
        .from('pacientes_terapeutas')
        .select('terapeuta_id')
        .eq('paciente_id', p.paciente_id)
        .maybeSingle();

      if (link?.terapeuta_id) {
        await notifySessionCompleted({
          therapistId: link.terapeuta_id,
          patientId: p.paciente_id,
          patientName: p.patientName || 'Paciente',
          exerciseTitle: p.ejercicio_nombre,
          precision: p.calidad_ejecucion,
          durationSeconds: p.duracion_segundos,
        });
        if (p.reportData && p.reportData.dolor_despues > 0) {
          await notifyPainReported({
            therapistId: link.terapeuta_id,
            patientId: p.paciente_id,
            patientName: p.patientName || 'Paciente',
            painLevel: p.reportData.dolor_despues,
            context: p.ejercicio_nombre,
          });
        }
      }

      if (p.calidad_ejecucion >= 70 && p.achievementTitle && p.achievementMessage) {
        await createNotification({
          userId: p.paciente_id,
          type: 'logro',
          title: p.achievementTitle,
          message: p.achievementMessage,
          link: '/stats',
        });
      }
    } catch {
      // Notification failure must not block queue completion
    }
    return;
  }

  if (item.type === 'gamification_sync') {
    const res = await upsertRemoteGamification(item.payload);
    if (!res.ok && !res.tableMissing && res.error) {
      throw res.error;
    }
  }
}

let activeFlushPromise: Promise<SyncFlushResult> | null = null;

export async function flushOfflineQueue(): Promise<SyncFlushResult> {
  if (activeFlushPromise) return activeFlushPromise;

  activeFlushPromise = (async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return { synced: 0, failed: 0, remaining: await getPendingSyncCount() };
    }

    const queue = await getSyncQueue();
    if (queue.length === 0) {
      return { synced: 0, failed: 0, remaining: 0 };
    }

    emitSyncState(true);
    let synced = 0;
    let failed = 0;

    try {
      for (const item of queue) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          break;
        }
        try {
          await processQueueItem(item);
          await removeSyncQueueItem(item.id);
          synced++;
        } catch (err) {
          const message = String(
            typeof err === 'object' && err && 'message' in err
              ? (err as { message?: unknown }).message
              : err
          );

          if (isPermanentPostgrestError(err) && item.attempts >= 2) {
            // Avoid infinite retry loop on malformed schema payload
            console.warn('Dropping unrecoverable offline queue item:', item.id, message);
            await removeSyncQueueItem(item.id);
            failed++;
            continue;
          }

          await updateSyncQueueItem({
            ...item,
            attempts: item.attempts + 1,
            lastError: message,
          });
          failed++;

          if (isOfflineOrNetworkError(err)) {
            break;
          }
        }
      }

      const remaining = await getPendingSyncCount();
      if (synced > 0 && typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent(OFFLINE_SYNCED_EVENT, { detail: { synced, remaining } })
        );
      }
      return { synced, failed, remaining };
    } finally {
      emitSyncState(false);
    }
  })();

  try {
    return await activeFlushPromise;
  } finally {
    activeFlushPromise = null;
  }
}

export function initOfflineSync(): () => void {
  if (typeof window === 'undefined') return () => {};

  const onOnline = () => {
    void flushOfflineQueue();
  };

  const onVisibility = () => {
    if (document.visibilityState === 'visible' && navigator.onLine) {
      void flushOfflineQueue();
    }
  };

  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisibility);

  const startupTimer = window.setTimeout(() => {
    if (navigator.onLine) {
      void flushOfflineQueue();
    }
  }, 900);

  return () => {
    window.clearTimeout(startupTimer);
    window.removeEventListener('online', onOnline);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
