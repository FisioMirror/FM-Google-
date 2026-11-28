import { useCallback, useEffect, useState, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { SkeletonList } from '../components/ui/Skeleton';
import { EmptyState } from '../components/ui/EmptyState';
import { useAuthStore } from '../stores/authStore';
import { supabase } from '../lib/supabase';
import { cn } from '../lib/utils';
import { UNIFIED_DEMO_PATIENTS } from '../data/unifiedDemoData';
import { useToast } from '../components/ui/toastApi';
import { EmailFeatureModal } from '../components/ui/EmailFeatureModal';
import { SpotlightCard } from '../components/ui/SpotlightCard';
import { GlassModal } from '../components/ui/GlassModal';
import { ConfirmDialog } from '../components/ui/Dialog';
import { DrawerClinicalDemo } from '../components/ui/Drawer';
import { isDemoAccount } from '../lib/demoAuth';
import { useTranslation } from 'react-i18next';
import { Users, Search, Plus, LayoutGrid, List, AlertTriangle, CheckCircle2, Key, Copy, Check, Mail, ExternalLink, UserCheck, Calendar, ArrowRight, Eye, Trash2 } from 'lucide-react';
import { useRealtimePresence } from '../lib/presenceService';
import { staggerContainer, staggerItem, springTactile } from '../lib/motionVariants';
import { MobileBottomSheet } from '../components/ui/MobileBottomSheet';

import { TherapistSidebarMini } from '../components/ui/NavigationDocksSuite';
import { currentLocale } from '../lib/format';

interface PatientCard {
  id: string;
  name: string;
  fmId: string;
  status: string;
  statusColor: 'green' | 'red' | 'blue' | 'secondary';
  recoveryProgress: number;
  lastSession: string;
  condition: string;
  sessionCount: number;
  patologia?: string;
  medico_remitente?: string;
  documento_identidad?: string;
  telefono?: string;
  adherencia?: number;
}

function isValidTokenId(id: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

interface TokenRow {
  id: string;
  token: string;
  patientName: string | null;
  patientEmail?: string | null;
  patientPhone?: string | null;
  status: 'pendiente' | 'activado' | 'expirado';
  createdAt: string;
}

const defaultDemoTokens: TokenRow[] = [
  { id: 'demo-token-1', token: '482910', patientName: 'Carlos Mendoza', patientEmail: 'paciente@demo.com', patientPhone: '+58 412 1234567', status: 'activado', createdAt: '2026-03-20T10:00:00Z' },
  { id: 'demo-token-2', token: '839201', patientName: 'María Delgado', patientEmail: 'maria.delgado@example.com', patientPhone: '+58 414 9876543', status: 'activado', createdAt: '2026-03-22T14:30:00Z' },
  { id: 'demo-token-3', token: '194820', patientName: 'Lucía Fernández', patientEmail: 'lucia.f@example.com', patientPhone: '+58 424 5551234', status: 'pendiente', createdAt: '2026-03-24T09:15:00Z' },
  { id: 'demo-token-4', token: '582019', patientName: 'Jorge Ramírez', patientEmail: 'jorge.ramirez@example.com', patientPhone: '+58 416 3338899', status: 'pendiente', createdAt: '2026-03-25T11:45:00Z' },
];

const filterOptions = [
  { id: 'todos', label: 'Todos' },
  { id: 'activos', label: 'Activos' },
  { id: 'revision', label: 'Requieren Revisión' },
  { id: 'recuperacion', label: 'En Recuperación' },
];

export function PatientsPage() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const toast = useToast();

  const [activeTab, setActiveTab] = useState<'patients' | 'tokens'>('patients');
  const [patients, setPatients] = useState<PatientCard[]>([]);
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [activeFilter, setActiveFilter] = useState('todos');
  const [tokenFilter, setTokenFilter] = useState<'todos' | 'pendiente' | 'activado'>('todos');
  const [searchQuery, setSearchQuery] = useState(searchParams.get('q') || '');
  const [loading, setLoading] = useState(true);
  const [tokensLoading, setTokensLoading] = useState(false);
  const [viewMode, setViewMode] = useState<'cards' | 'list'>('cards');
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const [emailModalToken, setEmailModalToken] = useState<TokenRow | null>(null);
  const [deleteConfirmToken, setDeleteConfirmToken] = useState<TokenRow | null>(null);
  const [deletingTokenId, setDeletingTokenId] = useState<string | null>(null);
  const [quickFicha, setQuickFicha] = useState<PatientCard | null>(null);
  const [previewPatient, setPreviewPatient] = useState<PatientCard | null>(null);

  const { getUserStatus, onlineCount } = useRealtimePresence();

  const loadPatients = useCallback(async () => {
    setLoading(true);
    const isDemo = isDemoAccount(user);
    const demoCards: PatientCard[] = UNIFIED_DEMO_PATIENTS.map((p) => ({
      id: p.id,
      name: p.name,
      fmId: p.fmId,
      status:
        p.status === 'Alta próxima'
          ? 'Alta próxima'
          : p.status === 'Requiere Revisión'
          ? 'Requiere Revisión'
          : p.progress >= 75
          ? 'Mejorando'
          : 'Estable',
      statusColor: p.status === 'Requiere Revisión' ? 'red' : p.progress >= 75 ? 'green' : 'blue',
      recoveryProgress: p.progress,
      lastSession: p.lastActive,
      condition: p.diagnosis,
      sessionCount: p.sessionsCompleted,
      patologia: p.patologia,
      medico_remitente: p.referringDoctor,
      telefono: p.phone,
      adherencia: p.adherence,
    }));

    if (!user?.id) {
      setPatients(isDemo ? demoCards : []);
      setLoading(false);
      return;
    }

    try {
      const { data: links } = await supabase
        .from('pacientes_terapeutas')
        .select('paciente_id')
        .eq('terapeuta_id', user.id);

      const patientIds = links?.map((l) => l.paciente_id).filter(Boolean) || [];

      // Solo los pacientes vinculados a este fisioterapeuta. Antes se
      // consultaba también role = 'paciente', lo que mezclaba expedientes de
      // otros profesionales y descuadraba el conteo frente a Estadísticas.
      if (patientIds.length === 0) {
        setPatients(isDemo ? demoCards : []);
        setLoading(false);
        return;
      }

      const { data: profiles } = await supabase
        .from('profiles')
        .select(`
          id, full_name, email, diagnostico,
          patologia, medico_remitente, documento_identidad,
          telefono, fecha_nacimiento, extremidad_afectada, role
        `)
        .in('id', patientIds);

      if (!profiles || profiles.length === 0) {
        setPatients(isDemo ? demoCards : []);
        setLoading(false);
        return;
      }

      const realCards: PatientCard[] = profiles.map((p) => ({
        id: p.id,
        name: p.full_name || 'Paciente',
        fmId: `FM-${p.id.slice(0, 4).toUpperCase()}`,
        status: 'En tratamiento',
        statusColor: 'blue',
        recoveryProgress: 50,
        lastSession: 'Reciente',
        condition: p.diagnostico || p.patologia || 'En evaluación',
        sessionCount: 1,
        patologia: p.patologia,
        medico_remitente: p.medico_remitente,
        documento_identidad: p.documento_identidad,
        telefono: p.telefono,
        adherencia: 75,
      }));

      if (isDemo) {
        const merged = [...realCards];
        for (const d of demoCards) {
          if (!merged.some((m) => m.name.toLowerCase() === d.name.toLowerCase() || m.id === d.id)) {
            merged.push(d);
          }
        }
        setPatients(merged);
      } else {
        setPatients(realCards);
      }
    } catch {
      setPatients(isDemo ? demoCards : []);
    } finally {
      setLoading(false);
    }
  }, [user]);


  const loadTokens = useCallback(async () => {
    setTokensLoading(true);
    const isDemo = isDemoAccount(user);
    if (!user?.id) {
      setTokens(isDemo ? defaultDemoTokens : []);
      setTokensLoading(false);
      return;
    }

    try {
      const { data, error } = await supabase
        .from('activation_tokens')
        .select('id, token, paciente_id, terapeuta_id, created_at')
        .eq('terapeuta_id', user.id)
        .order('created_at', { ascending: false });

      if (error || !data || data.length === 0) {
        setTokens(isDemo ? defaultDemoTokens : []);
        return;
      }

      const patientIds = data.map((d) => d.paciente_id).filter(Boolean);
      let patientMap: Record<string, { name: string; email?: string | null; phone?: string | null }> = {};
      if (patientIds.length > 0) {
        const { data: profiles } = await supabase
          .from('profiles')
          .select('id, full_name, email, telefono')
          .in('id', patientIds);
        if (profiles) {
          patientMap = Object.fromEntries(
            profiles.map((p) => [
              p.id,
              {
                name: p.full_name,
                email: p.email?.includes('@fisiomirror.paciente') ? null : p.email,
                phone: p.telefono,
              },
            ]),
          );
        }
      }

      const realTokens: TokenRow[] = data.map((t) => ({
        id: t.id,
        token: t.token,
        patientName: t.paciente_id ? (patientMap[t.paciente_id]?.name ?? 'Paciente Vinculado') : null,
        patientEmail: t.paciente_id ? patientMap[t.paciente_id]?.email : null,
        patientPhone: t.paciente_id ? patientMap[t.paciente_id]?.phone : null,
        status: (t.paciente_id ? 'activado' : 'pendiente') as TokenRow['status'],
        createdAt: t.created_at,
      }));

      if (isDemo) {
        const merged = [...realTokens];
        for (const d of defaultDemoTokens) {
          if (!merged.some((m) => m.token === d.token)) {
            merged.push(d);
          }
        }
        setTokens(merged);
      } else {
        setTokens(realTokens);
      }
    } catch {
      setTokens(isDemo ? defaultDemoTokens : []);
    } finally {
      setTokensLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadPatients();
    loadTokens();
  }, [loadPatients, loadTokens]);

  useEffect(() => {
    const q = searchParams.get('q');
    if (q !== null) {
      setSearchQuery(q);
      setActiveTab('patients');
    }
  }, [searchParams]);


  const createQuickToken = async () => {
    const randomSixDigits = String(Math.floor(100000 + Math.random() * 900000));
    try {
      if (user?.id) {
        const { error } = await supabase.from('activation_tokens').insert({
          token: randomSixDigits,
          terapeuta_id: user.id,
        });
        if (error) throw error;
      }
      const newToken: TokenRow = {
        id: `tok-${Date.now()}`,
        token: randomSixDigits,
        patientName: null,
        status: 'pendiente',
        createdAt: new Date().toISOString(),
      };
      setTokens((prev) => [newToken, ...prev]);
      toast.success(`Token de acceso emitido: ${randomSixDigits}`, {
        description: 'Compártelo con tu paciente para que vincule su cuenta.',
      });
    } catch {
      toast.error('Error al generar el token.');
    }
  };

  const handleDeleteToken = async (row: TokenRow) => {
    setDeletingTokenId(row.id);
    try {
      // Los tokens demo y los recién creados sin recargar viven solo en memoria.
      const isPersisted = isValidTokenId(row.id);
      if (isPersisted) {
        const { error } = await supabase.from('activation_tokens').delete().eq('id', row.id);
        if (error) throw error;
      }
      setTokens((prev) => prev.filter((t) => t.id !== row.id));
      toast.success(t('pat.tokenDeleted', 'Token eliminado'));
    } catch {
      toast.error(t('pat.tokenDeleteError', 'No se pudo eliminar el token. Reintenta.'));
    } finally {
      setDeletingTokenId(null);
      setDeleteConfirmToken(null);
    }
  };

  const handleCopyCode = (tok: string) => {
    navigator.clipboard.writeText(tok);
    setCopiedToken(tok);
    toast.success(`Código copiado: ${tok}`);
    setTimeout(() => setCopiedToken(null), 2000);
  };

  const handleCopyLink = (tok: string) => {
    const link = `${window.location.origin}/registro-paciente?token=${encodeURIComponent(tok)}`;
    navigator.clipboard.writeText(link);
    toast.success('Enlace de activación copiado al portapapeles');
  };

  const filteredPatients = useMemo(() => {
    return patients.filter((p) => {
      const q = searchQuery.toLowerCase().trim();
      const matchesSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.fmId?.toLowerCase().includes(q) ||
        p.patologia?.toLowerCase().includes(q) ||
        p.medico_remitente?.toLowerCase().includes(q) ||
        p.documento_identidad?.toLowerCase().includes(q) ||
        p.telefono?.toLowerCase().includes(q) ||
        (p as any).email?.toLowerCase().includes(q) ||
        p.condition.toLowerCase().includes(q);

      if (!matchesSearch) return false;

      if (activeFilter === 'activos') {
        return p.statusColor === 'green' || p.statusColor === 'blue';
      }
      if (activeFilter === 'revision') {
        return p.statusColor === 'red' || p.status === 'Requiere Revisión';
      }
      if (activeFilter === 'recuperacion') {
        return p.recoveryProgress > 0 && p.recoveryProgress < 75;
      }
      return true;
    });
  }, [patients, searchQuery, activeFilter]);

  const filteredTokens = useMemo(() => {
    return tokens.filter((t) => {
      if (tokenFilter === 'todos') return true;
      return t.status === tokenFilter;
    });
  }, [tokens, tokenFilter]);

  const stats = useMemo(() => {
    const total = patients.length;
    const active = patients.filter((p) => p.statusColor === 'green' || p.statusColor === 'blue').length;
    const needReview = patients.filter((p) => p.statusColor === 'red').length;
    const avgRecovery = total > 0 ? Math.round(patients.reduce((s, p) => s + p.recoveryProgress, 0) / total) : 0;
    const pendingTokCount = tokens.filter((t) => t.status === 'pendiente').length;
    return { total, active, needReview, avgRecovery, pendingTokCount };
  }, [patients, tokens]);

  return (
    <div className="max-w-7xl mx-auto space-y-7 pb-12">
      {/* Header Section with Navigation Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-teal-600 dark:text-teal-400 mb-1">
            <Users className="size-4" />
            <span>{t('navigation.patients', 'Gestión Clínica y Acceso')}</span>
          </div>
          <h1 className="text-3xl lg:text-4xl font-extrabold tracking-tight text-on-surface">
            {t('patients.title', 'Pacientes y Llaves de Acceso')}
          </h1>
          <p className="text-sm text-on-surface-variant mt-1">
            {t('patients.subtitle', 'Supervisa expedientes, rehabilitación remota y emite tokens seguros para tus pacientes.')}
          </p>
        </div>

        {/* Primary Action Buttons */}
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={createQuickToken}
            className="px-4 py-2.5 rounded-2xl bg-surface/80 dark:bg-surface-container-low/70 border border-outline/15 text-on-surface hover:border-teal-500/40 text-xs font-bold transition-all flex items-center gap-2 shadow-sm"
          >
            <Key className="size-4 text-teal-600 dark:text-teal-400" />
            <span>{t('patients.sendToken', 'Emitir Token Rápido')}</span>
          </button>
          <button
            onClick={() => navigate('/ocr-scanner')}
            className="px-5 py-2.5 rounded-2xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold transition-all shadow-md shadow-teal-700/20 flex items-center gap-2"
          >
            <Plus className="size-4" />
            <span>{t('navigation.loadPatient', 'Cargar Paciente')} (OCR)</span>
          </button>
        </div>
      </div>

      {/* KPI Cards Bar */}
      <motion.div
        variants={staggerContainer}
        initial="hidden"
        animate="show"
        className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4"
      >
        <motion.div
          variants={staggerItem}
          whileHover={{ y: -3, scale: 1.015, transition: springTactile }}
          className="p-3.5 sm:p-5 rounded-2xl sm:rounded-3xl flex flex-col justify-between group cursor-default transition-all shadow-sm hover:shadow-md bg-gradient-to-br from-teal-50/80 via-surface/90 to-emerald-50/40 dark:from-teal-950/25 dark:via-surface-container/80 dark:to-slate-900/90 border border-teal-200/60 dark:border-teal-500/30"
        >
          <div className="flex items-start justify-between mb-2 sm:mb-3">
            <div className="size-9 sm:size-11 rounded-xl sm:rounded-2xl bg-teal-500/15 text-teal-700 dark:text-teal-300 flex items-center justify-center font-bold border border-teal-500/25">
              <Users className="size-4 sm:size-5" />
            </div>
            <span className="text-[11px] sm:text-xs text-teal-800 dark:text-teal-200 font-bold">{t('patients.totalPatients', 'Total Pacientes')}</span>
          </div>
          <div className="flex items-end justify-between gap-2">
            <p className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-slate-100 tabular-nums tracking-tight">{stats.total}</p>
            {onlineCount > 0 && (
              <span className="inline-flex items-center gap-1 sm:gap-1.5 text-[10px] sm:text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-full border border-emerald-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                <span className="hidden xs:inline">{onlineCount} en vivo</span>
                <span className="xs:hidden">{onlineCount}</span>
              </span>
            )}
          </div>
        </motion.div>

        <motion.div
          variants={staggerItem}
          whileHover={{ y: -3, scale: 1.015, transition: springTactile }}
          className="p-3.5 sm:p-5 rounded-2xl sm:rounded-3xl flex flex-col justify-between group cursor-default transition-all shadow-sm hover:shadow-md bg-gradient-to-br from-sky-50/75 via-surface/90 to-sky-50/40 dark:from-sky-950/25 dark:via-surface-container/80 dark:to-slate-900/90 border border-sky-200/60 dark:border-sky-500/30"
        >
          <div className="flex items-start justify-between mb-2 sm:mb-3">
            <div className="size-9 sm:size-11 rounded-xl sm:rounded-2xl bg-sky-500/15 text-sky-700 dark:text-sky-300 flex items-center justify-center font-bold border border-sky-500/25">
              <CheckCircle2 className="size-4 sm:size-5" />
            </div>
            <span className="text-[11px] sm:text-xs text-sky-800 dark:text-sky-200 font-bold">{t('patients.activeTreatment', 'Tratamiento Activo')}</span>
          </div>
          <div className="flex items-end gap-2">
            <p className="text-2xl sm:text-3xl font-black text-sky-700 dark:text-sky-300 tabular-nums tracking-tight">{stats.active}</p>
          </div>
        </motion.div>

        <motion.div
          variants={staggerItem}
          whileHover={{ y: -3, scale: 1.015, transition: springTactile }}
          className="p-3.5 sm:p-5 rounded-2xl sm:rounded-3xl flex flex-col justify-between group cursor-default transition-all shadow-sm hover:shadow-md bg-gradient-to-br from-amber-50/75 via-surface/90 to-amber-50/30 dark:from-amber-950/25 dark:via-surface-container/80 dark:to-slate-900/90 border border-amber-200/50 dark:border-amber-500/25"
        >
          <div className="flex items-start justify-between mb-2 sm:mb-3">
            <div className="size-9 sm:size-11 rounded-xl sm:rounded-2xl bg-amber-500/15 text-amber-700 dark:text-amber-300 flex items-center justify-center font-bold border border-amber-500/25">
              <AlertTriangle className="size-4 sm:size-5" />
            </div>
            <span className="text-[11px] sm:text-xs text-amber-800 dark:text-amber-200 font-bold">{t('patients.requiresAttention', 'Requieren Atención')}</span>
          </div>
          <div className="flex items-end gap-2">
            <p className="text-2xl sm:text-3xl font-black text-amber-600 dark:text-amber-400 tabular-nums tracking-tight">{stats.needReview}</p>
          </div>
        </motion.div>

        <motion.div
          variants={staggerItem}
          whileHover={{ y: -3, scale: 1.015, transition: springTactile }}
          className="p-3.5 sm:p-5 rounded-2xl sm:rounded-3xl flex flex-col justify-between group cursor-default transition-all shadow-sm hover:shadow-md bg-gradient-to-br from-indigo-50/70 via-surface/90 to-purple-50/40 dark:from-indigo-950/25 dark:via-surface-container/80 dark:to-slate-900/90 border border-indigo-200/50 dark:border-indigo-500/25"
        >
          <div className="flex items-start justify-between mb-2 sm:mb-3">
            <div className="size-9 sm:size-11 rounded-xl sm:rounded-2xl bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 flex items-center justify-center font-bold border border-indigo-500/25">
              <Key className="size-4 sm:size-5" />
            </div>
            <span className="text-[11px] sm:text-xs text-indigo-800 dark:text-indigo-200 font-bold">{t('patients.pendingTokens', 'Tokens Pendientes')}</span>
          </div>
          <div className="flex items-end gap-2">
            <p className="text-2xl sm:text-3xl font-black text-indigo-700 dark:text-indigo-300 tabular-nums tracking-tight">{stats.pendingTokCount}</p>
          </div>
        </motion.div>
      </motion.div>

      {/* Main Module Tabs Switcher */}
      <div className="flex flex-wrap bg-surface-container-low/80 p-1.5 rounded-2xl border border-outline/15 w-fit max-w-full">
        <button
          onClick={() => setActiveTab('patients')}
          className={cn(
            'px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all flex items-center gap-2',
            activeTab === 'patients'
              ? 'bg-teal-600 text-white shadow-md'
              : 'text-on-surface-variant hover:text-on-surface'
          )}
        >
          <Users className="size-4" />
          <span>{t('patients.clinicalDirectory', 'Directorio Clínico')} ({patients.length})</span>
        </button>
        <button
          onClick={() => setActiveTab('tokens')}
          className={cn(
            'px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all flex items-center gap-2',
            activeTab === 'tokens'
              ? 'bg-teal-600 text-white shadow-md'
              : 'text-on-surface-variant hover:text-on-surface'
          )}
        >
          <Key className="size-4" />
          <span>{t('patients.accessTokens', 'Tokens y Llaves de Acceso')} ({tokens.length})</span>
        </button>
      </div>

      {/* ─── TAB 1: PACIENTES ─── */}
      {activeTab === 'patients' && (
        <div className="space-y-6">
          {/* Search & Filter Bar */}
          <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4 p-2.5 rounded-3xl bg-surface/60 dark:bg-surface-container-low/40 border border-outline/10">
            <div className="relative flex-1">
              <Search className="size-4 text-outline absolute left-4 top-1/2 -translate-y-1/2" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('patients.searchPlaceholder', 'Buscar por nombre, diagnóstico, cédula o patología...')}
                className="w-full pl-11 pr-4 py-2.5 rounded-2xl bg-surface-container/60 border border-transparent focus:border-teal-500/40 focus:bg-surface text-xs sm:text-sm text-on-surface placeholder:text-outline/70 outline-none transition-all"
              />
            </div>

            {/* Filter Pills with clean gap & flex-wrap */}
            <div className="flex flex-wrap items-center gap-2">
              {filterOptions.map((f) => {
                const count =
                  f.id === 'todos'
                    ? patients.length
                    : f.id === 'activos'
                    ? patients.filter((p) => p.statusColor === 'green' || p.statusColor === 'blue').length
                    : f.id === 'revision'
                    ? patients.filter((p) => p.statusColor === 'red').length
                    : patients.filter((p) => p.recoveryProgress > 0 && p.recoveryProgress < 75).length;

                const isSelected = activeFilter === f.id;

                return (
                  <button
                    key={f.id}
                    onClick={() => setActiveFilter(f.id)}
                    className={cn(
                      'px-3.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 border',
                      isSelected
                        ? 'bg-teal-600 text-white border-teal-600 shadow-sm'
                        : 'bg-surface-container/70 border-outline/10 text-on-surface-variant hover:bg-surface-container-high'
                    )}
                  >
                    <span>{f.label}</span>
                    <span
                      className={cn(
                        'text-[10px] px-1.5 py-0.2 rounded-full font-bold',
                        isSelected ? 'bg-white/20 text-white' : 'bg-surface-container-highest text-outline'
                      )}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Grid / List Mode & Therapist Mini Toolbar */}
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1 p-1 rounded-xl bg-surface-container/80 shrink-0">
                <button
                  onClick={() => setViewMode('cards')}
                  aria-label={t('pat.gridView')}
                  className={cn(
                    'p-1.5 rounded-lg transition-all',
                    viewMode === 'cards' ? 'bg-surface text-teal-600 shadow-xs font-bold' : 'text-outline hover:text-on-surface'
                  )}
                >
                  <LayoutGrid className="size-4" />
                </button>
                <button
                  onClick={() => setViewMode('list')}
                  aria-label={t('tr.vista_lista')}
                  className={cn(
                    'p-1.5 rounded-lg transition-all',
                    viewMode === 'list' ? 'bg-surface text-teal-600 shadow-xs font-bold' : 'text-outline hover:text-on-surface'
                  )}
                >
                  <List className="size-4" />
                </button>
              </div>

              <div className="hidden sm:flex items-center">
                <TherapistSidebarMini
                  activeId="users"
                  onSelect={(id) => {
                    if (id === 'grid') navigate('/dashboard-fisio');
                    if (id === 'users') setActiveTab('patients');
                    if (id === 'video') navigate('/tools');
                  }}
                />
              </div>
            </div>
          </div>

          {/* Patient Cards / List */}
          {loading ? (
            <SkeletonList count={6} />
          ) : filteredPatients.length === 0 ? (
            <EmptyState
              type="patients"
              icon="person_search"
              title={t('tr.no_se_encontraron_pacientes')}
              description="Intenta modificar tu búsqueda o carga un nuevo paciente con el escáner OCR."
              actionLabel="Cargar Nuevo Paciente"
              onAction={() => navigate('/ocr-scanner')}
            />
          ) : viewMode === 'cards' ? (
            <motion.div
              variants={staggerContainer}
              initial="hidden"
              animate="show"
              className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6"
            >
              {filteredPatients.map((p) => {
                const isAlert = p.statusColor === 'red';
                const isGood = p.statusColor === 'green';
                const presence = getUserStatus(p.id);
                const initials = p.name
                  .split(' ')
                  .map((n) => n[0])
                  .filter(Boolean)
                  .slice(0, 2)
                  .join('')
                  .toUpperCase();

                return (
                  <motion.div
                    key={p.id}
                    layout
                    variants={staggerItem}
                    whileHover={{ y: -4, scale: 1.015, transition: springTactile }}
                    whileTap={{ scale: 0.98 }}
                    onClick={() => setQuickFicha(p)}
                    className="h-full"
                  >
                    <SpotlightCard className="p-6 rounded-3xl group cursor-pointer transition-all duration-300 relative flex flex-col justify-between h-full shadow-sm hover:shadow-xl bg-gradient-to-br from-surface/95 via-surface to-sky-50/30 dark:from-surface-container/85 dark:via-surface-container/70 dark:to-teal-950/20 border border-outline-variant/25 dark:border-white/10 hover:border-teal-500/35">
                    <div>
                      {/* Top Header: Avatar/Badge + Name & ID + Status Tag */}
                      <div className="flex justify-between items-start mb-5">
                        <div className="flex items-center gap-3.5">
                          <div className="relative">
                            <div className={cn(
                              "w-12 h-12 rounded-full flex items-center justify-center font-extrabold text-base border-2 shadow-sm shrink-0",
                              isAlert 
                                ? "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-300 dark:border-rose-800" 
                                : isGood
                                ? "bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-200/70 dark:border-teal-500/30 ring-2 ring-teal-400/20"
                                : "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-200/70 dark:border-sky-500/30 ring-2 ring-sky-400/20"
                            )}>
                              {initials || 'FM'}
                            </div>
                            {isAlert ? (
                              <div className="absolute -top-1 -right-1 w-5 h-5 bg-rose-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center border-2 border-white dark:border-slate-800 shadow-xs">
                                !
                              </div>
                            ) : presence ? (
                              <div className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 bg-emerald-500 border-2 border-white dark:border-slate-800 rounded-full animate-pulse" />
                            ) : null}
                          </div>
                          <div>
                            <h3 className="font-bold text-base text-on-surface group-hover:text-teal-600 dark:group-hover:text-teal-400 transition-colors line-clamp-1">
                              {p.name}
                            </h3>
                            <div className="flex items-center gap-2 mt-0.5">
                              <p className="text-[11px] font-mono text-outline uppercase tracking-wider font-semibold">
                                {p.fmId || `FM-${p.id.slice(0, 4).toUpperCase()}`}
                              </p>
                              {presence && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.2 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                  {presence.status === 'en_ejercicio' ? 'En ejercicio' : 'En línea'}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <span className={cn(
                          "px-3 py-1 text-xs font-bold rounded-full border uppercase tracking-wider flex items-center gap-1.5 shrink-0",
                          isAlert
                            ? "bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border-rose-200"
                            : isGood
                            ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200"
                            : "bg-teal-50 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300 border-teal-200"
                        )}>
                          <span className={cn(
                            "w-1.5 h-1.5 rounded-full",
                            isAlert ? "bg-rose-500" : isGood ? "bg-emerald-500 animate-pulse" : "bg-teal-600"
                          )} />
                          <span>{p.status}</span>
                        </span>
                      </div>

                      {/* Recovery Progress Bar with Shimmer */}
                      <div className="space-y-2 mb-5">
                        <div className="flex justify-between items-end text-xs">
                          <span className="text-on-surface-variant font-semibold">{t('pat.recoveryProgress')}</span>
                          <span className={cn(
                            "font-extrabold text-sm",
                            isAlert ? "text-rose-600 dark:text-rose-400" : "text-teal-700 dark:text-teal-300"
                          )}>
                            {p.recoveryProgress}%
                          </span>
                        </div>
                        <div className="w-full bg-slate-200/80 dark:bg-slate-700/60 h-2.5 rounded-full overflow-hidden relative">
                          <div
                            className={cn(
                              "h-full rounded-full transition-all duration-700 relative overflow-hidden",
                              isAlert ? "bg-rose-500" : p.recoveryProgress >= 75 ? "bg-emerald-500" : "bg-teal-600"
                            )}
                            style={{ width: `${Math.max(6, p.recoveryProgress)}%` }}
                          >
                            <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/40 to-transparent -translate-x-full animate-shimmer-bar" />
                          </div>
                        </div>
                        <div className="flex justify-between text-[11px] text-outline font-medium">
                          <span>{p.sessionCount || 1} sesiones completadas</span>
                          <span>{t('tr.plan_prescrito')}</span>
                        </div>
                      </div>

                      {/* 2-Column Clinical Metadata Grid */}
                      <div className="grid grid-cols-2 gap-3 py-3.5 border-y border-outline-variant/15 text-xs mb-4">
                        <div>
                          <p className="text-[10px] uppercase font-bold text-outline tracking-wider mb-1">{t('pat.lastSession')}</p>
                          <p className="font-semibold text-on-surface flex items-center gap-1.5 truncate">
                            <Calendar className="size-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                            <span>{p.lastSession || 'Reciente'}</span>
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] uppercase font-bold text-outline tracking-wider mb-1">{t('pat.diagnosis')}</p>
                          <p className="font-semibold text-on-surface line-clamp-1">
                            {p.condition || 'En evaluación'}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Bottom Action Area with Quick Preview & Full Dossier */}
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPreviewPatient(p);
                        }}
                        className="flex-1 py-2.5 px-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 hover:bg-teal-50 dark:hover:bg-slate-700/80 text-slate-700 dark:text-slate-300 hover:text-teal-700 dark:hover:text-teal-300 font-semibold transition-all text-xs flex items-center justify-center gap-1.5 border border-slate-200/60 dark:border-slate-700/60"
                        title={t('pat.openQuickPreview')}
                      >
                        <Eye className="size-3.5 text-teal-600 dark:text-teal-400" />
                        <span>{t('pat.quickCard')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate(`/paciente/${p.id}`)}
                        className="flex-1 py-2.5 px-3 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold transition-all text-xs flex items-center justify-center gap-1.5 shadow-xs"
                      >
                        <span>{t('tr.expediente')}</span>
                        <ArrowRight className="size-3.5" />
                      </button>
                    </div>
                    </SpotlightCard>
                  </motion.div>
                );
              })}
            </motion.div>
          ) : (
            <div className="rounded-3xl border border-outline/15 bg-surface/80 dark:bg-surface-container-low/70 overflow-hidden shadow-sm">
              <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-xs">
                <thead className="bg-surface-container-high/60 text-outline font-bold uppercase tracking-wider border-b border-outline/10">
                  <tr>
                    <th className="p-4">{t('pat.patient')}</th>
                    <th className="p-4">{t('pat.diagnosis2')}</th>
                    <th className="p-4">{t('pat.progress')}</th>
                    <th className="p-4">{t('tr.estado')}</th>
                    <th className="p-4 text-right">{t('pat.action')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline/10">
                  {filteredPatients.map((p) => {
                    const rowPresence = getUserStatus(p.id);
                    return (
                    <tr
                      key={p.id}
                      onClick={() => navigate(`/paciente/${p.id}`)}
                      className="hover:bg-surface-container-high/40 transition-colors cursor-pointer"
                    >
                      <td className="p-4 font-bold text-on-surface">
                        <div className="flex items-center gap-2">
                          <span>{p.name}</span>
                          {rowPresence && (
                            <span className={cn(
                              "inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.2 rounded-full border",
                              rowPresence.status === 'en_ejercicio'
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                                : rowPresence.status === 'videoconsulta'
                                ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30"
                                : "bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30"
                            )}>
                              <span className={cn(
                                "w-1.5 h-1.5 rounded-full",
                                rowPresence.status === 'en_ejercicio' ? "bg-emerald-500 animate-pulse" :
                                rowPresence.status === 'videoconsulta' ? "bg-indigo-500 animate-ping" : "bg-teal-500"
                              )} />
                              {rowPresence.status === 'en_ejercicio' ? 'En ejercicio' : rowPresence.status === 'videoconsulta' ? 'En llamada' : 'En línea'}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-4 text-on-surface-variant">{p.condition}</td>
                      <td className="p-4 font-bold">{p.recoveryProgress}%</td>
                      <td className="p-4">
                        <span
                          className={cn(
                            'text-[10px] font-bold px-2 py-0.5 rounded-full',
                            p.statusColor === 'red'
                              ? 'bg-red-500/10 text-red-600'
                              : 'bg-teal-500/10 text-teal-600'
                          )}
                        >
                          {p.status}
                        </span>
                      </td>
                      <td className="p-4 text-right">
                        <span className="text-teal-600 font-bold hover:underline">{t('tr.ver_expediente')}</span>
                      </td>
                    </tr>
                  );
                })}
                </tbody>
              </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ─── TAB 2: GESTIÓN DE TOKENS Y LLAVES ─── */}
      {activeTab === 'tokens' && (
        <div className="space-y-6">
          <div className="p-4 rounded-3xl bg-teal-500/10 border border-teal-500/20 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="size-10 rounded-2xl bg-teal-600 text-white flex items-center justify-center shrink-0">
                <Key className="size-5" />
              </div>
              <div>
                <h3 className="font-bold text-sm text-on-surface">{t('pat.tokensTitle')}</h3>
                <p className="text-xs text-on-surface-variant">{t('pat.tokensDesc')}</p>
              </div>
            </div>

            <button
              onClick={createQuickToken}
              className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold transition-all shadow-sm flex items-center gap-1.5 shrink-0"
            >
              <Plus className="size-4" />
              <span>{t('pat.issueToken')}</span>
            </button>
          </div>

          {/* Tokens Filters */}
          <div className="flex items-center gap-2">
            {(['todos', 'pendiente', 'activado'] as const).map((filterKey) => (
              <button
                key={filterKey}
                onClick={() => setTokenFilter(filterKey)}
                className={cn(
                  'px-3.5 py-1.5 rounded-xl text-xs font-bold capitalize transition-all border',
                  tokenFilter === filterKey
                    ? 'bg-teal-600 text-white border-teal-600 shadow-xs'
                    : 'bg-surface/70 border-outline/10 text-on-surface-variant hover:bg-surface-container'
                )}
              >
                {filterKey === 'todos' ? 'Todas las Llaves' : filterKey === 'pendiente' ? 'Pendientes' : 'Activadas'}
              </button>
            ))}
          </div>

          {/* Tokens Grid */}
          {tokensLoading ? (
            <SkeletonList count={4} />
          ) : filteredTokens.length === 0 ? (
            <EmptyState
              type="tokens"
              icon="key"
              title={t('pat.noTokens')}
              description="Puedes emitir un nuevo token de acceso en cualquier momento."
              actionLabel="Generar Token"
              onAction={createQuickToken}
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredTokens.map((tok) => (
                <div
                  key={tok.id}
                  className="p-5 rounded-3xl ios-glass-heavy refraction-border shadow-sm hover:shadow-lg transition-all flex flex-col justify-between gap-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-[10px] text-outline uppercase font-bold tracking-wider">{t('pat.activationCode')}</span>
                      <div className="flex items-center gap-2 mt-1">
                        <span className="text-2xl font-mono font-extrabold tracking-widest text-teal-700 dark:text-teal-300">
                          {tok.token}
                        </span>
                        <button
                          onClick={() => handleCopyCode(tok.token)}
                          title={t('pat.copyCode')}
                          className="p-1.5 rounded-lg hover:bg-teal-500/10 text-teal-700 dark:text-teal-300 transition-colors"
                        >
                          {copiedToken === tok.token ? <Check className="size-4 text-emerald-500" /> : <Copy className="size-4" />}
                        </button>
                      </div>
                    </div>

                    <span
                      className={cn(
                        'text-[10px] font-bold px-2.5 py-1 rounded-full uppercase tracking-wider',
                        tok.status === 'activado'
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20'
                          : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20'
                      )}
                    >
                      {tok.status}
                    </span>
                  </div>

                  <div className="text-xs text-on-surface-variant font-medium">
                    {tok.patientName ? (
                      <p className="flex items-center gap-1.5 text-on-surface font-semibold">
                        <UserCheck className="size-3.5 text-emerald-600" />
                        Vinculado: {tok.patientName}
                      </p>
                    ) : (
                      <p className="text-amber-600 dark:text-amber-400">{t('pat.availableToAssign')}</p>
                    )}
                    <p className="text-[11px] text-outline mt-0.5">
                      Emitido el: {new Date(tok.createdAt).toLocaleDateString(currentLocale())}
                    </p>
                  </div>

                  <div className="pt-3 border-t border-outline/10 flex items-center justify-between gap-2">
                    <button
                      onClick={() => handleCopyLink(tok.token)}
                      className="px-3 py-1.5 rounded-xl bg-surface-container hover:bg-surface-container-high text-[11px] font-bold text-on-surface flex items-center gap-1.5 transition-colors"
                    >
                      <ExternalLink className="size-3 text-teal-600" />
                      <span>Copiar Enlace</span>
                    </button>

                    <button
                      onClick={() => setEmailModalToken(tok)}
                      className="px-3 py-1.5 rounded-xl bg-teal-500/10 hover:bg-teal-500/20 text-[11px] font-bold text-teal-700 dark:text-teal-300 flex items-center gap-1.5 transition-colors"
                    >
                      <Mail className="size-3" />
                      <span>{t('pat.send')}</span>
                    </button>

                    <button
                      onClick={() => setDeleteConfirmToken(tok)}
                      disabled={deletingTokenId === tok.id}
                      title={t('pat.deleteToken', 'Eliminar token')}
                      aria-label={t('pat.deleteToken', 'Eliminar token')}
                      className="p-1.5 rounded-xl text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition-colors disabled:opacity-50"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={deleteConfirmToken !== null}
        onOpenChange={(open) => !open && setDeleteConfirmToken(null)}
        title={t('pat.confirmDeleteToken', 'Eliminar token')}
        description={t('pat.confirmDeleteTokenDesc', '¿Seguro que quieres eliminar este token? Esta acción es irreversible y el enlace dejará de funcionar.')}
        confirmText={t('common.delete', 'Eliminar')}
        cancelText={t('common.cancel', 'Cancelar')}
        confirmVariant="destructive"
        onConfirm={() => deleteConfirmToken && handleDeleteToken(deleteConfirmToken)}
      />

      {/* Email Feature Modal */}
      {emailModalToken && (
        <EmailFeatureModal
          token={emailModalToken.token}
          patientName={emailModalToken.patientName || undefined}
          recipientName={emailModalToken.patientName || undefined}
          recipientEmail={emailModalToken.patientEmail || undefined}
          recipientPhone={emailModalToken.patientPhone || undefined}
          isOpen={true}
          onClose={() => setEmailModalToken(null)}
        />
      )}

      {/* Ficha rápida clínica (click en la tarjeta): superficie sólida, sin glass */}
      <GlassModal
        isOpen={quickFicha !== null}
        onClose={() => setQuickFicha(null)}
        size="md"
        variant="solid"
      >
        {quickFicha && (
          <div className="space-y-5">
            <div className="flex items-start gap-4">
              <div className={cn(
                "w-14 h-14 rounded-2xl flex items-center justify-center font-extrabold text-lg border-2 shrink-0",
                quickFicha.statusColor === 'red'
                  ? "bg-danger/15 text-danger border-danger/60"
                  : quickFicha.statusColor === 'green'
                  ? "bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-400/50"
                  : "bg-info/15 text-info border-info/40"
              )}>
                {quickFicha.name.split(' ').map((n) => n[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || 'FM'}
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-lg font-bold text-on-surface leading-tight line-clamp-2">{quickFicha.name}</h2>
                <p className="text-xs font-mono text-outline uppercase tracking-wider font-semibold mt-1">
                  {quickFicha.fmId || `FM-${quickFicha.id.slice(0, 4).toUpperCase()}`}
                </p>
                <div className="flex flex-wrap items-center gap-2 mt-2">
                  <span className={cn(
                    "inline-flex items-center gap-1.5 text-2xs font-bold px-2.5 py-1 rounded-full border",
                    quickFicha.statusColor === 'red'
                      ? "bg-danger/10 text-danger border-danger/30"
                      : quickFicha.statusColor === 'green'
                      ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                      : "bg-info/10 text-info border-info/30"
                  )}>
                    {quickFicha.statusColor === 'red' ? <AlertTriangle className="size-3" /> : <CheckCircle2 className="size-3" />}
                    {quickFicha.status}
                  </span>
                  {getUserStatus(quickFicha.id) && (
                    <span className="inline-flex items-center gap-1 text-2xs font-bold px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                      {getUserStatus(quickFicha.id)?.status === 'en_ejercicio' ? 'En ejercicio' : 'En línea'}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-2xs uppercase font-bold text-outline tracking-wider">{t('patients.globalProgress')}</span>
                <span className="text-sm font-extrabold text-on-surface tabular-nums">{quickFicha.recoveryProgress}%</span>
              </div>
              <div className="h-2 rounded-full bg-surface-container-high overflow-hidden">
                <div
                  className={cn(
                    "h-full rounded-full transition-all duration-500",
                    quickFicha.statusColor === 'red' ? "bg-danger" : quickFicha.statusColor === 'green' ? "bg-emerald-500" : "bg-info"
                  )}
                  style={{ width: `${Math.min(100, Math.max(0, quickFicha.recoveryProgress))}%` }}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-surface-container/85 border border-outline-variant/40">
                <span className="text-2xs uppercase font-bold text-outline block">{t('patients.sessionsDone')}</span>
                <p className="font-bold text-on-surface mt-0.5 tabular-nums">{quickFicha.sessionCount}</p>
              </div>
              <div className="p-3 rounded-xl bg-surface-container/85 border border-outline-variant/40">
                <span className="text-2xs uppercase font-bold text-outline block">{t('patients.lastActivity')}</span>
                <p className="font-semibold text-on-surface mt-0.5 text-xs">{quickFicha.lastSession}</p>
              </div>
              <div className="p-3 rounded-xl bg-surface-container/85 border border-outline-variant/40 col-span-2">
                <span className="text-2xs uppercase font-bold text-outline block">{t('patients.diagnosisPathology')}</span>
                <p className="font-semibold text-on-surface mt-0.5 text-sm">{quickFicha.condition}</p>
                {quickFicha.patologia && (
                  <p className="text-xs text-on-surface-variant mt-1">{quickFicha.patologia}</p>
                )}
              </div>
              {typeof quickFicha.adherencia === 'number' && (
                <div className="p-3 rounded-xl bg-surface-container/85 border border-outline-variant/40 col-span-2">
                  <div className="flex items-center justify-between">
                    <span className="text-2xs uppercase font-bold text-outline">{t('patients.adherence', 'Adherencia')}</span>
                    <span className="text-xs font-extrabold text-on-surface tabular-nums">{quickFicha.adherencia}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-surface-container-high overflow-hidden mt-2">
                    <div className="h-full rounded-full bg-teal-500" style={{ width: `${Math.min(100, Math.max(0, quickFicha.adherencia))}%` }} />
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  const id = quickFicha.id;
                  setQuickFicha(null);
                  navigate(`/paciente/${id}`);
                }}
                className="flex-1 py-3 px-4 rounded-xl bg-primary hover:bg-primary/90 text-on-primary font-bold text-sm shadow-sm transition-all flex items-center justify-center gap-2"
              >
                <Eye className="size-4" />
                {t('patients.openFullRecord')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = quickFicha.id;
                  setQuickFicha(null);
                  navigate(`/paciente/${id}?tab=routine`);
                }}
                className="flex-1 py-3 px-4 rounded-xl bg-surface-container hover:bg-surface-container-high text-on-surface font-bold text-sm border border-outline-variant/40 transition-all flex items-center justify-center gap-2"
              >
                <Calendar className="size-4" />
                {t('patients.assignRoutine', 'Asignar rutina')}
              </button>
            </div>

            <div className="pt-1">
              <DrawerClinicalDemo patientId={quickFicha.id} patientName={quickFicha.name} />
            </div>
          </div>
        )}
      </GlassModal>

      {/* MobileBottomSheet: Ficha Rápida del Paciente */}
      <MobileBottomSheet
        isOpen={previewPatient !== null}
        onClose={() => setPreviewPatient(null)}
        title={previewPatient?.name || 'Ficha del Paciente'}
        subtitle={previewPatient ? `${previewPatient.fmId || 'FM-PAC'} • ${previewPatient.condition}` : ''}
        icon={<Users className="size-5 text-teal-600 dark:text-teal-400" />}
        variant="pastel-mint"
        footerActions={
          previewPatient && (
            <div className="flex gap-2 w-full">
              <button
                type="button"
                onClick={() => {
                  const id = previewPatient.id;
                  setPreviewPatient(null);
                  navigate(`/paciente/${id}`);
                }}
                className="flex-1 py-3 px-4 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-sm shadow-md transition-all flex items-center justify-center gap-2"
              >
                <span>Abrir Expediente Completo</span>
                <ArrowRight className="size-4" />
              </button>
            </div>
          )
        }
      >
        {previewPatient && (
          <div className="space-y-4 text-xs sm:text-sm">
            <div className="grid grid-cols-2 gap-3 p-3.5 rounded-2xl bg-teal-50/90 dark:bg-slate-800/90 border border-teal-100/70 dark:border-slate-700">
              <div>
                <span className="text-[10px] uppercase font-bold text-on-surface-variant">{t('pat.clinicalStatus')}</span>
                <p className="font-bold text-teal-700 dark:text-teal-300 mt-0.5">{previewPatient.status}</p>
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-on-surface-variant">{t('pat.globalProgress')}</span>
                <p className="font-bold text-slate-800 dark:text-white mt-0.5">{previewPatient.recoveryProgress}%</p>
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-on-surface-variant">Sesiones Realizadas</span>
                <p className="font-semibold text-slate-700 dark:text-slate-200 mt-0.5">{previewPatient.sessionCount} sesiones</p>
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-on-surface-variant">{t('pat.lastActivity')}</span>
                <p className="font-semibold text-slate-700 dark:text-slate-200 mt-0.5">{previewPatient.lastSession}</p>
              </div>
            </div>

            <div className="p-3.5 rounded-2xl bg-surface dark:bg-slate-800/60 border border-outline-variant/30 space-y-2">
              <span className="text-[10px] uppercase font-bold text-on-surface-variant block">{t('pat.diagnosisPathology')}</span>
              <p className="font-semibold text-on-surface">{previewPatient.condition}</p>
              {previewPatient.patologia && (
                <p className="text-xs text-on-surface-variant font-medium">Patología: {previewPatient.patologia}</p>
              )}
            </div>
          </div>
        )}
      </MobileBottomSheet>
    </div>
  );
}
export default PatientsPage;
