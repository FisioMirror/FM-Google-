import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { SkeletonCard } from '../components/ui/Skeleton';
import { SimpleCalendar } from '../components/ui/SimpleCalendar';
import { MedicalIcon } from '../components/ui/MedicalIcon';
import { useAuthStore } from '../stores/authStore';
import { supabase } from '../lib/supabase';
import { runAIJob } from '../lib/ai';
import { OnboardingGuide } from '../components/OnboardingGuide';
import { useToast } from '../components/ui/toastApi';
import { useGamification } from '../hooks/useGamification';
import { AchievementUnlockModal } from '../components/AchievementShowcase';
import { CollapsibleSection } from '../components/ui/CollapsibleSection';
import { PRIMARY_DEMO_PATIENT } from '../data/unifiedDemoData';
import { DEMO_FISIO_PROFILE } from '../data/demoProfiles';
import { isValidUUID } from '../lib/utils';
import { isDemoAccount } from '../lib/demoAuth';
import { notifyPainReported } from '../lib/notificationService';
import { logAuditEvent } from '../lib/auditService';
import { enqueueOfflineAction, getMeta, getSyncQueue, setMeta, type OfflineQueueItem } from '../lib/offlineDB';
import { isOfflineOrNetworkError, OFFLINE_SYNCED_EVENT } from '../lib/offlineSync';
import { BorderBeam } from '../components/ui/BorderBeam';
import { CardSpotlight } from '../components/ui/CardSpotlight';
import { PulsatingButton } from '../components/ui/PulsatingButton';
import { SparklesText } from '../components/ui/SparklesText';
import { MascotAnimation } from '../components/ui/MascotAnimation';
import { PatientRecoveryHub } from '../components/patient/PatientRecoveryHub';
import { VersiculoCard } from '../components/spiritual/VersiculoCard';
import {
  StreakFlameCounter,
  MobilityQuestCard,
  DailyHealthPointsWidget,
  LevelProgressRibbon,
  CheerReactionButton,
} from '../components/ui/GamificationSuite';
import { PainScaleInteractiveCard } from '../components/ui/ActivityCardsSuite';
import {
  ExerciseTimelineScrubber,
  CompactTelehealthBar,
} from '../components/ui/NavigationDocksSuite';
import { HarmonizedSurface } from '../components/ui/HarmonizedSurface';
import {
  Flame,
  CheckCircle2,
  Clock,
  Play,
  Sparkles,
  Activity,
  Bot,
  User,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { humanVoice, isHumanVoiceSpeaking, stopHumanVoice } from '../lib/humanVoice';
import { staggerContainer, staggerItem, springTactile } from '../lib/motionVariants';
import { useTranslation } from 'react-i18next';
import { buildCalibrationToArPath, lookupDefaultExerciseSpec } from '../data/exercisePresets';
import { currentLocale } from '../lib/format';

interface PatientKpi {
  streak: number;
  totalSessions: number;
  weeklyMinutes: number;
  isDemo: boolean;
}

const emptyKpi: PatientKpi = { streak: 0, totalSessions: 0, weeklyMinutes: 0, isDemo: false };

interface AssignedExercise {
  id: string;
  ejercicioId?: string;
  name: string;
  subtitle: string;
  icon: string;
  articulacion?: string;
  anguloObjetivo?: number;
  lado?: string;
  series?: number;
  repeticiones?: number;
}

interface WeekActivity {
  day: string;
  minutes: number;
}

interface EvolutionWeek {
  label: string;
  pct: number;
}

const weekDays = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];

export function PatientDashboard() {
  const { t, i18n } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const isDemo = isDemoAccount(user);
  const navigate = useNavigate();
  const [kpi, setKpi] = useState<PatientKpi>(emptyKpi);
  const [exercises, setExercises] = useState<AssignedExercise[]>([]);
  const [therapist, setTherapist] = useState<string | null>(null);
  const [weekActivity, setWeekActivity] = useState<WeekActivity[]>(weekDays.map((d) => ({ day: d, minutes: 0 })));
  const [allSessionDates, setAllSessionDates] = useState<Date[]>([]);
  const [loading, setLoading] = useState(true);
  const [evolution] = useState<EvolutionWeek[] | null>(null);
  const [recommendation, setRecommendation] = useState<string | null>(null);
  const [recGeneratedAt, setRecGeneratedAt] = useState<string | null>(null);
  const [recLoading, setRecLoading] = useState(false);
  const [isSpeakingCopilot, setIsSpeakingCopilot] = useState(false);
  const toast = useToast();

  // Registro de dolor: persiste una medición real en pain_reports (RLS: paciente = auth.uid())
  // o en almacenamiento local para cuentas demo.
  const [savingPain, setSavingPain] = useState(false);
  const [latestDemoPain, setLatestDemoPain] = useState<number>(() => {
    try {
      const raw = localStorage.getItem('fisiomirror_demo_pain_reports');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0]?.nivel === 'number') {
          return parsed[0].nivel;
        }
      }
    } catch {
      // ignorar error de lectura local
    }
    return 2;
  });

  const handlePainSubmit = async (pain: number) => {
    if (!user) {
      toast.error(t('pain.saveError'));
      return;
    }
    setSavingPain(true);
    try {
      if (isDemo || !isValidUUID(user.id)) {
        const entry = {
          id: `demo-pain-${Date.now()}`,
          paciente_id: user.id,
          nivel: pain,
          creado_en: new Date().toISOString(),
        };
        const raw = localStorage.getItem('fisiomirror_demo_pain_reports');
        const existing = raw ? JSON.parse(raw) : [];
        const updated = Array.isArray(existing) ? [entry, ...existing].slice(0, 50) : [entry];
        localStorage.setItem('fisiomirror_demo_pain_reports', JSON.stringify(updated));
        setLatestDemoPain(pain);
        window.dispatchEvent(new CustomEvent('fisiomirror:demo-pain-updated', { detail: entry }));

        if (pain > 0) {
          await notifyPainReported({
            therapistId: DEMO_FISIO_PROFILE.id,
            patientId: 'demo-patient-001',
            patientName: user.full_name || PRIMARY_DEMO_PATIENT.name,
            painLevel: pain,
          });
        }

        toast.success(t('pain.savedToast'));
        return;
      }

      const payload = {
        paciente_id: user.id,
        patientName: user.full_name || 'Paciente',
        nivel: pain,
      };

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await enqueueOfflineAction({ type: 'pain_report', payload });
        toast.info(
          t(
            'pain.savedOfflineToast',
            'Sin conexión: reporte guardado localmente y se enviará al recuperar la red.'
          )
        );
        return;
      }

      const { error } = await supabase.from('pain_reports').insert({ paciente_id: user.id, nivel: pain });
      if (error) {
        if (isOfflineOrNetworkError(error)) {
          await enqueueOfflineAction({ type: 'pain_report', payload });
          toast.info(
            t(
              'pain.savedOfflineToast',
              'Sin conexión: reporte guardado localmente y se enviará al recuperar la red.'
            )
          );
          return;
        }
        throw error;
      }

      if (pain > 0) {
        try {
          const { data: link } = await supabase
            .from('pacientes_terapeutas')
            .select('terapeuta_id')
            .eq('paciente_id', user.id)
            .maybeSingle();

          if (link?.terapeuta_id) {
            await notifyPainReported({
              therapistId: link.terapeuta_id,
              patientId: user.id,
              patientName: user.full_name || 'Paciente',
              painLevel: pain,
            });
          }
        } catch {
          // No bloquear el guardado del reporte si falla la notificación
        }
      }

      void logAuditEvent({
        action: 'PAIN_REPORT_CREATED',
        entityType: 'pain_reports',
        entityId: user.id,
        actorId: user.id,
        actorEmail: user.email,
        actorRole: 'paciente',
        severity: pain >= 7 ? 'warn' : 'info',
        metadata: { pain_level: pain },
      });

      toast.success(t('pain.savedToast'));
    } catch (err) {
      if (user?.id && isValidUUID(user.id) && isOfflineOrNetworkError(err)) {
        await enqueueOfflineAction({
          type: 'pain_report',
          payload: {
            paciente_id: user.id,
            patientName: user.full_name || 'Paciente',
            nivel: pain,
          },
        });
        toast.info(
          t(
            'pain.savedOfflineToast',
            'Sin conexión: reporte guardado localmente y se enviará al recuperar la red.'
          )
        );
        return;
      }
      console.error('pain_reports insert', err);
      toast.error(t('pain.saveError'));
    } finally {
      setSavingPain(false);
    }
  };
  const gamification = useGamification();

  // Mantiene los logros de racha sincronizados con las sesiones reales.
  useEffect(() => {
    if (kpi.streak > 0) gamification.recordStreak(kpi.streak);
  }, [kpi.streak, gamification.recordStreak]);

  // Reconstruye los logros de sesiones con el total real de la base.
  useEffect(() => {
    if (kpi.totalSessions > 0) gamification.syncSessionProgress(kpi.totalSessions);
  }, [kpi.totalSessions, gamification.syncSessionProgress]);

  const loadData = useCallback(async () => {
    if (!user?.id) return;
    setLoading(true);
    try {
      const isRealUser = isValidUUID(user.id);

      if (!isRealUser) {
        // Cargar sesiones demo desde local storage + datos de demostración
        const existingDemoRaw = localStorage.getItem('fisiomirror_demo_sessions');
        const localDemoSessions: Array<{ fecha: string; duracion_segundos?: number }> = existingDemoRaw ? JSON.parse(existingDemoRaw) : [];
        const combinedSessions = [...localDemoSessions, ...PRIMARY_DEMO_PATIENT.sessions];

        const streak = computeStreak(combinedSessions.map((s) => s.fecha));
        const allDates = combinedSessions.map((s) => new Date(s.fecha)).filter((d) => !isNaN(d.getTime()));
        setAllSessionDates(allDates);

        const dayMap = new Map<string, number>();
        for (let i = 6; i >= 0; i--) {
          const d = new Date(Date.now() - i * 86400000);
          const key = d.toISOString().split('T')[0];
          dayMap.set(key, 0);
        }

        const weekAgo = new Date(Date.now() - 7 * 86400000);
        const recent = combinedSessions.filter((s) => new Date(s.fecha) >= weekAgo);
        const weeklyMin = recent.reduce((sum, s) => sum + (s.duracion_segundos ?? 0), 0) / 60;

        recent.forEach((s) => {
          const key = new Date(s.fecha).toISOString().split('T')[0];
          if (dayMap.has(key)) dayMap.set(key, (dayMap.get(key) || 0) + (s.duracion_segundos ?? 0) / 60);
        });

        const activity: WeekActivity[] = [];
        const keys = Array.from(dayMap.keys());
        keys.forEach((k, idx) => {
          activity.push({ day: weekDays[idx], minutes: Math.round(dayMap.get(k) || 0) });
        });
        setWeekActivity(activity);

        setTherapist('Dr. Roberto Silva');
        setKpi({
          streak: Math.max(streak, 4),
          totalSessions: combinedSessions.length,
          weeklyMinutes: Math.round(weeklyMin) || 52,
          isDemo: true,
        });

        setExercises(
          PRIMARY_DEMO_PATIENT.exercises.map((ex) => ({
            id: ex.id,
            name: ex.ejercicio_nombre,
            subtitle: `${ex.series} series · ${ex.repeticiones} reps`,
            icon: 'self_improvement',
          }))
        );

        setLoading(false);
        return;
      }

      const { count: sessions, error: sessionsErr } = await supabase
        .from('sesiones_completadas')
        .select('*', { count: 'exact', head: true })
        .eq('paciente_id', user.id);

      const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
      const { data: recentSessions, error: recentErr } = await supabase
        .from('sesiones_completadas')
        .select('duracion_segundos, fecha')
        .eq('paciente_id', user.id)
        .gte('fecha', weekAgo);

      const pendingQueue = await getSyncQueue();
      const pendingAr = pendingQueue.filter(
        (item): item is Extract<OfflineQueueItem, { type: 'ar_session' }> =>
          item.type === 'ar_session' && item.payload.paciente_id === user.id
      );

      if ((sessionsErr || recentErr) && (typeof navigator !== 'undefined' && !navigator.onLine || isOfflineOrNetworkError(sessionsErr || recentErr))) {
        const cached = await getMeta<{
          kpi: PatientKpi;
          weekActivity: WeekActivity[];
          therapist: string | null;
          exercises: AssignedExercise[];
          allSessionDates: string[];
        }>(`patient_dashboard_${user.id}`);
        if (cached) {
          const pendingMin = Math.round(
            pendingAr.reduce((sum, item) => sum + (item.payload.duracion_segundos || 0), 0) / 60
          );
          setKpi({
            ...cached.kpi,
            totalSessions: cached.kpi.totalSessions + pendingAr.length,
            weeklyMinutes: cached.kpi.weeklyMinutes + pendingMin,
          });
          setWeekActivity(cached.weekActivity);
          setTherapist(cached.therapist);
          setExercises(cached.exercises);
          setAllSessionDates(
            [
              ...cached.allSessionDates,
              ...pendingAr.map((item) => item.createdAt),
            ]
              .map((d) => new Date(d))
              .filter((d) => !isNaN(d.getTime()))
          );
          return;
        }
      }

      const pendingRecentMin = pendingAr.reduce(
        (sum, item) => sum + (item.payload.duracion_segundos || 0),
        0
      );
      const weeklyMin =
        ((recentSessions?.reduce((sum, s) => sum + (s.duracion_segundos ?? 0), 0) ?? 0) +
          pendingRecentMin) /
          60 || 0;

      const { data: allSessions } = await supabase
        .from('sesiones_completadas')
        .select('fecha')
        .eq('paciente_id', user.id)
        .order('fecha', { ascending: false });

      const allDateStrings = [
        ...(allSessions?.map((s) => s.fecha) || []),
        ...pendingAr.map((item) => item.createdAt),
      ];
      const streak = computeStreak(allDateStrings);
      const parsedDates = allDateStrings.map((s) => new Date(s)).filter((d) => !isNaN(d.getTime()));
      setAllSessionDates(parsedDates);

      const dayMap = new Map<string, number>();
      for (let i = 6; i >= 0; i--) {
        const d = new Date(Date.now() - i * 86400000);
        const key = d.toISOString().split('T')[0];
        dayMap.set(key, 0);
      }
      recentSessions?.forEach((s) => {
        const key = new Date(s.fecha).toISOString().split('T')[0];
        if (dayMap.has(key)) dayMap.set(key, (dayMap.get(key) || 0) + (s.duracion_segundos ?? 0) / 60);
      });
      pendingAr.forEach((item) => {
        const key = new Date(item.createdAt).toISOString().split('T')[0];
        if (dayMap.has(key)) {
          dayMap.set(key, (dayMap.get(key) || 0) + (item.payload.duracion_segundos || 0) / 60);
        }
      });
      const activity: WeekActivity[] = [];
      const keys = Array.from(dayMap.keys());
      keys.forEach((k, idx) => {
        activity.push({ day: weekDays[idx], minutes: Math.round(dayMap.get(k) || 0) });
      });
      setWeekActivity(activity);

      const { data: patientExercises } = await supabase
        .from('patient_exercises')
        .select('id, ejercicio_id, ejercicio_nombre, series, repeticiones, ejercicio:exercises(articulacion, angulo_objetivo, lado)')
        .eq('paciente_id', user.id);

      const { data: therapistLink } = await supabase
        .from('pacientes_terapeutas')
        .select('terapeuta_id')
        .eq('paciente_id', user.id)
        .maybeSingle();

      let therapistName: string | null = null;
      if (therapistLink?.terapeuta_id) {
        const { data: therapistProfile } = await supabase
          .from('profiles')
          .select('full_name')
          .eq('id', therapistLink.terapeuta_id)
          .maybeSingle();
        therapistName = therapistProfile?.full_name ?? null;
      }
      setTherapist(therapistName);

      const nextKpi: PatientKpi = {
        streak,
        totalSessions: (sessions ?? 0) + pendingAr.length,
        weeklyMinutes: Math.round(weeklyMin),
        isDemo: false,
      };
      setKpi(nextKpi);

      let mappedExercises: AssignedExercise[] = [];
      if (patientExercises && patientExercises.length > 0) {
        mappedExercises = patientExercises.map((ex: any) => {
          const exMeta = Array.isArray(ex.ejercicio) ? ex.ejercicio[0] : ex.ejercicio;
          const fallbackSpec = lookupDefaultExerciseSpec(ex.ejercicio_nombre, ex.ejercicio_id);
          const articulacion = exMeta?.articulacion ?? fallbackSpec?.articulacion;
          const anguloObjetivo =
            typeof exMeta?.angulo_objetivo === 'number'
              ? exMeta.angulo_objetivo
              : fallbackSpec?.angulo_objetivo;
          const lado = exMeta?.lado ?? fallbackSpec?.lado;
          return {
            id: ex.id,
            ejercicioId: ex.ejercicio_id ?? undefined,
            name: ex.ejercicio_nombre || 'Ejercicio de Rehabilitación',
            subtitle: `${ex.series || 3} series · ${ex.repeticiones || 10} reps${
              typeof anguloObjetivo === 'number' ? ` · ${anguloObjetivo}°` : ''
            }`,
            icon: 'self_improvement',
            articulacion,
            anguloObjetivo,
            lado,
            series: ex.series || 3,
            repeticiones: ex.repeticiones || 10,
          };
        });
        setExercises(mappedExercises);
      }

      if (!sessionsErr && !recentErr) {
        void setMeta(`patient_dashboard_${user.id}`, {
          kpi: {
            streak,
            totalSessions: sessions ?? 0,
            weeklyMinutes: Math.round(
              (recentSessions?.reduce((sum, s) => sum + (s.duracion_segundos ?? 0), 0) ?? 0) / 60
            ),
            isDemo: false,
          },
          weekActivity: activity,
          therapist: therapistName,
          exercises: mappedExercises,
          allSessionDates: allSessions?.map((s) => s.fecha) || [],
        });
      }

      // Si no hay datos reales, mostrar estados vacíos honestos (solo para cuentas demo)
      const isEmpty = (sessions ?? 0) === 0 && weeklyMin === 0 && streak === 0;
      if (isEmpty && isDemo) {
        setKpi({
          streak: 4,
          totalSessions: PRIMARY_DEMO_PATIENT.sessionsCompleted,
          weeklyMinutes: 52,
          isDemo: true,
        });
        setWeekActivity([
          { day: 'L', minutes: 14 },
          { day: 'M', minutes: 12 },
          { day: 'X', minutes: 18 },
          { day: 'J', minutes: 0 },
          { day: 'V', minutes: 15 },
          { day: 'S', minutes: 12 },
          { day: 'D', minutes: 0 },
        ]);
        setExercises(
          PRIMARY_DEMO_PATIENT.exercises.map((ex) => {
            const spec = lookupDefaultExerciseSpec(ex.ejercicio_nombre, ex.ejercicio_id);
            return {
              id: ex.id,
              ejercicioId: ex.ejercicio_id,
              name: ex.ejercicio_nombre,
              subtitle: `${ex.series} series · ${ex.repeticiones} reps${
                spec ? ` · ${spec.angulo_objetivo}°` : ''
              }`,
              icon: 'self_improvement',
              articulacion: spec?.articulacion,
              anguloObjetivo: spec?.angulo_objetivo,
              lado: spec?.lado ?? 'bilateral',
              series: ex.series,
              repeticiones: ex.repeticiones,
            };
          })
        );
        setAllSessionDates(PRIMARY_DEMO_PATIENT.sessions.map((s) => new Date(s.fecha)));
      } else if (isEmpty && !isDemo) {
        setKpi({
          streak: 0,
          totalSessions: 0,
          weeklyMinutes: 0,
          isDemo: false,
        });
        setWeekActivity(weekDays.map((d) => ({ day: d, minutes: 0 })));
        setExercises([]);
        setAllSessionDates([]);
      }
    } catch {
      // Fallback
    } finally {
      setLoading(false);
    }
  }, [user, isDemo]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    const handleSynced = () => {
      void loadData();
    };
    window.addEventListener(OFFLINE_SYNCED_EVENT, handleSynced);
    return () => window.removeEventListener(OFFLINE_SYNCED_EVENT, handleSynced);
  }, [loadData]);


  const computeStreak = (dates: string[]) => {
    if (!dates || dates.length === 0) return 0;
    const uniqueDays = Array.from(new Set(dates.map((d) => d.split('T')[0]))).sort().reverse();
    let streak = 0;
    const today = new Date().toISOString().split('T')[0];
    const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0];

    if (uniqueDays[0] !== today && uniqueDays[0] !== yesterday) return 0;

    let checkDate = new Date(uniqueDays[0]);
    for (const d of uniqueDays) {
      const cur = new Date(d);
      const diff = Math.round((checkDate.getTime() - cur.getTime()) / 86400000);
      if (diff <= 1) {
        streak++;
        checkDate = cur;
      } else {
        break;
      }
    }
    return streak;
  };

  const maxMinutes = Math.max(...weekActivity.map((d) => d.minutes), 1);
  const hour = new Date().getHours();
  const greeting = hour < 12
    ? t('dashboard.greetingMorning', 'Buenos días')
    : hour < 19
    ? t('dashboard.greetingAfternoon', 'Buenas tardes')
    : t('dashboard.greetingEvening', 'Buenas noches');

  return (
    <div className="space-y-5 max-w-7xl mx-auto w-full pb-8">
      <OnboardingGuide />

      {/* Achievement Unlock Modal */}
      <AchievementUnlockModal
        achievement={gamification.newlyUnlocked}
        role="patient"
        onClose={gamification.dismissUnlock}
      />

      {/* Welcome Header */}
      <div className="relative">
        <div className="blob-teal w-40 h-40 -top-10 -left-10 opacity-60 pointer-events-none" />
        <div className="flex flex-wrap items-center gap-3 sm:gap-4 relative">
          <MascotAnimation type="greeting" size="md" />
          <div className="min-w-0 flex-1">
            <SparklesText
              sparklesCount={4}
              colors={{ first: '#0d9488', second: '#c1ff72' }}
              className="inline-block"
            >
              <h1 className="font-headline font-black text-3xl sm:text-4xl lg:text-5xl gradient-text-living tracking-tight leading-tight">
                {greeting}, {user?.full_name?.split(' ')[0] || 'Paciente'}
              </h1>
            </SparklesText>
            <p className="text-outline font-title-md text-title-md mt-1">
              {new Date().toLocaleDateString(i18n.language === 'en' ? 'en-US' : i18n.language === 'pt' ? 'pt-BR' : currentLocale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
            </p>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
            <CheerReactionButton />
          </div>
        </div>

        {/* Telehealth Status Bar */}
        <HarmonizedSurface variant="pastel-mint" className="mt-4 p-1 rounded-2xl">
          <CompactTelehealthBar
            therapistName={therapist || 'Dra. Ramos'}
            status="En línea · Fisioterapeuta asignada"
            onQuickCall={() => {
              window.location.href = 'tel:+34900123456';
            }}
            onQuickMessage={() => navigate('/ai-assistant')}
          />
        </HarmonizedSurface>
      </div>

      {/* Main KPI Row con acentos pastel clínicos */}
      <motion.div
        variants={staggerContainer}
        initial="hidden"
        animate="show"
        className="grid grid-cols-3 gap-2.5 sm:gap-4"
      >
        <motion.div
          variants={staggerItem}
          whileHover={{ y: -3, scale: 1.015, transition: springTactile }}
          className="h-full"
        >
          <CardSpotlight
            color="rgba(245, 158, 11, 0.16)"
            className="p-3.5 sm:p-5 rounded-2xl sm:rounded-3xl flex flex-col justify-between cursor-default shadow-sm hover:shadow-md transition-all h-full bg-gradient-to-br from-amber-50/75 via-surface/90 to-amber-50/30 dark:from-amber-950/25 dark:via-surface-container/80 dark:to-slate-900/90 border border-amber-200/50 dark:border-amber-500/25"
          >
            <div className="flex items-start justify-between mb-2">
              <div className="size-9 sm:size-11 rounded-xl sm:rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0 border border-amber-500/20">
                <Flame className="size-4 sm:size-5" />
              </div>
              <span className="text-[10px] sm:text-xs font-bold text-amber-700 dark:text-amber-300 uppercase tracking-wider hidden xs:inline">{t('dashboard.streak', 'Racha')}</span>
            </div>
            <div>
              <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider line-clamp-1 xs:hidden">{t('dashboard.streak', 'Racha')}</p>
              <p className="text-xl sm:text-2xl lg:text-3xl font-black text-slate-900 dark:text-slate-100 tabular-nums tracking-tight">
                {kpi.streak} <span className="text-[10px] sm:text-xs font-semibold text-slate-400">{t('common.days', 'días')}</span>
              </p>
            </div>
          </CardSpotlight>
        </motion.div>

        <motion.div
          variants={staggerItem}
          whileHover={{ y: -3, scale: 1.015, transition: springTactile }}
          className="h-full"
        >
          <CardSpotlight
            color="rgba(20, 184, 166, 0.16)"
            className="p-3.5 sm:p-5 rounded-2xl sm:rounded-3xl flex flex-col justify-between cursor-default shadow-sm hover:shadow-md transition-all h-full bg-gradient-to-br from-teal-50/80 via-surface/90 to-emerald-50/40 dark:from-teal-950/30 dark:via-surface-container/80 dark:to-slate-900/90 border border-teal-200/60 dark:border-teal-500/30"
          >
            <div className="flex items-start justify-between mb-2">
              <div className="size-9 sm:size-11 rounded-xl sm:rounded-2xl bg-teal-500/15 text-teal-600 dark:text-teal-400 flex items-center justify-center shrink-0 border border-teal-500/25">
                <CheckCircle2 className="size-4 sm:size-5" />
              </div>
              <span className="text-[10px] sm:text-xs font-bold text-teal-700 dark:text-teal-300 uppercase tracking-wider hidden xs:inline">{t('dashboard.totalSessions', 'Sesiones')}</span>
            </div>
            <div>
              <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider line-clamp-1 xs:hidden">{t('dashboard.totalSessions', 'Sesiones')}</p>
              <p className="text-xl sm:text-2xl lg:text-3xl font-black text-teal-700 dark:text-teal-300 tabular-nums tracking-tight">
                {kpi.totalSessions} <span className="text-[10px] sm:text-xs font-semibold text-slate-400">{t('common.all', 'total')}</span>
              </p>
            </div>
          </CardSpotlight>
        </motion.div>

        <motion.div
          variants={staggerItem}
          whileHover={{ y: -3, scale: 1.015, transition: springTactile }}
          className="h-full"
        >
          <CardSpotlight
            color="rgba(14, 165, 233, 0.16)"
            className="p-3.5 sm:p-5 rounded-2xl sm:rounded-3xl flex flex-col justify-between cursor-default shadow-sm hover:shadow-md transition-all h-full bg-gradient-to-br from-sky-50/75 via-surface/90 to-sky-50/40 dark:from-sky-950/25 dark:via-surface-container/80 dark:to-slate-900/90 border border-sky-200/60 dark:border-sky-500/30"
          >
            <div className="flex items-start justify-between mb-2">
              <div className="size-9 sm:size-11 rounded-xl sm:rounded-2xl bg-sky-500/15 text-sky-700 dark:text-sky-300 flex items-center justify-center shrink-0 border border-sky-500/25">
                <Clock className="size-4 sm:size-5" />
              </div>
              <span className="text-[10px] sm:text-xs font-bold text-sky-700 dark:text-sky-300 uppercase tracking-wider hidden xs:inline">{t('dashboard.totalMinutes', 'Minutos')}</span>
            </div>
            <div>
              <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider line-clamp-1 xs:hidden">{t('dashboard.totalMinutes', 'Minutos')}</p>
              <p className="text-xl sm:text-2xl lg:text-3xl font-black text-slate-900 dark:text-slate-100 tabular-nums tracking-tight">
                {kpi.weeklyMinutes} <span className="text-[10px] sm:text-xs font-semibold text-slate-400">{t('common.minutes', 'min')}</span>
              </p>
            </div>
          </CardSpotlight>
        </motion.div>
      </motion.div>

      {/* Palabra de Fortaleza & Fe (Reflexión Bíblica Contextual) */}
      <VersiculoCard
        categoriaInicial={kpi.streak >= 3 ? 'racha' : kpi.totalSessions > 0 ? 'fortaleza' : 'sanidad'}
      />

      {/* Patient Recovery & Wellness Hub */}
      <PatientRecoveryHub />

      {/* Gamificación Interactiva & Registro del Umbral de Dolor */}
      <div className="space-y-4">
        <LevelProgressRibbon
          currentLevel={gamification.currentLevel.level}
          levelTitle={gamification.currentLevel.title}
          subtitle="Fase de Recuperación Articular"
          currentXp={gamification.points}
          nextLevelXp={gamification.nextLevel ? gamification.nextLevel.minPoints : gamification.currentLevel.maxPoints}
          className="w-full"
        />

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-stretch">
          <div className="h-full">
            <StreakFlameCounter streakDays={kpi.streak} className="h-full" />
          </div>
          <div className="h-full">
            <MobilityQuestCard
              questTitle="Sesiones de esta semana"
              progressText={`${kpi.totalSessions} completadas en total`}
              xpReward={0}
              className="h-full"
            />
          </div>
          <div className="h-full">
            <DailyHealthPointsWidget points={kpi.streak * 100} className="h-full" />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
        {/* Left 2 Cols: Daily Routine, Assigned Exercises, Pain Scale & AI Physi */}
        <div className="lg:col-span-2 space-y-5">
          {/* Featured AR Session Card con fondo pastel menta/celeste clínico */}
          <div className="relative overflow-hidden rounded-3xl p-5 sm:p-6 bg-gradient-to-br from-teal-50/80 via-surface/95 to-sky-50/60 dark:from-teal-950/30 dark:via-surface-container/85 dark:to-sky-950/20 border border-teal-200/60 dark:border-teal-500/30 shadow-lg">
            <BorderBeam size={120} duration={8} colorFrom="#14b8a6" colorTo="#38bdf8" />
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6 relative z-10">
              <div className="space-y-2 max-w-md">
                <span className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider px-3 py-1 rounded-full bg-teal-500/15 text-teal-700 dark:text-teal-300 border border-teal-500/30">
                  <span className="w-1.5 h-1.5 rounded-full bg-teal-500 animate-pulse" />
                  Sesión Guiada AR
                </span>
                <h3 className="text-xl font-black text-slate-900 dark:text-white">{t('dashboard.todaySession', 'Rutina de Hoy')}</h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed font-medium">
                  {exercises.length > 0
                    ? `${exercises[0].name} con corrección de postura en tiempo real por visión computacional.`
                    : 'Inicia el seguimiento guiado con tu cámara para registrar ángulos articulares.'}
                </p>
              </div>

              <PulsatingButton
                onClick={() => {
                  const firstEx = exercises[0];
                  if (firstEx) {
                    navigate(
                      buildCalibrationToArPath({
                        ejercicio: firstEx.name,
                        articulacion: firstEx.articulacion,
                        angulo: firstEx.anguloObjetivo,
                        lado: firstEx.lado,
                        series: firstEx.series,
                        repeticiones: firstEx.repeticiones,
                        id: firstEx.ejercicioId,
                      })
                    );
                  } else {
                    navigate(buildCalibrationToArPath({ ejercicio: 'Sesión AR' }));
                  }
                }}
                variant="pulse"
                pulseColor="rgba(13, 148, 136, 0.6)"
                className="px-6 py-3.5 rounded-2xl text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-teal-700/25 shrink-0 bg-teal-600 hover:bg-teal-500"
              >
                <Play className="size-4 fill-current" />
                <span>{t('dashboard.startSession', 'Comenzar Sesión')}</span>
              </PulsatingButton>
            </div>
          </div>

          {/* Assigned Exercises List */}
          <CollapsibleSection title={t('patientDashboard.todayExercises', 'Mis Ejercicios Asignados')} icon="assignment" defaultOpen>
            <div className="flex justify-between items-center mb-3">
              <p className="text-xs text-on-surface-variant">{t('pdash.routineBy')}</p>
              <button
                onClick={() => navigate('/exercises')}
                className="text-xs font-bold text-teal-600 dark:text-teal-400 hover:underline"
              >
                Ver todos
              </button>
            </div>

            {/* Cronograma visual interactivo de la rutina */}
            <div className="mb-4">
              <ExerciseTimelineScrubber />
            </div>

            {loading ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <SkeletonCard key={i} />
                ))}
              </div>
            ) : exercises.length > 0 ? (
              <motion.div
                variants={staggerContainer}
                initial="hidden"
                animate="show"
                className="grid grid-cols-1 sm:grid-cols-2 gap-4"
              >
                {exercises.map((ex) => (
                  <motion.div
                    key={ex.id}
                    variants={staggerItem}
                    whileHover={{ y: -3, scale: 1.015, transition: springTactile }}
                    whileTap={{ scale: 0.98 }}
                    onClick={() =>
                      navigate(
                        buildCalibrationToArPath({
                          ejercicio: ex.name,
                          articulacion: ex.articulacion,
                          angulo: ex.anguloObjetivo,
                          lado: ex.lado,
                          series: ex.series,
                          repeticiones: ex.repeticiones,
                          id: ex.ejercicioId,
                        })
                      )
                    }
                    className="p-4 rounded-2xl bg-surface/80 dark:bg-surface-container-low/60 border border-outline/10 hover:border-teal-500/40 transition-all cursor-pointer flex items-center justify-between gap-3 group"
                  >
                    <div className="flex items-center gap-3">
                      <div className="size-10 rounded-xl bg-teal-500/10 text-teal-600 dark:text-teal-400 flex items-center justify-center">
                        <MedicalIcon name="exercise" size={20} />
                      </div>
                      <div>
                        <h4 className="text-sm font-bold text-on-surface group-hover:text-primary transition-colors truncate">
                          {ex.name}
                        </h4>
                        <p className="text-xs text-on-surface-variant">{ex.subtitle}</p>
                      </div>
                    </div>
                    <div className="size-8 rounded-full bg-surface-container flex items-center justify-center text-outline group-hover:bg-primary group-hover:text-white transition-colors shrink-0">
                      <Play className="size-3.5 fill-current" />
                    </div>
                  </motion.div>
                ))}
              </motion.div>
            ) : (
              <div className="p-8 text-center rounded-2xl bg-surface/40 border border-dashed border-outline/20">
                <MedicalIcon name="clipboard" size={40} className="mx-auto text-primary/40 mb-2" />
                <p className="text-xs text-on-surface-variant">
                  Tu fisioterapeuta configurará tus ejercicios personalizados en tu próxima consulta.
                </p>
              </div>
            )}
          </CollapsibleSection>

          {/* Row below Mis Ejercicios Asignados: Dolor + Physi IA balanced side-by-side */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
            <PainScaleInteractiveCard
              initialPain={isDemo ? latestDemoPain : 2}
              onSubmit={handlePainSubmit}
              submitting={savingPain}
              className="h-full"
            />

            {/* AI Physi Recommendation Card */}
            <div className="p-5 rounded-3xl bg-surface/80 dark:bg-surface-container-low/60 border border-outline/10 flex flex-col justify-between gap-3.5 h-full">
              <div className="space-y-3">
                <div className="flex items-center gap-2.5">
                  <div className="size-8 rounded-xl bg-teal-500/10 text-teal-600 flex items-center justify-center shrink-0">
                    <Bot className="size-4" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wider text-on-surface">{t('pdash.physi')}</h4>
                    <p className="text-[11px] text-outline">{t('pdash.physiSub')}</p>
                  </div>
                </div>

                <div className="p-3.5 rounded-2xl bg-surface-container/50 text-xs text-on-surface-variant leading-relaxed italic border border-outline/5">
                  {recommendation && recGeneratedAt && (
                    <div className="flex items-center gap-1.5 mb-1.5 not-italic text-2xs text-on-surface-variant/80">
                      <Sparkles className="size-3" />
                      <span className="font-bold uppercase tracking-wider">{t('patientDashboard.aiGenerated', 'Generado por IA')}</span>
                      <span className="tabular-nums">· {new Date(recGeneratedAt).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' })}</span>
                    </div>
                  )}
                  {recLoading ? (
                    <span className="flex items-center gap-2">
                      <Activity className="size-3.5 animate-spin text-primary" /> Analizando tu progreso biomecánico...
                    </span>
                  ) : recommendation ? (
                    recommendation
                  ) : (
                    kpi.streak >= 3
                      ? `¡Excelente trabajo! Llevas ${kpi.streak} días consecutivos. Tu adherencia al tratamiento reduce el tiempo de recuperación.`
                      : 'Completa al menos una sesión hoy para mantener la movilidad articular y evitar rigidez.'
                  )}
                </div>
              </div>

              <div className="flex gap-2 items-center pt-1">
                <button
                  onClick={() => {
                    if (isSpeakingCopilot || isHumanVoiceSpeaking()) {
                      stopHumanVoice();
                      setIsSpeakingCopilot(false);
                    } else {
                      const textToSpeak =
                        recommendation ||
                        (kpi.streak >= 3
                          ? `¡Excelente trabajo! Llevas ${kpi.streak} días consecutivos. Tu adherencia al tratamiento reduce el tiempo de recuperación.`
                          : 'Completa al menos una sesión hoy para mantener la movilidad articular y evitar rigidez.');
                      setIsSpeakingCopilot(true);
                      humanVoice.speak(textToSpeak, {
                        onEnd: () => setIsSpeakingCopilot(false),
                        onError: () => setIsSpeakingCopilot(false),
                      });
                    }
                  }}
                  className={`py-2 px-3 rounded-xl border text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                    isSpeakingCopilot
                      ? 'bg-teal-500 text-white shadow-xs animate-pulse border-teal-400'
                      : 'bg-teal-500/10 hover:bg-teal-500/20 text-teal-700 dark:text-teal-300 border-teal-500/20'
                  }`}
                  title={t('pdash.listen')}
                >
                  {isSpeakingCopilot ? <VolumeX className="size-3.5" /> : <Volume2 className="size-3.5" />}
                  <span>{isSpeakingCopilot ? 'Detener voz' : 'Escuchar consejo'}</span>
                </button>

                <button
                  onClick={async () => {
                    if (!recommendation && !recLoading) {
                      setRecLoading(true);
                      try {
                        const result = await runAIJob('insights', {
                          userPrompt: `Genera un consejo clínico breve y motivador para un paciente con ${kpi.totalSessions} sesiones y ${kpi.streak} días de racha. Máximo 2 frases. Responde en español.`,
                        });
                        if (result.success && result.result) {
                          setRecommendation(result.result);
                          setRecGeneratedAt(new Date().toISOString());
                          toast.success('Consejo clínico actualizado');
                        }
                      } catch {
                        toast.error('No se pudo conectar con Physi');
                      } finally {
                        setRecLoading(false);
                      }
                    } else {
                      navigate('/calibration');
                    }
                  }}
                  disabled={recLoading}
                  className="flex-1 py-2 rounded-xl bg-primary/10 hover:bg-primary/20 text-primary text-xs font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Sparkles className="size-3.5" />
                  <span>{recommendation ? 'Iniciar sesión' : 'Consultar'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Right Col: Weekly Progress */}
        <div className="space-y-5">
          {/* Activity Graph */}
          <CollapsibleSection title={t('pdash.weekly')} icon="trending_up" defaultOpen>
            <SimpleCalendar markedDates={allSessionDates} />

            <div className="p-4 rounded-2xl bg-surface/80 dark:bg-surface-container-low/60 border border-outline/10 mt-3">
              <div className="flex justify-between items-center text-xs mb-2 text-on-surface-variant">
                <span className="font-semibold">{t('pdash.dailyMin')}</span>
                <span>{t('pdash.goal')}</span>
              </div>
              <div className="h-28 flex items-end justify-between gap-2 pt-3">
                {weekActivity.map((d, i) => (
                  <div key={i} className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end">
                    <motion.div
                      initial={{ height: 0 }}
                      animate={{ height: `${Math.max((d.minutes / maxMinutes) * 100, 8)}%` }}
                      transition={{ delay: i * 0.05, duration: 0.5 }}
                      className={`w-full rounded-t-lg transition-all ${
                        d.minutes > 0
                          ? 'bg-gradient-to-t from-teal-600 to-teal-400 shadow-xs'
                          : 'bg-surface-container-highest/60'
                      }`}
                    />
                    <span className="text-[10px] font-bold text-outline uppercase">{d.day}</span>
                  </div>
                ))}
              </div>
            </div>

            {evolution && (
              <div className="p-4 rounded-2xl bg-surface/80 dark:bg-surface-container-low/60 border border-outline/10 mt-3 space-y-2">
                <div className="flex justify-between items-center text-xs text-on-surface-variant mb-1">
                  <span className="font-semibold">{t('pdash.rom')}</span>
                  <span className="font-bold text-teal-600 dark:text-teal-400">
                    +{evolution[evolution.length - 1].pct - evolution[0].pct}% global
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-2 text-center">
                  {evolution.map((w, idx) => (
                    <div key={idx} className="space-y-1">
                      <div className="h-1.5 w-full bg-surface-container-highest rounded-full overflow-hidden">
                        <div className="h-full bg-teal-500 rounded-full" style={{ width: `${w.pct}%` }} />
                      </div>
                      <span className="text-[10px] text-outline block">{w.label}</span>
                      <span className="text-xs font-bold text-on-surface block">{w.pct}%</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {therapist && (
              <div className="p-3.5 rounded-2xl bg-teal-500/5 border border-teal-500/15 flex items-center gap-3 mt-3">
                <div className="size-10 rounded-xl bg-teal-500/10 text-teal-600 flex items-center justify-center font-bold">
                  <User className="size-5" />
                </div>
                <div>
                  <p className="text-[10px] uppercase font-bold text-outline">{t('pdash.physio')}</p>
                  <p className="text-xs font-bold text-on-surface">{therapist}</p>
                </div>
              </div>
            )}
          </CollapsibleSection>
        </div>
      </div>

    </div>
  );
}

export default PatientDashboard;
