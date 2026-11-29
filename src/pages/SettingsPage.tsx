import { useState, useEffect, type ReactNode } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Mail, FileText, Shield, Code2, Palette, Heart, BookOpen, Smartphone, MessageCircle, Phone, Globe, Eye, EyeOff } from 'lucide-react';
import { useTheme, FONT_SIZE_LEVELS } from '../context/themeApi';
import { useAuthStore } from '../stores/authStore';
import { changeAppLanguage } from '../i18n';
import { talkBack } from '../lib/talkback';
import { speakHumanVoice, stopHumanVoice, getVoiceMode, setVoiceMode, type VoiceMode } from '../lib/humanVoice';
import { GlassPanel } from '../components/ui/Glass';
import { Icon } from '../components/ui/Icon';
import { AnimatedTabs } from '../components/ui/AnimatedTabs';
import { useToast } from '../components/ui/toastApi';
import { HelpSection } from '../components/ui/HelpSection';
import { IOSInstallModal } from '../components/ui/IOSInstallModal';
import { PWAInstallButton } from '../components/ui/InstallPrompt';
import { EmailSystemStatusCard } from '../components/ui/EmailSystemStatusCard';
import { cn } from '../lib/utils';
import { supabaseUrl } from '../lib/supabase';
import { setSpiritualModeEnabled, SPIRITUAL_SETTING_KEY } from '../lib/versiculosService';
import { passwordSchema } from '../lib/validation';
import {
  getPushStatus,
  sendTestPushNotification,
  subscribeToPushNotifications,
  unsubscribeFromPushNotifications,
  type PushStatusInfo,
} from '../lib/pushNotifications';

/* ── localStorage helpers ─────────────────────────────────────── */
function usePersistentBool(key: string, defaultValue: boolean) {
  const [value, setValue] = useState<boolean>(() => {
    const stored = localStorage.getItem(key);
    if (stored === null) return defaultValue;
    return stored === 'true';
  });
  useEffect(() => {
    localStorage.setItem(key, String(value));
  }, [key, value]);
  return [value, setValue] as const;
}

/* ── Toggle component ─────────────────────────────────────────── */
function Toggle({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      onClick={() => onChange(!value)}
      className={cn('relative w-14 h-8 rounded-full transition-colors duration-300', value ? 'bg-primary' : 'bg-slate-300 dark:bg-slate-600')}
      aria-label={label}
      aria-checked={value}
      role="switch"
    >
      <motion.div
        layout
        transition={{ type: 'spring', stiffness: 500, damping: 30 }}
        className={cn('absolute top-1 w-6 h-6 rounded-full bg-white shadow-md', value ? 'left-7' : 'left-1')}
      />
    </button>
  );
}

/* ── Confirmation modal ───────────────────────────────────────── */
export function SettingsPage() {
  const { theme, toggleTheme, zoom, setZoom, fontSize, setFontSize, resetDefaults, handedness, toggleHandedness } = useTheme();
  const { user, signOut } = useAuthStore();
  const { toast } = useToast();
  const { t, i18n } = useTranslation();
  const [currentLang, setCurrentLang] = useState<string>(() => i18n.language || (typeof window !== 'undefined' ? localStorage.getItem('fisio_language') : 'es') || 'es');

  useEffect(() => {
    const handleLangChange = (e: Event) => {
      const customEvent = e as CustomEvent<{ lang: string }>;
      if (customEvent.detail?.lang) {
        setCurrentLang(customEvent.detail.lang);
      }
    };
    window.addEventListener('fisio_language_changed', handleLangChange);
    return () => window.removeEventListener('fisio_language_changed', handleLangChange);
  }, []);

  /* ── Persistent settings ────────────────────────────────────── */
  const [reduceMotion, setReduceMotion] = usePersistentBool('fisio-reduce-motion', false);
  const [highContrast, setHighContrast] = usePersistentBool('fisio-high-contrast', false);
  const [talkback, setTalkback] = usePersistentBool('fisio-talkback', false);
  const [easyReading, setEasyReading] = usePersistentBool('fisio-easy-reading', false);
  const [largeTouch, setLargeTouch] = usePersistentBool('fisio-large-touch', false);
  const [glassmorphism, setGlassmorphism] = usePersistentBool('fisio-glassmorphism', true);
  const [spiritualMode, setSpiritualMode] = usePersistentBool(SPIRITUAL_SETTING_KEY, true);
  const [notifEmail, setNotifEmail] = usePersistentBool('fisio-notif-email', true);
  const [notifPush, setNotifPush] = usePersistentBool('fisio-notif-push', true);
  const [notifSound, setNotifSound] = usePersistentBool('fisio-notif-sound', true);
  const [pushStatus, setPushStatus] = useState<PushStatusInfo>({
    supported: false,
    permission: 'default',
    subscribed: false,
    vapidConfigured: false,
  });
  const [pushLoading, setPushLoading] = useState(false);

  useEffect(() => {
    void getPushStatus().then(setPushStatus);
  }, []);

  const handleTogglePush = async (enable: boolean) => {
    setPushLoading(true);
    try {
      if (enable) {
        const res = await subscribeToPushNotifications(user?.id || 'local-user');
        setNotifPush(res.ok);
        if (res.ok) {
          toast.success(res.message);
        } else {
          toast.error(res.message);
        }
      } else {
        await unsubscribeFromPushNotifications(user?.id);
        setNotifPush(false);
        toast.info('Notificaciones push desactivadas en este dispositivo.');
      }
      setPushStatus(await getPushStatus());
    } finally {
      setPushLoading(false);
    }
  };

  const handleTestPush = async () => {
    setPushLoading(true);
    try {
      const res = await sendTestPushNotification(user?.id);
      if (res.ok) {
        toast.success(res.message);
      } else {
        toast.error(res.message);
      }
      setPushStatus(await getPushStatus());
    } finally {
      setPushLoading(false);
    }
  };
  const [voiceMode, setLocalVoiceMode] = useState<VoiceMode>(() => getVoiceMode());
  const [testingVoice, setTestingVoice] = useState(false);

  const handleVoiceModeChange = (mode: VoiceMode) => {
    setLocalVoiceMode(mode);
    setVoiceMode(mode);
    toast.success(
      mode === 'humanized' ? 'Voz Humanizada Activada' : 'Voz del Dispositivo Activada',
      {
        description: mode === 'humanized'
          ? 'La retroalimentación usará voz natural ElevenLabs (Eric) / Neural con respaldo offline.'
          : 'La retroalimentación usará el sintetizador local offline.',
      }
    );
  };

  const handleTestVoice = () => {
    if (testingVoice) {
      stopHumanVoice();
      setTestingVoice(false);
      return;
    }
    setTestingVoice(true);
    speakHumanVoice('Hola, soy Physi, tu asistente en FisioMirror. Tu postura y progreso están en excelentes manos.', {
      onEnd: () => setTestingVoice(false),
      onError: () => setTestingVoice(false),
    });
  };

  /* ── Confirmation modal state ───────────────────────────────── */
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [showDocModal, setShowDocModal] = useState(false);
  const [showLicModal, setShowLicModal] = useState(false);
  const [showIOSModal, setShowIOSModal] = useState(false);

  const [pwCurrent, setPwCurrent] = useState('');
  const [pwNew, setPwNew] = useState('');
  const [pwConfirm, setPwConfirm] = useState('');
  const [pwError, setPwError] = useState<string | null>(null);
  const [showPwCurrent, setShowPwCurrent] = useState(false);
  const [showPwNew, setShowPwNew] = useState(false);
  const [showPwConfirm, setShowPwConfirm] = useState(false);
  const [pwLoading, setPwLoading] = useState(false);

  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [showDeletePw, setShowDeletePw] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);

  /* ── Apply classes to <html> ────────────────────────────────── */
  useEffect(() => {
    const cl = document.documentElement.classList;
    if (reduceMotion) { cl.add('reduce-motion'); } else { cl.remove('reduce-motion'); }
  }, [reduceMotion]);

  useEffect(() => {
    const cl = document.documentElement.classList;
    if (highContrast) { cl.add('high-contrast'); } else { cl.remove('high-contrast'); }
  }, [highContrast]);

  useEffect(() => {
    const cl = document.documentElement.classList;
    if (glassmorphism) { cl.remove('no-glass'); } else { cl.add('no-glass'); }
  }, [glassmorphism]);

  useEffect(() => {
    const cl = document.documentElement.classList;
    if (talkback) {
      cl.add('talkback');
      talkBack.setEnabled(true);
    } else {
      cl.remove('talkback');
      talkBack.setEnabled(false);
    }
  }, [talkback]);

  useEffect(() => {
    const cl = document.documentElement.classList;
    if (easyReading) { cl.add('easy-reading'); } else { cl.remove('easy-reading'); }
  }, [easyReading]);

  useEffect(() => {
    const cl = document.documentElement.classList;
    if (largeTouch) { cl.add('large-touch'); } else { cl.remove('large-touch'); }
  }, [largeTouch]);

  const zoomOptions = [80, 90, 100, 110, 120];

  /* ── Handlers ───────────────────────────────────────────────── */
  const handlePasswordChange = async () => {
    setPwError(null);
    if (!pwCurrent || !pwNew || !pwConfirm) {
      const msg = 'Completa todos los campos';
      setPwError(msg);
      toast.warning(msg);
      return;
    }
    const pwRes = passwordSchema.safeParse(pwNew);
    if (!pwRes.success) {
      const msg = pwRes.error.issues[0]?.message || 'La nueva contraseña no cumple con la complejidad requerida';
      setPwError(msg);
      toast.warning(msg);
      return;
    }
    if (pwNew !== pwConfirm) {
      const msg = 'Las contraseñas nuevas no coinciden';
      setPwError(msg);
      toast.error(msg);
      return;
    }
    setPwLoading(true);
    try {
      const result = await useAuthStore.getState().updatePassword(pwCurrent, pwNew);
      if (!result.success) {
        const msg = result.error || 'Error al cambiar la contraseña';
        setPwError(msg);
        toast.error(msg);
        return;
      }
      toast.success('Contraseña actualizada correctamente');
      setPwCurrent(''); setPwNew(''); setPwConfirm(''); setPwError(null);
      setShowPasswordModal(false);
    } catch {
      const msg = 'Error de conexión al actualizar contraseña';
      setPwError(msg);
      toast.error(msg);
    } finally {
      setPwLoading(false);
    }
  };

  const handleDeleteAccount = async () => {
    setDeleteError(null);
    if (!deletePassword) {
      const msg = 'Ingresa tu contraseña para confirmar';
      setDeleteError(msg);
      toast.warning(msg);
      return;
    }
    setDeleteLoading(true);
    try {
      const fnUrl = `${supabaseUrl}/functions/v1`;
      const res = await fetch(`${fnUrl}/auth-delete-account`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: user?.id, password: deletePassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        const msg = data.error || 'Error al eliminar la cuenta';
        setDeleteError(msg);
        toast.error(msg);
        return;
      }
      toast.success('Cuenta eliminada correctamente');
      signOut();
    } catch {
      const msg = 'Error de conexión';
      setDeleteError(msg);
      toast.error(msg);
    } finally { setDeleteLoading(false); }
  };

  /* ══════════════════════════════════════════════════════════════
     APARIENCIA
     ══════════════════════════════════════════════════════════════ */
  const AparienciaTab: ReactNode = (
    <div className="space-y-4">
      {/* Tema claro / oscuro */}
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
        <div className="blob-teal absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
        <div className="relative flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className={cn('w-12 h-12 rounded-xl flex items-center justify-center shrink-0', theme === 'light' ? 'bg-amber-100' : 'bg-slate-800')}>
              <Icon name={theme === 'light' ? 'light_mode' : 'dark_mode'} size={24} className={theme === 'light' ? 'text-amber-600' : 'text-slate-300'} />
            </div>
            <div className="min-w-0">
              <p className="font-semibold text-on-surface">{theme === 'light' ? t('settings.lightMode', 'Modo Claro') : t('settings.darkMode', 'Modo Oscuro')}</p>
              <p className="text-sm text-on-surface-variant">{t('settings.theme', 'Cambia entre tema claro y oscuro')}</p>
            </div>
          </div>
          <Toggle value={theme === 'dark'} onChange={toggleTheme} label={t('settings.theme', 'Cambiar tema')} />
        </div>
      </GlassPanel>

      {/* Mano dominante (espeja la interfaz) */}
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
        <div className="blob-emerald absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
        <div className="relative flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-12 h-12 rounded-xl bg-emerald-500/10 flex items-center justify-center shrink-0">
              <Icon name="swipe" size={24} className="text-emerald-600 dark:text-emerald-400" />
            </div>
            <div className="min-w-0">
              <p className="font-semibold text-on-surface">{t('settings.handedness', 'Mano dominante')}</p>
              <p className="text-sm text-on-surface-variant">{t('settings.handednessDesc', 'Espeja la navegación, menús, FAB y avisos para uso con la mano izquierda.')}</p>
            </div>
          </div>
          <Toggle value={handedness === 'left'} onChange={toggleHandedness} label={t('settings.handedness', 'Mano dominante')} />
        </div>
      </GlassPanel>

      {/* Tamaño de fuente */}
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
        <div className="blob-blue absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
        <div className="relative">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-on-surface gradient-text-blue">{t('settings.fontSize', 'Tamaño de Tipografía')}</h3>
            <span className="font-bold text-primary">{fontSize}px</span>
          </div>
          <div className="flex gap-2 flex-wrap mb-4">
            {FONT_SIZE_LEVELS.map((size) => (
              <button
                key={size}
                onClick={() => setFontSize(size)}
                className={cn(
                  'px-5 py-2.5 rounded-xl font-semibold text-sm transition-all duration-200 hover:scale-105 active:scale-95',
                  fontSize === size
                    ? 'bg-primary text-on-primary shadow-glow-primary breathe-teal'
                    : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container-high'
                )}
              >
                {size === 14 ? t('settings.small', 'Pequeña') : size === 16 ? t('settings.normal', 'Normal') : size === 18 ? t('settings.large', 'Grande') : t('settings.extraLarge', 'Extra Grande')}
              </button>
            ))}
          </div>
          <div className="mt-4 p-4 rounded-xl bg-surface-container-low/60 border border-outline-variant/20">
            <p className="text-on-surface" style={{ fontSize: `${fontSize}px` }}>
              {t('settings.sampleText', 'Texto de ejemplo: "Tu próxima sesión de rehabilitación es mañana a las 10:00."')}
            </p>
          </div>
        </div>
      </GlassPanel>

      {/* Zoom */}
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
        <div className="blob-cyan absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
        <div className="relative">
          <h3 className="font-semibold text-on-surface gradient-text-cyan mb-2">{t('settings.zoom', 'Zoom de Interfaz')}</h3>
          <p className="text-sm text-on-surface-variant mb-4">{t('settings.zoomDesc', 'Amplía o reduce el tamaño de toda la interfaz')}</p>
          <div className="flex gap-2 flex-wrap">
            {zoomOptions.map((z) => (
              <button
                key={z}
                onClick={() => setZoom(z)}
                className={cn(
                  'px-5 py-2.5 rounded-xl font-semibold text-sm transition-all duration-200 hover:scale-105 active:scale-95',
                  zoom === z
                    ? 'bg-primary text-on-primary shadow-glow-primary breathe-teal'
                    : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container-high'
                )}
              >
                {z}%
              </button>
            ))}
          </div>
          <button
            onClick={resetDefaults}
            className="mt-4 w-full py-2.5 rounded-xl bg-surface-container-low text-on-surface-variant font-semibold text-sm hover:bg-surface-container-high transition-colors border border-outline-variant/20 flex items-center justify-center gap-2"
          >
            <Icon name="restart_alt" size={18} /> {t('settings.resetDefaults', 'Restablecer predeterminados (100% / 16px)')}
          </button>
        </div>
      </GlassPanel>

      {/* Glassmorfismo */}
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
        <div className="blob-emerald absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
        <div className="relative flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-12 h-12 rounded-xl bg-emerald-500/10 flex items-center justify-center shrink-0">
              <Icon name="gradient" size={24} className="icon-accent-emerald" />
            </div>
            <div className="min-w-0">
              <p className="font-semibold text-on-surface">{t('settings.glassmorphism', 'Glassmorfismo')}</p>
              <p className="text-sm text-on-surface-variant">{t('settings.glassmorphismDesc', 'Efectos de vidrio esmerilado en las superficies')}</p>
            </div>
          </div>
          <Toggle value={glassmorphism} onChange={setGlassmorphism} label={t('settings.glassmorphism', 'Glassmorfismo')} />
        </div>
      </GlassPanel>

      {/* Palabra de Fortaleza & Fe (Inspiración Bíblica) */}
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
        <div className="blob-teal absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
        <div className="relative flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-12 h-12 rounded-xl bg-teal-500/10 flex items-center justify-center shrink-0">
              <BookOpen size={24} className="text-teal-600 dark:text-teal-400" />
            </div>
            <div className="min-w-0">
              <p className="font-semibold text-on-surface">{t('settings.wordOfStrength')}</p>
              <p className="text-sm text-on-surface-variant">
                {t('settings.verseDesc')}
              </p>
            </div>
          </div>
          <Toggle
            value={spiritualMode}
            onChange={(v) => {
              setSpiritualMode(v);
              setSpiritualModeEnabled(v);
              toast.success(v ? 'Inspiración de Fe activada' : 'Inspiración de Fe desactivada');
            }}
            label="Palabra de Fortaleza & Fe"
          />
        </div>
      </GlassPanel>

      {/* Idioma / Language */}
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
        <div className="blob-blue absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
        <div className="relative">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-12 h-12 rounded-xl bg-blue-500/10 flex items-center justify-center shrink-0">
              <Globe size={24} className="text-blue-500" />
            </div>
            <div className="min-w-0">
              <p className="font-semibold text-on-surface">{t('settings.language', 'Idioma / Language')}</p>
              <p className="text-sm text-on-surface-variant">{t('settings.languageDesc', 'Selecciona tu idioma preferido para la interfaz')}</p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[
              { code: 'es', label: t('settings.spanish', 'Español'), badge: 'ES' },
              { code: 'en', label: t('settings.english', 'English'), badge: 'EN' },
              { code: 'pt', label: t('settings.portuguese', 'Português'), badge: 'PT' },
            ].map((lang) => (
              <button
                key={lang.code}
                onClick={() => {
                  changeAppLanguage(lang.code as 'es' | 'en' | 'pt');
                  setCurrentLang(lang.code);
                  toast.success(
                    lang.code === 'en'
                      ? 'Language changed to English'
                      : lang.code === 'pt'
                      ? 'Idioma alterado para Português'
                      : 'Idioma cambiado a Español'
                  );
                }}
                className={cn(
                  'flex items-center justify-center gap-2 py-3 rounded-xl font-semibold text-sm transition-all duration-200 border cursor-pointer',
                  currentLang.startsWith(lang.code)
                    ? 'bg-primary text-on-primary border-primary shadow-glow-primary'
                    : 'bg-surface-container-low text-on-surface-variant border-outline-variant/30 hover:bg-surface-container-high'
                )}
              >
                <span className={cn(
                  'text-xs font-bold px-2 py-0.5 rounded-md uppercase tracking-wider',
                  currentLang.startsWith(lang.code) ? 'bg-on-primary/20 text-on-primary' : 'bg-primary/10 text-primary'
                )}>
                  {lang.badge}
                </span>
                <span>{lang.label}</span>
              </button>
            ))}
          </div>
        </div>
      </GlassPanel>

      {/* Modelo de Visión AR Adaptativo */}

    </div>
  );

  /* ══════════════════════════════════════════════════════════════
     ACCESIBILIDAD
     ══════════════════════════════════════════════════════════════ */
  const AccesibilidadTab: ReactNode = (
    <div className="space-y-4">
      {[
        {
          key: 'motion',
          icon: 'animation',
          color: 'text-primary',
          bg: 'bg-primary/10',
          title: t('settings.reduceMotion', 'Reducir Movimiento'),
          desc: t('settings.reduceMotionDesc', 'Minimiza animaciones y efectos visuales para mayor comodidad'),
          value: reduceMotion,
          onChange: setReduceMotion,
          blob: 'blob-teal',
        },
        {
          key: 'contrast',
          icon: 'contrast',
          color: 'text-secondary',
          bg: 'bg-secondary-container/20',
          title: t('settings.highContrast', 'Alto Contraste'),
          desc: t('settings.highContrastDesc', 'Aumenta el contraste de textos y bordes para mejor legibilidad'),
          value: highContrast,
          onChange: setHighContrast,
          blob: 'blob-blue',
        },
        {
          key: 'talkback',
          icon: 'record_voice_over',
          color: 'icon-accent-cyan',
          bg: 'bg-cyan-500/10',
          title: t('settings.talkback', 'Lectura en Voz Alta (Talkback)'),
          desc: t('settings.talkbackDesc', 'Lee en voz alta los mensajes de Physi y textos importantes'),
          value: talkback,
          onChange: setTalkback,
          blob: 'blob-cyan',
        },
        {
          key: 'easyReading',
          icon: 'menu_book',
          color: 'icon-accent-emerald',
          bg: 'bg-emerald-500/10',
          title: t('settings.easyReading', 'Lectura Fácil'),
          desc: t('settings.easyReadingDesc', 'Aumenta el tamaño de texto y espaciado en secciones clave'),
          value: easyReading,
          onChange: setEasyReading,
          blob: 'blob-emerald',
        },
        {
          key: 'largeTouch',
          icon: 'touch_app',
          color: 'text-primary',
          bg: 'bg-primary/10',
          title: t('settings.largeTouch', 'Botones Táctiles Grandes'),
          desc: t('settings.largeTouchDesc', 'Asegura que los botones tengan al menos 48px para fácil toque'),
          value: largeTouch,
          onChange: setLargeTouch,
          blob: 'blob-teal',
        },
      ].map((item) => (
        <GlassPanel key={item.key} className="p-6 rounded-2xl relative overflow-hidden">
          <div className={`${item.blob} absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none`} />
          <div className="relative flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <div className={`w-12 h-12 rounded-xl ${item.bg} flex items-center justify-center shrink-0`}>
                <Icon name={item.icon} size={24} className={item.color} />
              </div>
              <div className="min-w-0">
                <p className="font-semibold text-on-surface">{item.title}</p>
                <p className="text-sm text-on-surface-variant">{item.desc}</p>
              </div>
            </div>
            <Toggle value={item.value} onChange={item.onChange} label={item.title} />
          </div>
        </GlassPanel>
      ))}

      {/* ── Motor de Voz de Retroalimentación en Vivo (ElevenLabs Eric / Neural / Offline) ── */}
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden border border-teal-500/20 bg-surface/80">
        <div className="blob-teal absolute -top-12 -right-12 w-40 h-40 opacity-20 pointer-events-none" />
        <div className="relative space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-12 h-12 rounded-xl bg-teal-500/10 flex items-center justify-center text-teal-600 dark:text-teal-400 shrink-0">
                <Icon name="graphic_eq" size={24} />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold text-on-surface">{t('settings.liveTtsEngine')}</p>
                  <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-teal-500/15 text-teal-700 dark:text-teal-300">
                    {voiceMode === 'humanized' ? 'ElevenLabs · Eric' : 'Modo Dispositivo'}
                  </span>
                </div>
                <p className="text-sm text-on-surface-variant">
                  {voiceMode === 'humanized'
                    ? 'Voz cálida y articulada con fallback automático a síntesis offline si se pierde conexión.'
                    : 'Síntesis local sin consumo de datos y respuesta offline inmediata.'}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleTestVoice}
              className={cn(
                "px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all self-start sm:self-auto shrink-0",
                testingVoice
                  ? "bg-rose-500 text-white shadow-md animate-pulse"
                  : "bg-teal-600 hover:bg-teal-700 text-white shadow-sm hover:shadow"
              )}
            >
              <Icon name={testingVoice ? "stop" : "volume_up"} size={16} />
              <span>{testingVoice ? "Detener prueba" : "Probar voz"}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
            <button
              type="button"
              onClick={() => handleVoiceModeChange('humanized')}
              className={cn(
                "p-3.5 rounded-xl border text-left transition-all flex items-start gap-3",
                voiceMode === 'humanized'
                  ? "border-teal-500 bg-teal-500/10 shadow-sm"
                  : "border-outline-variant/40 bg-surface hover:border-outline-variant"
              )}
            >
              <div className={cn(
                "w-4 h-4 rounded-full mt-0.5 border flex items-center justify-center shrink-0",
                voiceMode === 'humanized' ? "border-teal-600 bg-teal-600" : "border-outline"
              )}>
                {voiceMode === 'humanized' && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
              </div>
              <div>
                <p className="text-xs font-bold text-on-surface">{t('settings.neuralVoice')}</p>
                <p className="text-[11px] text-on-surface-variant leading-relaxed">
                  ElevenLabs (Voz Eric) y Neural en vivo. Máxima empatía y articulación clínica fluida.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleVoiceModeChange('device')}
              className={cn(
                "p-3.5 rounded-xl border text-left transition-all flex items-start gap-3",
                voiceMode === 'device'
                  ? "border-teal-500 bg-teal-500/10 shadow-sm"
                  : "border-outline-variant/40 bg-surface hover:border-outline-variant"
              )}
            >
              <div className={cn(
                "w-4 h-4 rounded-full mt-0.5 border flex items-center justify-center",
                voiceMode === 'device' ? "border-teal-600 bg-teal-600" : "border-outline"
              )}>
                {voiceMode === 'device' && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
              </div>
              <div>
                <p className="text-xs font-bold text-on-surface">{t('settings.deviceVoice')}</p>
                <p className="text-[11px] text-on-surface-variant leading-relaxed">
                  Sintetizador Web Speech del sistema operativo. Sin consumo de red, ideal para baja señal.
                </p>
              </div>
            </button>
          </div>
        </div>
      </GlassPanel>
    </div>
  );

  /* ══════════════════════════════════════════════════════════════
     NOTIFICACIONES
     ══════════════════════════════════════════════════════════════ */
  const NotificacionesTab: ReactNode = (
    <div className="space-y-6">
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
        <div className="blob-cyan absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
        <div className="relative space-y-5">
          <h3 className="font-semibold text-on-surface gradient-text-cyan">{t('settings.notifPrefs')}</h3>
          {[
            { icon: 'mail', color: 'text-primary', bg: 'bg-primary/10', title: 'Notificaciones por Email', desc: 'Recibe actualizaciones y recordatorios en tu correo', value: notifEmail, onChange: setNotifEmail },
            { icon: 'notifications_active', color: 'text-secondary', bg: 'bg-secondary-container/20', title: 'Notificaciones Push', desc: 'Recibe alertas en tiempo real en tu dispositivo incluso en segundo plano', value: notifPush && pushStatus.permission !== 'denied', onChange: handleTogglePush },
            { icon: 'volume_up', color: 'icon-accent-cyan', bg: 'bg-cyan-500/10', title: 'Sonido', desc: 'Reproduce un sonido al recibir notificaciones', value: notifSound, onChange: setNotifSound },
          ].map((item) => (
            <div key={item.title} className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className={`w-12 h-12 rounded-xl ${item.bg} flex items-center justify-center shrink-0`}>
                  <Icon name={item.icon} size={22} className={item.color} />
                </div>
                <div className="min-w-0">
                  <p className="font-medium text-on-surface">{item.title}</p>
                  <p className="text-sm text-on-surface-variant">{item.desc}</p>
                </div>
              </div>
              <Toggle value={item.value} onChange={item.onChange} label={item.title} />
            </div>
          ))}

          {/* Estado real Web Push & Prueba */}
          <div className="pt-3 border-t border-outline-variant/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className={cn(
                  'px-2.5 py-1 rounded-full font-semibold',
                  pushStatus.permission === 'granted'
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : pushStatus.permission === 'denied'
                    ? 'bg-error/15 text-error'
                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                )}
              >
                {pushStatus.permission === 'granted'
                  ? pushStatus.subscribed
                    ? 'Web Push activo (VAPID)'
                    : 'Permiso concedido en navegador'
                  : pushStatus.permission === 'denied'
                  ? 'Bloqueado en navegador'
                  : pushStatus.supported
                  ? 'Pendiente de autorización'
                  : 'No soportado en este navegador'}
              </span>
            </div>
            <button
              type="button"
              disabled={pushLoading || !pushStatus.supported}
              onClick={handleTestPush}
              className="px-4 py-2 rounded-xl bg-teal-600/10 hover:bg-teal-600/20 text-teal-700 dark:text-teal-300 text-xs font-semibold transition-all disabled:opacity-50"
            >
              {pushLoading ? 'Verificando...' : 'Probar notificación push'}
            </button>
          </div>
        </div>
      </GlassPanel>

      <EmailSystemStatusCard />
    </div>
  );

  /* ══════════════════════════════════════════════════════════════
     CUENTA
     ══════════════════════════════════════════════════════════════ */
  const CuentaTab: ReactNode = (
    <div className="space-y-4">
      {/* Información de cuenta */}
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
        <div className="blob-teal absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
        <div className="relative">
          <h3 className="font-semibold text-on-surface gradient-text-teal mb-4">{t('settings.accountInfo')}</h3>
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-surface-container-low/60 min-w-0">
              <div className="flex items-center gap-2 text-on-surface-variant shrink-0"><Icon name="alternate_email" size={18} /><span className="text-sm">{t('settings.emailLabel')}</span></div>
              <span className="font-medium text-on-surface text-sm truncate min-w-0 text-right">{user?.email || '—'}</span>
            </div>
            <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-surface-container-low/60 min-w-0">
              <div className="flex items-center gap-2 text-on-surface-variant shrink-0"><Icon name="badge" size={18} /><span className="text-sm">{t('settings.roleLabel')}</span></div>
              <span className="font-medium text-on-surface text-sm capitalize truncate min-w-0 text-right">{user?.role || '—'}</span>
            </div>
          </div>
        </div>
      </GlassPanel>

      {/* Seguridad */}
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
        <div className="blob-blue absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
        <div className="relative">
          <h3 className="font-semibold text-on-surface gradient-text-blue mb-4">{t('tr.seguridad')}</h3>
          <button
            onClick={() => { setPwError(null); setShowPasswordModal(true); }}
            className="premium-btn w-full bg-primary text-on-primary py-3 rounded-xl font-semibold flex items-center justify-center gap-2"
          >
            <Icon name="lock_reset" size={20} />{t('settings.changePassword')}</button>
        </div>
      </GlassPanel>

      {/* Zona de peligro */}
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden border border-error/20">
        <div className="blob-warm absolute -top-12 -right-12 w-32 h-32 opacity-15 pointer-events-none" />
        <div className="relative">
          <h3 className="font-semibold text-error mb-2">{t('settings.dangerZone')}</h3>
          <p className="text-sm text-on-surface-variant mb-4">{t('settings.dangerHint')}</p>
          <div className="space-y-3">
            <button
              onClick={() => { setDeleteError(null); setShowDeleteModal(true); }}
              className="premium-btn w-full bg-error/10 text-error py-3 rounded-xl font-semibold flex items-center justify-center gap-2 hover:bg-error/20 transition-colors border border-error/20"
            >
              <Icon name="delete_forever" size={20} />{t('tr.eliminar_cuenta')}</button>
            <button
              onClick={() => signOut()}
              className="premium-btn w-full bg-surface-container-low text-on-surface-variant py-3 rounded-xl font-semibold flex items-center justify-center gap-2 hover:bg-surface-container-high transition-colors"
            >
              <Icon name="logout" size={20} />{t('settings.signOut')}
            </button>
          </div>
        </div>
      </GlassPanel>
    </div>
  );

  /* ══════════════════════════════════════════════════════════════
     ACERCA DE
     ══════════════════════════════════════════════════════════════ */
  const AcercaDeTab: ReactNode = (
    <div className="space-y-4">
      {/* Versión */}
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
        <div className="blob-teal absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
        <div className="relative flex items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-primary/10 flex items-center justify-center breathe-teal">
            <Icon name="favorite" size={28} className="text-primary" filled />
          </div>
          <div>
            <h3 className="text-xl font-bold text-on-surface">FisioMirror</h3>
            <p className="text-sm text-on-surface-variant">{t('settings.version')}<span className="font-semibold text-primary">v2.0 – Prototipo</span></p>
          </div>
        </div>
      </GlassPanel>

      {/* Créditos de UI, Arquitectura, Documentación y Asesoría Clínica */}
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
        <div className="blob-cyan absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
        <div className="relative">
          <h3 className="font-semibold text-on-surface gradient-text-cyan mb-4">{t('settings.teamCredits')}</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[
              {
                icon: Code2,
                color: 'text-teal-700 dark:text-teal-300',
                bg: 'bg-teal-500/12',
                role: t('settings.creditArchitectRole'),
                name: t('settings.creditArchitectName'),
                desc: t('settings.creditArchitectDesc'),
              },
              {
                icon: Palette,
                color: 'text-sky-700 dark:text-sky-300',
                bg: 'bg-sky-500/12',
                role: t('settings.creditUiRole'),
                name: t('settings.creditUiName'),
                desc: t('settings.creditUiDesc'),
              },
              {
                icon: FileText,
                color: 'text-indigo-700 dark:text-indigo-300',
                bg: 'bg-indigo-500/12',
                role: t('settings.creditDocsRole'),
                name: t('settings.creditDocsName'),
                desc: t('settings.creditDocsDesc'),
              },
              {
                icon: Heart,
                color: 'text-emerald-700 dark:text-emerald-300',
                bg: 'bg-emerald-500/12',
                role: t('settings.creditClinicalRole'),
                name: t('settings.creditClinicalName'),
                desc: t('settings.creditClinicalDesc'),
              },
            ].map((item) => (
              <div key={item.name} className="flex items-start gap-3 p-3.5 rounded-xl bg-surface-container-low/70 border border-outline-variant/15">
                <div className={`w-10 h-10 rounded-xl ${item.bg} flex items-center justify-center shrink-0`}>
                  <item.icon size={20} className={item.color} />
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant">{item.role}</p>
                  <p className="font-bold text-on-surface text-sm mt-0.5">{item.name}</p>
                  <p className="text-xs text-on-surface-variant mt-1 leading-relaxed">{item.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </GlassPanel>

      {/* Enlaces */}
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
        <div className="blob-emerald absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
        <div className="relative space-y-3">
          <h3 className="font-semibold text-on-surface gradient-text-emerald mb-2">{t('tr.recursos')}</h3>
          <button
            onClick={() => setShowDocModal(true)}
            className="w-full flex items-center justify-between p-3 rounded-xl bg-surface-container-low/60 hover:bg-surface-container-high transition-colors group"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
                <FileText size={20} className="text-primary" />
              </div>
              <div className="text-left">
                <p className="font-medium text-on-surface text-sm">{t('settings.techDocs')}</p>
                <p className="text-xs text-on-surface-variant">{t('settings.techDocsSub')}</p>
              </div>
            </div>
            <Icon name="chevron_right" size={20} className="text-on-surface-variant group-hover:text-primary transition-colors" />
          </button>
          <button
            onClick={() => setShowLicModal(true)}
            className="w-full flex items-center justify-between p-3 rounded-xl bg-surface-container-low/60 hover:bg-surface-container-high transition-colors group"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-cyan-500/10 flex items-center justify-center">
                <Shield size={20} className="text-cyan-600" />
              </div>
              <div className="text-left">
                <p className="font-medium text-on-surface text-sm">{t('settings.licenses')}</p>
                <p className="text-xs text-on-surface-variant">{t('settings.licensesSub')}</p>
              </div>
            </div>
            <Icon name="chevron_right" size={20} className="text-on-surface-variant group-hover:text-primary transition-colors" />
          </button>
        </div>
      </GlassPanel>
    </div>
  );

  /* ══════════════════════════════════════════════════════════════
     AYUDA & FAQ
     ══════════════════════════════════════════════════════════════ */
  const AyudaTab: ReactNode = (
    <div className="space-y-4">
      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-xl bg-teal-500/10 flex items-center justify-center text-teal-600">
            <Smartphone size={24} />
          </div>
          <div>
            <h4 className="font-semibold text-on-surface">{t('settings.installIos')}</h4>
            <p className="text-xs text-on-surface-variant">{t('settings.installIosSub')}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PWAInstallButton />
          <button
            onClick={() => setShowIOSModal(true)}
            className="px-4 py-2.5 rounded-xl bg-primary/10 text-primary hover:bg-primary/20 font-semibold text-sm transition-all"
          >
            Ver Instrucciones iOS
          </button>
        </div>
      </GlassPanel>

      <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
        <div className="blob-teal absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
        <div className="relative">
          <HelpSection />
        </div>
      </GlassPanel>
    </div>
  );

  /* ══════════════════════════════════════════════════════════════
     CONTACTO
     ══════════════════════════════════════════════════════════════ */
  const ContactoTab: ReactNode = (
    <GlassPanel className="p-6 rounded-2xl relative overflow-hidden">
      <div className="blob-teal absolute -top-12 -right-12 w-32 h-32 opacity-20 pointer-events-none" />
      <div className="relative">
        <h3 className="font-semibold text-on-surface gradient-text-teal mb-2">{t('settings.contactChannels')}</h3>
        <p className="text-sm text-on-surface-variant mb-6">
          Comunícate con soporte clínico o con tu fisioterapeuta a través de cualquiera de nuestros canales oficiales:
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">
          <a
            href="https://wa.me/584124081077?text=Hola%20FisioMirror,%20necesito%20asistencia%20cl%C3%ADnica"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-3.5 p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-950 dark:text-emerald-200 hover:bg-emerald-500/20 transition-all hover:scale-[1.02]"
          >
            <div className="w-10 h-10 rounded-xl bg-emerald-500 text-white flex items-center justify-center shrink-0">
              <MessageCircle size={20} />
            </div>
            <div>
              <p className="font-bold text-sm">{t('tr.whatsapp_directo')}</p>
              <p className="text-xs opacity-80">+58 412 4081077</p>
            </div>
          </a>

          <a
            href="tel:+584124081077"
            className="flex items-center gap-3.5 p-4 rounded-2xl bg-teal-500/10 border border-teal-500/20 text-teal-950 dark:text-teal-200 hover:bg-teal-500/20 transition-all hover:scale-[1.02]"
          >
            <div className="w-10 h-10 rounded-xl bg-teal-600 text-white flex items-center justify-center shrink-0">
              <Phone size={20} />
            </div>
            <div>
              <p className="font-bold text-sm">{t('settings.phoneCall')}</p>
              <p className="text-xs opacity-80">+58 412 4081077</p>
            </div>
          </a>
        </div>

        <a
          href="mailto:fisioMirror@proton.me"
          className="premium-btn inline-flex items-center gap-3 px-6 py-3.5 rounded-xl font-semibold bg-primary text-on-primary hover:bg-primary/90 transition-colors shadow-glow-primary breathe-teal"
        >
          <Mail size={22} />
          {t('settings.sendEmail')}
        </a>
        <div className="mt-6 p-4 rounded-xl bg-surface-container-low/60 border border-outline-variant/20">
          <div className="flex items-center gap-2 text-on-surface-variant">
            <Icon name="mail" size={18} />
            <span className="text-sm">fisioMirror@proton.me</span>
          </div>
        </div>
      </div>
    </GlassPanel>
  );

  const tabs = [
    { id: 'apariencia', label: t('settings.appearance', 'Apariencia'), content: AparienciaTab },
    { id: 'accesibilidad', label: t('settings.accessibility', 'Accesibilidad'), content: AccesibilidadTab },
    { id: 'ayuda', label: t('navigation.help', 'Ayuda & FAQ'), content: AyudaTab },
    { id: 'notificaciones', label: t('settings.notifications', 'Notificaciones'), content: NotificacionesTab },
    { id: 'cuenta', label: t('settings.account', 'Cuenta'), content: CuentaTab },
    { id: 'acerca-de', label: t('settings.about', 'Acerca de'), content: AcercaDeTab },
    { id: 'contacto', label: t('settings.contact', 'Contacto'), content: ContactoTab },
  ];

  return (
    <div className="space-y-6 overflow-x-hidden">
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="flex items-center gap-4">
        <div className="w-14 h-14 rounded-2xl bg-primary/10 flex items-center justify-center breathe-teal">
          <Icon name="settings" size={28} className="text-primary animate-breathe-icon" />
        </div>
        <div>
          <h1 className="text-headline-lg-mobile lg:text-headline-lg font-bold gradient-text-editorial">{t('settings.title', 'Configuración')}</h1>
          <p className="text-on-surface-variant text-sm">{t('settings.subtitle', 'Personaliza tu experiencia en FisioMirror')}</p>
        </div>
      </motion.div>

      <AnimatedTabs tabs={tabs} />

      {/* Modales de confirmación */}
      {/* Modal: Cambiar contraseña */}
      <AnimatePresence>
        {showPasswordModal && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => setShowPasswordModal(false)}
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.9, opacity: 0 }}
              className="bg-surface rounded-2xl p-6 w-full max-w-md max-h-[90dvh] overflow-y-auto shadow-2xl border border-outline-variant/20"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-lg font-bold text-on-surface mb-4">{t('settings.changePassword')}</h3>
              {pwError && (
                <div className="mb-4 p-3 rounded-xl bg-red-50 dark:bg-red-900/25 border border-red-200 dark:border-red-800/40 text-xs font-medium text-red-600 dark:text-red-300">
                  {pwError}
                </div>
              )}
              <div className="space-y-4">
                <div>
                  <label className="text-sm font-medium text-on-surface-variant mb-1 block">{t('settings.currentPassword')}</label>
                  <div className="relative">
                    <input
                      type={showPwCurrent ? 'text' : 'password'}
                      value={pwCurrent}
                      onChange={(e) => { setPwCurrent(e.target.value); if (pwError) setPwError(null); }}
                      className="w-full px-4 py-3 pr-11 rounded-xl bg-surface-container-low border border-outline-variant/30 text-on-surface focus:outline-none focus:border-primary transition-colors"
                      placeholder="••••••••"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPwCurrent(!showPwCurrent)}
                      aria-label={showPwCurrent ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-on-surface p-1"
                    >
                      {showPwCurrent ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium text-on-surface-variant mb-1 block">{t('settings.newPassword')}</label>
                  <div className="relative">
                    <input
                      type={showPwNew ? 'text' : 'password'}
                      value={pwNew}
                      onChange={(e) => { setPwNew(e.target.value); if (pwError) setPwError(null); }}
                      className="w-full px-4 py-3 pr-11 rounded-xl bg-surface-container-low border border-outline-variant/30 text-on-surface focus:outline-none focus:border-primary transition-colors"
                      placeholder={t('settings.minChars')}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPwNew(!showPwNew)}
                      aria-label={showPwNew ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-on-surface p-1"
                    >
                      {showPwNew ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                  <p className="text-[11px] text-on-surface-variant mt-1">Mín. 8 caracteres, mayúscula, número y carácter especial</p>
                </div>
                <div>
                  <label className="text-sm font-medium text-on-surface-variant mb-1 block">{t('settings.confirmNewPassword')}</label>
                  <div className="relative">
                    <input
                      type={showPwConfirm ? 'text' : 'password'}
                      value={pwConfirm}
                      onChange={(e) => { setPwConfirm(e.target.value); if (pwError) setPwError(null); }}
                      className="w-full px-4 py-3 pr-11 rounded-xl bg-surface-container-low border border-outline-variant/30 text-on-surface focus:outline-none focus:border-primary transition-colors"
                      placeholder="••••••••"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPwConfirm(!showPwConfirm)}
                      aria-label={showPwConfirm ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-on-surface p-1"
                    >
                      {showPwConfirm ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>
              </div>
              <div className="flex gap-3 mt-6">
                <button onClick={() => { setShowPasswordModal(false); setPwError(null); }} className="flex-1 py-3 rounded-xl bg-surface-container-low text-on-surface-variant font-semibold hover:bg-surface-container-high transition-colors">{t('settings.cancel')}</button>
                <button onClick={handlePasswordChange} disabled={pwLoading} className="flex-1 py-3 rounded-xl bg-primary text-on-primary font-semibold hover:bg-primary/90 transition-colors disabled:opacity-50">{pwLoading ? 'Guardando...' : 'Guardar'}</button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modal: Eliminar cuenta */}
      <AnimatePresence>
        {showDeleteModal && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => { setShowDeleteModal(false); setDeleteError(null); }}
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.9, opacity: 0 }}
              className="bg-surface rounded-2xl p-6 w-full max-w-md max-h-[90dvh] overflow-y-auto shadow-2xl border border-error/20"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-3 mb-4">
                <div className="w-12 h-12 rounded-xl bg-error/10 flex items-center justify-center shrink-0">
                  <Icon name="warning" size={24} className="text-error" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-error">{t('settings.deleteAccountTitle')}</h3>
                  <p className="text-sm text-on-surface-variant">{t('settings.irreversible')}</p>
                </div>
              </div>
              <p className="text-sm text-on-surface-variant mb-4">{t('settings.deleteWarning')}</p>
              {deleteError && (
                <div className="mb-3 p-3 rounded-xl bg-red-50 dark:bg-red-900/25 border border-red-200 dark:border-red-800/40 text-xs font-medium text-red-600 dark:text-red-300">
                  {deleteError}
                </div>
              )}
              <div>
                <label className="text-sm font-medium text-on-surface-variant mb-1 block">{t('settings.confirmWithPassword')}</label>
                <div className="relative">
                  <input
                    type={showDeletePw ? 'text' : 'password'}
                    value={deletePassword}
                    onChange={(e) => { setDeletePassword(e.target.value); if (deleteError) setDeleteError(null); }}
                    className="w-full px-4 py-3 pr-11 rounded-xl bg-surface-container-low border border-outline-variant/30 text-on-surface focus:outline-none focus:border-error transition-colors"
                    placeholder="••••••••"
                  />
                  <button
                    type="button"
                    onClick={() => setShowDeletePw(!showDeletePw)}
                    aria-label={showDeletePw ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-on-surface p-1"
                  >
                    {showDeletePw ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>
              <div className="flex gap-3 mt-6">
                <button onClick={() => { setShowDeleteModal(false); setDeleteError(null); }} className="flex-1 py-3 rounded-xl bg-surface-container-low text-on-surface-variant font-semibold hover:bg-surface-container-high transition-colors">{t('settings.cancel')}</button>
                <button onClick={handleDeleteAccount} disabled={deleteLoading} className="flex-1 py-3 rounded-xl bg-error text-white font-semibold hover:bg-error/90 transition-colors disabled:opacity-50">{deleteLoading ? t('settings.deletingAccount') : t('settings.deleteConfirmBtn')}</button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modal: Documentación técnica */}
      <AnimatePresence>
        {showDocModal && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => setShowDocModal(false)}
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.9, opacity: 0 }}
              className="bg-surface rounded-2xl p-6 w-full max-w-2xl shadow-2xl border border-outline-variant/20 max-h-[80vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-3 mb-4">
                <div className="w-12 h-12 rounded-xl bg-primary/10 flex items-center justify-center">
                  <BookOpen size={24} className="text-primary" />
                </div>
                <h3 className="text-lg font-bold text-on-surface">{t('settings.techDocs')}</h3>
              </div>
              <div className="space-y-4 text-sm text-on-surface-variant leading-relaxed">
                <div>
                  <h4 className="font-semibold text-on-surface mb-1">{t('settings.systemArch')}</h4>
                  <p>{t('settings.systemArchDesc')}</p>
                </div>
                <div>
                  <h4 className="font-semibold text-on-surface mb-1">{t('settings.coreTech')}</h4>
                  <ul className="list-disc list-inside space-y-1">
                    <li>React 18 + TypeScript + Vite</li>
                    <li>{t('settings.techTailwind')}</li>
                    <li>Supabase (PostgreSQL, Auth, Edge Functions, Storage)</li>
                    <li>{t('settings.techMediapipe')}</li>
                    <li>{t('settings.techMotion')}</li>
                    <li>{t('settings.techPdf')}</li>
                  </ul>
                </div>
                <div>
                  <h4 className="font-semibold text-on-surface mb-1">{t('settings.mainFlowsTitle')}</h4>
                  <ul className="list-disc list-inside space-y-1">
                    <li>{t('settings.archAuth')}</li>
                    <li>{t('settings.archCalib')}</li>
                    <li>{t('settings.archAr')}</li>
                    <li>{t('settings.archReports')}</li>
                  </ul>
                </div>
              </div>
              <button onClick={() => setShowDocModal(false)} className="w-full mt-6 py-3 rounded-xl bg-primary text-on-primary font-semibold hover:bg-primary/90 transition-colors">{t('settings.close')}</button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modal: Licencias */}
      <AnimatePresence>
        {showLicModal && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => setShowLicModal(false)}
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.9, opacity: 0 }}
              className="bg-surface rounded-2xl p-6 w-full max-w-2xl shadow-2xl border border-outline-variant/20 max-h-[80vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-3 mb-4">
                <div className="w-12 h-12 rounded-xl bg-cyan-500/10 flex items-center justify-center">
                  <Shield size={24} className="text-cyan-600" />
                </div>
                <h3 className="text-lg font-bold text-on-surface">{t('settings.licenses')}</h3>
              </div>
              <div className="space-y-2">
                {[
                  { name: 'React', version: '18.3.1', license: 'MIT' },
                  { name: 'TypeScript', version: '5.5.3', license: 'Apache 2.0' },
                  { name: 'Vite', version: '5.4.0', license: 'MIT' },
                  { name: 'Tailwind CSS', version: '3.4.0', license: 'MIT' },
                  { name: 'Supabase JS', version: '2.45.0', license: 'MIT' },
                  { name: 'MediaPipe Tasks Vision', version: '0.10.0', license: 'Apache 2.0' },
                  { name: 'Framer Motion', version: '11.3.0', license: 'MIT' },
                  { name: 'Lucide React', version: '0.400.0', license: 'ISC' },
                  { name: 'jsPDF', version: '2.5.1', license: 'MIT' },
                  { name: 'HTML2Canvas', version: '1.4.1', license: 'MIT' },
                  { name: 'Recharts', version: '2.12.0', license: 'MIT' },
                  { name: 'Zustand', version: '4.5.0', license: 'MIT' },
                  { name: 'Canvas Confetti', version: '1.9.0', license: 'ISC' },
                ].map((lib) => (
                  <div key={lib.name} className="flex items-center justify-between p-3 rounded-xl bg-surface-container-low/60">
                    <div className="flex items-center gap-3">
                      <Code2 size={18} className="text-on-surface-variant" />
                      <div>
                        <p className="font-medium text-on-surface text-sm">{lib.name}</p>
                        <p className="text-xs text-on-surface-variant">v{lib.version}</p>
                      </div>
                    </div>
                    <span className="px-3 py-1 rounded-full text-xs font-semibold bg-primary/10 text-primary">{lib.license}</span>
                  </div>
                ))}
              </div>
              <button onClick={() => setShowLicModal(false)} className="w-full mt-6 py-3 rounded-xl bg-primary text-on-primary font-semibold hover:bg-primary/90 transition-colors">{t('settings.close')}</button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modal: Instalación en iOS */}
      <IOSInstallModal isOpen={showIOSModal} onClose={() => setShowIOSModal(false)} />
    </div>
  );
}
