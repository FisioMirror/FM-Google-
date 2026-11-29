import { useState, useEffect, useCallback, useRef } from 'react';
import { celebrateAchievement } from '../lib/confetti';
import { useAuthStore } from '../stores/authStore';
import {
  deriveGamificationFromSessions,
  fetchRemoteGamification,
  isRealGamificationUser,
  upsertRemoteGamification,
  type StoredAchievementProgress,
} from '../lib/gamificationService';
import { enqueueOfflineAction } from '../lib/offlineDB';
import { isOfflineOrNetworkError } from '../lib/offlineSync';
import { createNotification } from '../lib/notificationService';

export type AchievementTier = 'bronce' | 'plata' | 'oro' | 'diamante';

export interface Achievement {
  id: string;
  title: string;
  description: string;
  tier: AchievementTier;
  icon: string;
  unlocked: boolean;
  unlockedAt: string | null;
  progress: number;
  maxProgress: number;
  versiculo?: { cita: string; texto: string };
}

export interface PlayerLevel {
  level: number;
  title: string;
  minPoints: number;
  maxPoints: number;
  badgeColor: string;
}

export const PLAYER_LEVELS: PlayerLevel[] = [
  { level: 1, title: 'Novato del Movimiento', minPoints: 0, maxPoints: 150, badgeColor: '#3a5f94' },
  { level: 2, title: 'Explorador Cinético', minPoints: 150, maxPoints: 400, badgeColor: '#21b5af' },
  { level: 3, title: 'Guerrero Constante', minPoints: 400, maxPoints: 800, badgeColor: '#E2725B' },
  { level: 4, title: 'Atleta en Recuperación', minPoints: 800, maxPoints: 1500, badgeColor: '#15803d' },
  { level: 5, title: 'Maestro Biomecánico', minPoints: 1500, maxPoints: 3000, badgeColor: '#d97706' },
];

const STORAGE_KEY = 'fisiomirror-achievements';
const ONBOARDING_KEY = 'fisiomirror-onboarding-done';
const POINTS_KEY = 'fisiomirror-fisiocoins';
const PENDING_KEY = 'fisiomirror-pending-achievement';
const PRACTICED_KEY = 'fisiomirror-practiced-exercises';
const LAST_SESSION_KEY = 'fisiomirror-last-session-date';
const STREAK_KEY = 'fisiomirror-streak-days';
const SESSION_ACHIEVEMENTS = new Set(['first_session', 'three_sessions', 'five_sessions', 'ten_sessions']);

function scopedKey(base: string, userId?: string | null): string {
  if (isRealGamificationUser(userId)) {
    return `${base}-${userId}`;
  }
  return base;
}

const TIER_META: Record<AchievementTier, { color: string; glow: string; label: string }> = {
  bronce: { color: '#CD7F32', glow: 'rgba(205,127,50,0.5)', label: 'Bronce' },
  plata: { color: '#C0C0C0', glow: 'rgba(192,192,192,0.5)', label: 'Plata' },
  oro: { color: '#FFD700', glow: 'rgba(255,215,0,0.5)', label: 'Oro' },
  diamante: { color: '#67E8F9', glow: 'rgba(103,232,249,0.5)', label: 'Diamante' },
};

export function getTierMeta(tier: AchievementTier) {
  return TIER_META[tier];
}

const DEFAULT_ACHIEVEMENTS: Achievement[] = [
  { id: 'first_session', title: 'Primer Paso', description: 'Completa tu primera sesión de rehabilitación', tier: 'bronce', icon: 'directions_walk', unlocked: false, unlockedAt: null, progress: 0, maxProgress: 1, versiculo: { cita: 'Salmos 139:14', texto: 'Te alabaré; porque formidables, maravillosas son tus obras.' } },
  { id: 'three_sessions', title: 'Constancia', description: 'Completa 3 sesiones de rehabilitación', tier: 'plata', icon: 'repeat', unlocked: false, unlockedAt: null, progress: 0, maxProgress: 3, versiculo: { cita: 'Gálatas 6:9', texto: 'No nos cansemos, pues, de hacer el bien; porque a su tiempo segaremos, si no desmayamos.' } },
  { id: 'five_sessions', title: 'Dedicación', description: 'Completa 5 sesiones de rehabilitación', tier: 'oro', icon: 'self_improvement', unlocked: false, unlockedAt: null, progress: 0, maxProgress: 5, versiculo: { cita: 'Proverbios 16:3', texto: 'Encomienda a Jehová tus obras, y tus pensamientos serán afirmados.' } },
  { id: 'ten_sessions', title: 'Guerrero de la Recuperación', description: 'Completa 10 sesiones de rehabilitación', tier: 'diamante', icon: 'emoji_events', unlocked: false, unlockedAt: null, progress: 0, maxProgress: 10, versiculo: { cita: 'Isaías 40:31', texto: 'Los que esperan a Jehová tendrán nuevas fuerzas; levantarán alas como las águilas; correrán, y no se cansarán.' } },
  { id: 'streak_3', title: 'Racha de 3 Días', description: 'Practica 3 días seguidos sin interrupciones', tier: 'bronce', icon: 'local_fire_department', unlocked: false, unlockedAt: null, progress: 0, maxProgress: 3, versiculo: { cita: 'Josué 1:9', texto: 'Esfuérzate y sé valiente; no temas ni desmayes, porque Jehová tu Dios estará contigo.' } },
  { id: 'streak_7', title: 'Racha de 7 Días', description: 'Practica 7 días seguidos sin interrupciones', tier: 'oro', icon: 'whatshot', unlocked: false, unlockedAt: null, progress: 0, maxProgress: 7, versiculo: { cita: 'Deuteronomio 31:6', texto: 'Esforzaos y cobrad ánimo; no temáis, porque Jehová tu Dios es el que va contigo.' } },
  { id: 'perfect_form', title: 'Forma Perfecta', description: 'Alcanza el rango óptimo en un ejercicio', tier: 'plata', icon: 'verified', unlocked: false, unlockedAt: null, progress: 0, maxProgress: 1, versiculo: { cita: 'Filipenses 4:13', texto: 'Todo lo puedo en Cristo que me fortalece.' } },
  { id: 'night_owl', title: 'Lechuza Nocturna', description: 'Completa una sesión después de las 8 PM', tier: 'bronce', icon: 'nights_stay', unlocked: false, unlockedAt: null, progress: 0, maxProgress: 1, versiculo: { cita: 'Salmos 4:8', texto: 'En paz me acostaré, y asimismo dormiré; porque solo tú, Jehová, me haces vivir confiado.' } },
  { id: 'early_bird', title: 'Madrugador', description: 'Completa una sesión antes de las 7 AM', tier: 'bronce', icon: 'wb_sunny', unlocked: false, unlockedAt: null, progress: 0, maxProgress: 1, versiculo: { cita: 'Salmos 143:8', texto: 'Hazme oír por la mañana tu misericordia, porque en ti he confiado.' } },
  { id: 'all_exercises', title: 'Explorador', description: 'Practica 5 ejercicios distintos al menos una vez', tier: 'oro', icon: 'explore', unlocked: false, unlockedAt: null, progress: 0, maxProgress: 5, versiculo: { cita: 'Colosenses 3:23', texto: 'Y todo lo que hagáis, hacedlo de corazón, como para el Señor.' } },
];

function mergeAchievementsList(
  baseList: Achievement[],
  incoming: StoredAchievementProgress[]
): Achievement[] {
  return baseList.map((def) => {
    const found = incoming.find((s) => s.id === def.id);
    if (!found) return def;
    const progress = Math.min(def.maxProgress, Math.max(found.progress || 0, def.progress));
    const unlocked = Boolean(def.unlocked || found.unlocked || progress >= def.maxProgress);
    return {
      ...def,
      progress: unlocked ? def.maxProgress : progress,
      unlocked,
      unlockedAt: def.unlockedAt || found.unlockedAt || (unlocked ? new Date().toISOString() : null),
    };
  });
}

function loadAchievements(userId?: string | null): Achievement[] {
  try {
    const raw = localStorage.getItem(scopedKey(STORAGE_KEY, userId));
    if (!raw) return DEFAULT_ACHIEVEMENTS;
    const stored = JSON.parse(raw) as StoredAchievementProgress[];
    return mergeAchievementsList(DEFAULT_ACHIEVEMENTS, stored);
  } catch {
    return DEFAULT_ACHIEVEMENTS;
  }
}

function saveAchievements(achievements: Achievement[], userId?: string | null) {
  try {
    localStorage.setItem(scopedKey(STORAGE_KEY, userId), JSON.stringify(achievements));
  } catch {
    // ignore
  }
}

export function hasCompletedOnboarding(): boolean {
  return localStorage.getItem(ONBOARDING_KEY) === 'true';
}

export function markOnboardingComplete() {
  localStorage.setItem(ONBOARDING_KEY, 'true');
}

function loadPendingIds(userId?: string | null): string[] {
  try {
    const raw = localStorage.getItem(scopedKey(PENDING_KEY, userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === 'string');
    return [raw];
  } catch {
    return [];
  }
}

function savePendingIds(ids: string[], userId?: string | null) {
  try {
    const key = scopedKey(PENDING_KEY, userId);
    if (ids.length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    // ignore
  }
}

function loadPoints(userId?: string | null): number {
  try {
    const raw = localStorage.getItem(scopedKey(POINTS_KEY, userId));
    if (!raw) return 120;
    const val = parseInt(raw, 10);
    return Number.isNaN(val) ? 120 : val;
  } catch {
    return 120;
  }
}

function savePoints(pts: number, userId?: string | null) {
  try {
    localStorage.setItem(scopedKey(POINTS_KEY, userId), String(pts));
  } catch {
    // ignore
  }
}

function loadPracticedExercises(userId?: string | null): string[] {
  try {
    const raw = localStorage.getItem(scopedKey(PRACTICED_KEY, userId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function savePracticedExercises(list: string[], userId?: string | null) {
  try {
    localStorage.setItem(scopedKey(PRACTICED_KEY, userId), JSON.stringify(list));
  } catch {
    // ignore
  }
}

export function useGamification() {
  const user = useAuthStore((s) => s.user);
  const userId = user?.id || null;
  const isRealUser = isRealGamificationUser(userId);

  const [points, setPoints] = useState<number>(() => loadPoints(userId));
  const [achievements, setAchievements] = useState<Achievement[]>(() => loadAchievements(userId));
  const [pendingIds, setPendingIds] = useState<string[]>(() => loadPendingIds(userId));
  const [streakDays, setStreakDays] = useState<number>(() => {
    const raw = localStorage.getItem(scopedKey(STREAK_KEY, userId));
    return raw ? parseInt(raw, 10) || 0 : 0;
  });

  const newlyUnlocked = achievements.find((a) => a.id === pendingIds[0] && a.unlocked) ?? null;
  const prevUnlockedRef = useRef<Set<string>>(new Set(achievements.filter((a) => a.unlocked).map((a) => a.id)));
  const hydratedUserRef = useRef<string | null>(null);
  const remoteTableMissingRef = useRef(false);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Re-cargar cuando cambia el usuario autenticado + hidratar desde Supabase (patient_gamification + sesiones_completadas)
  useEffect(() => {
    const localPts = loadPoints(userId);
    const localAch = loadAchievements(userId);
    const localPending = loadPendingIds(userId);
    const localStreak = parseInt(localStorage.getItem(scopedKey(STREAK_KEY, userId)) || '0', 10) || 0;

    setPoints(localPts);
    setAchievements(localAch);
    setPendingIds(localPending);
    setStreakDays(localStreak);
    prevUnlockedRef.current = new Set(localAch.filter((a) => a.unlocked).map((a) => a.id));

    if (!isRealUser || !userId || hydratedUserRef.current === userId) {
      return;
    }

    hydratedUserRef.current = userId;
    let cancelled = false;

    void (async () => {
      const [{ data: remote, tableMissing }, sessionSummary] = await Promise.all([
        fetchRemoteGamification(userId),
        deriveGamificationFromSessions(userId),
      ]);

      if (cancelled) return;
      remoteTableMissingRef.current = tableMissing;

      const localPracticed = loadPracticedExercises(userId);
      const mergedPracticed = Array.from(
        new Set([
          ...localPracticed,
          ...(remote?.practiced_exercises || []),
          ...(sessionSummary?.practicedExercises || []),
        ])
      );
      savePracticedExercises(mergedPracticed, userId);

      const mergedStreak = Math.max(localStreak, remote?.streak_days || 0);
      setStreakDays(mergedStreak);
      localStorage.setItem(scopedKey(STREAK_KEY, userId), String(mergedStreak));

      if (remote?.last_session_date) {
        localStorage.setItem(scopedKey(LAST_SESSION_KEY, userId), remote.last_session_date);
      } else if (sessionSummary?.lastSessionDate) {
        localStorage.setItem(scopedKey(LAST_SESSION_KEY, userId), sessionSummary.lastSessionDate);
      }

      const mergedPoints = Math.max(
        localPts,
        remote?.points ?? 120,
        120 + (sessionSummary?.totalSessions || 0) * 50
      );
      setPoints(mergedPoints);
      savePoints(mergedPoints, userId);

      setAchievements((prev) => {
        let next = remote?.achievements?.length
          ? mergeAchievementsList(prev, remote.achievements)
          : prev;

        if (sessionSummary) {
          const nowIso = new Date().toISOString();
          next = next.map((ach) => {
            if (SESSION_ACHIEVEMENTS.has(ach.id)) {
              const p = Math.min(ach.maxProgress, Math.max(ach.progress, sessionSummary.totalSessions));
              const unlocked = ach.unlocked || p >= ach.maxProgress;
              return {
                ...ach,
                progress: unlocked ? ach.maxProgress : p,
                unlocked,
                unlockedAt: ach.unlockedAt || (unlocked ? nowIso : null),
              };
            }
            if (ach.id === 'perfect_form' && sessionSummary.hasPerfectForm && !ach.unlocked) {
              return { ...ach, progress: 1, unlocked: true, unlockedAt: nowIso };
            }
            if (ach.id === 'night_owl' && sessionSummary.hasNightOwl && !ach.unlocked) {
              return { ...ach, progress: 1, unlocked: true, unlockedAt: nowIso };
            }
            if (ach.id === 'early_bird' && sessionSummary.hasEarlyBird && !ach.unlocked) {
              return { ...ach, progress: 1, unlocked: true, unlockedAt: nowIso };
            }
            if (ach.id === 'all_exercises' && mergedPracticed.length > 0) {
              const p = Math.min(ach.maxProgress, Math.max(ach.progress, mergedPracticed.length));
              const unlocked = ach.unlocked || p >= ach.maxProgress;
              return {
                ...ach,
                progress: unlocked ? ach.maxProgress : p,
                unlocked,
                unlockedAt: ach.unlockedAt || (unlocked ? nowIso : null),
              };
            }
            return ach;
          });
        }

        // Prevent celebration flood on historical sync
        prevUnlockedRef.current = new Set(next.filter((a) => a.unlocked).map((a) => a.id));
        saveAchievements(next, userId);
        return next;
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [userId, isRealUser]);

  // Persistir puntos localmente
  useEffect(() => {
    savePoints(points, userId);
  }, [points, userId]);

  // Sincronización debounced hacia Supabase (patient_gamification) con cola offline
  useEffect(() => {
    if (!isRealUser || !userId || remoteTableMissingRef.current) return;

    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
    }

    syncTimerRef.current = setTimeout(() => {
      const payload = {
        user_id: userId,
        points,
        streak_days: streakDays,
        last_session_date: localStorage.getItem(scopedKey(LAST_SESSION_KEY, userId)) || null,
        practiced_exercises: loadPracticedExercises(userId),
        achievements: achievements.map((a) => ({
          id: a.id,
          unlocked: a.unlocked,
          unlockedAt: a.unlockedAt,
          progress: a.progress,
        })),
      };

      void (async () => {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          await enqueueOfflineAction({ type: 'gamification_sync', payload });
          return;
        }
        const res = await upsertRemoteGamification(payload);
        if (res.tableMissing) {
          remoteTableMissingRef.current = true;
          return;
        }
        if (!res.ok && isOfflineOrNetworkError(res.error)) {
          await enqueueOfflineAction({ type: 'gamification_sync', payload });
        }
      })();
    }, 650);

    return () => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    };
  }, [achievements, points, streakDays, userId, isRealUser]);

  const addPoints = useCallback((amount: number) => {
    setPoints((prev) => {
      const next = Math.max(0, prev + amount);
      savePoints(next, userId);
      return next;
    });
  }, [userId]);

  const currentLevel = (() => {
    for (let i = PLAYER_LEVELS.length - 1; i >= 0; i--) {
      if (points >= PLAYER_LEVELS[i].minPoints) {
        return PLAYER_LEVELS[i];
      }
    }
    return PLAYER_LEVELS[0];
  })();

  const nextLevel = PLAYER_LEVELS.find((l) => l.level === currentLevel.level + 1) || null;
  const levelProgressPercent = nextLevel
    ? Math.min(100, Math.max(0, Math.round(((points - currentLevel.minPoints) / (nextLevel.minPoints - currentLevel.minPoints)) * 100)))
    : 100;

  useEffect(() => {
    saveAchievements(achievements, userId);
    const currentUnlocked = new Set(achievements.filter((a) => a.unlocked).map((a) => a.id));
    const newly = achievements.filter((a) => a.unlocked && !prevUnlockedRef.current.has(a.id));

    if (newly.length > 0) {
      const tieredFamilies = [
        ['first_session', 'three_sessions', 'five_sessions', 'ten_sessions'],
        ['streak_3', 'streak_7'],
      ];

      const filteredForModal = newly.filter((ach) => {
        for (const family of tieredFamilies) {
          if (family.includes(ach.id)) {
            const unlockedInFamily = family.filter((id) => newly.some((n) => n.id === id));
            const highestId = unlockedInFamily[unlockedInFamily.length - 1];
            return ach.id === highestId;
          }
        }
        return true;
      });

      setPendingIds((prev) => {
        const merged = [...prev, ...filteredForModal.map((a) => a.id).filter((id) => !prev.includes(id))];
        savePendingIds(merged, userId);
        return merged;
      });

      addPoints(100 * newly.length);
      celebrateAchievement();

      // Notificación real persistida para el usuario cuando desbloquea medallas reales
      if (userId) {
        const topBadge = filteredForModal[0] || newly[0];
        if (topBadge) {
          void createNotification({
            userId,
            type: 'logro',
            title: `¡Logro desbloqueado: ${topBadge.title}!`,
            message: `${topBadge.description} (+${100 * newly.length} FisioCoins)`,
            link: '/stats',
          });
        }
      }
    }
    prevUnlockedRef.current = currentUnlocked;
  }, [achievements, addPoints, userId]);

  useEffect(() => {
    setPendingIds((prev) => {
      const next = prev.filter((id) => achievements.some((a) => a.id === id && a.unlocked));
      if (next.length === prev.length) return prev;
      savePendingIds(next, userId);
      return next;
    });
  }, [achievements, userId]);

  const recordSession = useCallback((options?: { quality?: number; exerciseName?: string; at?: Date }) => {
    const now = options?.at ?? new Date();
    const today = now.toISOString().split('T')[0];
    const lastKey = scopedKey(LAST_SESSION_KEY, userId);
    const lastSessionDate = localStorage.getItem(lastKey);
    if (lastSessionDate !== today) {
      localStorage.setItem(lastKey, today);
      addPoints(50);
    }

    let practicedCount = 0;
    if (options?.exerciseName) {
      const names = loadPracticedExercises(userId);
      if (!names.includes(options.exerciseName)) {
        names.push(options.exerciseName);
        savePracticedExercises(names, userId);
      }
      practicedCount = names.length;
    }

    const hour = now.getHours();
    const quality = options?.quality ?? 0;

    setAchievements((prev) => {
      const updated = [...prev];

      updated.forEach((ach, idx) => {
        if (ach.unlocked) return;

        if (SESSION_ACHIEVEMENTS.has(ach.id)) {
          const newProgress = ach.progress + 1;
          updated[idx] = newProgress >= ach.maxProgress
            ? { ...ach, progress: ach.maxProgress, unlocked: true, unlockedAt: new Date().toISOString() }
            : { ...ach, progress: newProgress };
          return;
        }

        if (ach.id === 'night_owl' && hour >= 20) {
          updated[idx] = { ...ach, progress: ach.maxProgress, unlocked: true, unlockedAt: new Date().toISOString() };
          return;
        }

        if (ach.id === 'early_bird' && hour < 7) {
          updated[idx] = { ...ach, progress: ach.maxProgress, unlocked: true, unlockedAt: new Date().toISOString() };
          return;
        }

        if (ach.id === 'perfect_form' && quality >= 90) {
          updated[idx] = { ...ach, progress: ach.maxProgress, unlocked: true, unlockedAt: new Date().toISOString() };
          return;
        }

        if (ach.id === 'all_exercises' && practicedCount > 0) {
          updated[idx] = practicedCount >= ach.maxProgress
            ? { ...ach, progress: ach.maxProgress, unlocked: true, unlockedAt: new Date().toISOString() }
            : { ...ach, progress: practicedCount };
        }
      });

      return updated;
    });
  }, [addPoints, userId]);

  const recordStreak = useCallback((days: number) => {
    setStreakDays((prev) => {
      const next = Math.max(prev, days);
      localStorage.setItem(scopedKey(STREAK_KEY, userId), String(next));
      return next;
    });

    setAchievements((prev) => {
      const updated = [...prev];
      updated.forEach((ach, idx) => {
        if (ach.unlocked || !ach.id.startsWith('streak_')) return;
        const target = ach.id === 'streak_3' ? 3 : 7;
        if (days >= target) {
          updated[idx] = { ...ach, progress: ach.maxProgress, unlocked: true, unlockedAt: new Date().toISOString() };
        } else {
          updated[idx] = { ...ach, progress: Math.max(ach.progress, Math.min(days, ach.maxProgress)) };
        }
      });
      return updated;
    });
  }, [userId]);

  const syncSessionProgress = useCallback((total: number) => {
    if (!Number.isFinite(total) || total <= 0) return;
    setAchievements((prev) => {
      const updated = [...prev];
      updated.forEach((ach, idx) => {
        if (ach.unlocked || !SESSION_ACHIEVEMENTS.has(ach.id)) return;
        const progress = Math.max(ach.progress, Math.min(total, ach.maxProgress));
        if (total >= ach.maxProgress) {
          updated[idx] = { ...ach, progress: ach.maxProgress, unlocked: true, unlockedAt: new Date().toISOString() };
        } else {
          updated[idx] = { ...ach, progress };
        }
      });
      return updated;
    });
  }, []);

  const unlockSpecial = useCallback((achievementId: string) => {
    if (achievements.find((a) => a.id === achievementId)?.unlocked) return;
    addPoints(75);
    setAchievements((prev) => {
      const idx = prev.findIndex((a) => a.id === achievementId);
      if (idx === -1 || prev[idx].unlocked) return prev;
      const updated = [...prev];
      updated[idx] = { ...updated[idx], unlocked: true, progress: updated[idx].maxProgress, unlockedAt: new Date().toISOString() };
      return updated;
    });
  }, [achievements, addPoints]);

  const dismissUnlock = useCallback(() => {
    setPendingIds((prev) => {
      const next = prev.slice(1);
      savePendingIds(next, userId);
      return next;
    });
  }, [userId]);

  const unlockedCount = achievements.filter((a) => a.unlocked).length;
  const totalProgress = achievements.reduce((sum, a) => sum + (a.unlocked ? 1 : a.progress / a.maxProgress), 0) / achievements.length;

  return {
    achievements,
    newlyUnlocked,
    dismissUnlock,
    recordSession,
    recordStreak,
    syncSessionProgress,
    unlockSpecial,
    unlockedCount,
    totalProgress,
    points,
    addPoints,
    currentLevel,
    nextLevel,
    levelProgressPercent,
    streakDays,
  };
}
