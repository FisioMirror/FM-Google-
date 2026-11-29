import { supabase } from './supabase';
import { isValidUUID } from './utils';
import { isDemoAccount } from './demoAuth';

export interface StoredAchievementProgress {
  id: string;
  unlocked: boolean;
  unlockedAt: string | null;
  progress: number;
}

export interface RemoteGamificationState {
  user_id: string;
  points: number;
  streak_days: number;
  last_session_date: string | null;
  practiced_exercises: string[];
  achievements: StoredAchievementProgress[];
  updated_at?: string;
}

export interface DerivedSessionSummary {
  totalSessions: number;
  practicedExercises: string[];
  hasPerfectForm: boolean;
  hasNightOwl: boolean;
  hasEarlyBird: boolean;
  lastSessionDate: string | null;
}

export function isRealGamificationUser(userId?: string | null): userId is string {
  if (!userId) return false;
  return isValidUUID(userId) && !isDemoAccount({ id: userId });
}

export function isMissingGamificationTableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code || '');
  const msg = String((err as { message?: unknown }).message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('patient_gamification') && msg.includes('does not exist')
  );
}

export async function fetchRemoteGamification(
  userId: string
): Promise<{ data: RemoteGamificationState | null; tableMissing: boolean }> {
  if (!isRealGamificationUser(userId)) {
    return { data: null, tableMissing: false };
  }

  try {
    const { data, error } = await supabase
      .from('patient_gamification')
      .select('user_id, points, streak_days, last_session_date, practiced_exercises, achievements, updated_at')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      return {
        data: null,
        tableMissing: isMissingGamificationTableError(error),
      };
    }

    if (!data) return { data: null, tableMissing: false };

    return {
      data: {
        user_id: data.user_id,
        points: typeof data.points === 'number' ? data.points : 120,
        streak_days: typeof data.streak_days === 'number' ? data.streak_days : 0,
        last_session_date: data.last_session_date || null,
        practiced_exercises: Array.isArray(data.practiced_exercises)
          ? (data.practiced_exercises as string[])
          : [],
        achievements: Array.isArray(data.achievements)
          ? (data.achievements as StoredAchievementProgress[])
          : [],
        updated_at: data.updated_at,
      },
      tableMissing: false,
    };
  } catch {
    return { data: null, tableMissing: false };
  }
}

export async function deriveGamificationFromSessions(
  userId: string
): Promise<DerivedSessionSummary | null> {
  if (!isRealGamificationUser(userId)) return null;

  try {
    const { data, error } = await supabase
      .from('sesiones_completadas')
      .select('ejercicio_nombre, calidad_ejecucion, fecha')
      .eq('paciente_id', userId)
      .order('fecha', { ascending: false })
      .limit(200);

    if (error || !data) return null;

    const exerciseSet = new Set<string>();
    let hasPerfectForm = false;
    let hasNightOwl = false;
    let hasEarlyBird = false;
    let lastSessionDate: string | null = null;

    for (const row of data) {
      if (row.ejercicio_nombre) {
        exerciseSet.add(String(row.ejercicio_nombre));
      }
      if (typeof row.calidad_ejecucion === 'number' && row.calidad_ejecucion >= 90) {
        hasPerfectForm = true;
      }
      if (row.fecha) {
        const d = new Date(row.fecha);
        if (!Number.isNaN(d.getTime())) {
          if (!lastSessionDate) {
            lastSessionDate = d.toISOString().split('T')[0];
          }
          const h = d.getHours();
          if (h >= 20) hasNightOwl = true;
          if (h < 7) hasEarlyBird = true;
        }
      }
    }

    return {
      totalSessions: data.length,
      practicedExercises: Array.from(exerciseSet),
      hasPerfectForm,
      hasNightOwl,
      hasEarlyBird,
      lastSessionDate,
    };
  } catch {
    return null;
  }
}

export async function upsertRemoteGamification(
  payload: RemoteGamificationState
): Promise<{ ok: boolean; tableMissing: boolean; error?: unknown }> {
  if (!isRealGamificationUser(payload.user_id)) {
    return { ok: false, tableMissing: false };
  }

  try {
    const { error } = await supabase.from('patient_gamification').upsert(
      {
        user_id: payload.user_id,
        points: Math.max(0, Math.round(payload.points)),
        streak_days: Math.max(0, Math.round(payload.streak_days)),
        last_session_date: payload.last_session_date || null,
        practiced_exercises: payload.practiced_exercises,
        achievements: payload.achievements,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' }
    );

    if (error) {
      return {
        ok: false,
        tableMissing: isMissingGamificationTableError(error),
        error,
      };
    }

    return { ok: true, tableMissing: false };
  } catch (err) {
    return { ok: false, tableMissing: false, error: err };
  }
}
