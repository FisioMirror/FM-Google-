import { type ReactNode, useCallback, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Video, Phone, MessageCircle, Mail, Bot, Home, Dumbbell, Activity, User, Settings, X, Bell, Sun, Moon, LogOut, Menu } from 'lucide-react';
import { Icon } from './ui/Icon';
import { HelpGuideButton, ContextualFAQCard } from './ui/HelpGuideButton';
import { BackButton } from './ui/BackButton';

import { FloatingMenu, type FloatingMenuItem } from './ui/FloatingMenu';
import { PhysiChatbot } from './ui/PhysiChatbot';
import { LegalModal, type LegalDocType } from './ui/LegalModal';
import { useAuthStore } from '../stores/authStore';
import { useTheme } from '../context/themeApi';
import { useToast } from './ui/toastApi';
import { supabase, supabaseUrl, supabaseAnonKey } from '../lib/supabase';
import { cn } from '../lib/utils';
import MascotAnimation from './ui/MascotAnimation';
import { NotificationDrawer } from './notifications/NotificationDrawer';
import { useRealtimeNotifications } from '../hooks/useRealtimeNotifications';
import { initGlobalPresence, updatePresenceStatus } from '../lib/presenceService';
import { notifyVideoCall } from '../lib/notificationService';
import { useTranslation } from 'react-i18next';
import { changeAppLanguage, normalizeLanguage, type SupportedLanguage } from '../i18n';

interface PatientLayoutProps {
  children: ReactNode;
}

export function PatientLayout({ children }: PatientLayoutProps) {
  const { t, i18n } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const signOut = useAuthStore((s) => s.signOut);
  const { theme, toggleTheme } = useTheme();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const activeLanguage = normalizeLanguage(i18n.language);

  const primaryNavItems = [
    { to: '/dashboard-paciente', label: t('navigation.dashboard', 'Inicio'), icon: Home, accent: 'teal' },
    { to: '/exercises', label: t('navigation.exercises', 'Ejercicios'), icon: Dumbbell, accent: 'cyan' },
    { to: '/stats', label: t('navigation.stats', 'Progreso'), icon: Activity, accent: 'emerald' },
    { to: '/ai-assistant', label: t('navigation.aiAssistant', 'Physi IA'), icon: Bot, accent: 'blue' },
  ];

  const secondaryNavItems = [
    { to: '/profile', label: t('navigation.profile', 'Perfil'), icon: User, accent: 'teal' },
    { to: '/settings', label: t('navigation.settings', 'Configuración'), icon: Settings, accent: 'teal' },
  ];

  const navItems = [...primaryNavItems, ...secondaryNavItems];

  const breadcrumbMap: Record<string, string> = {
    '/dashboard-paciente': t('navigation.dashboard', 'Inicio'),
    '/exercises': t('navigation.exercises', 'Ejercicios'),
    '/stats': t('navigation.stats', 'Progreso'),
    '/ai-assistant': 'Physi',
    '/profile': t('navigation.profile', 'Perfil'),
    '/settings': t('navigation.settings', 'Configuración'),
  };
  const [showLogout, setShowLogout] = useState(false);
  const [legalModal, setLegalModal] = useState<LegalDocType | null>(null);
  const [therapistPhone, setTherapistPhone] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem('patient-sidebar-collapsed') === 'true');
  const [showNotifications, setShowNotifications] = useState(false);
  const [physiChatOpen, setPhysiChatOpen] = useState(false);
  const { unreadCount } = useRealtimeNotifications(user?.id);
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  useEffect(() => {
    localStorage.setItem('patient-sidebar-collapsed', String(sidebarCollapsed));
  }, [sidebarCollapsed]);

  const sidebarWidth = sidebarCollapsed ? 64 : 256;
  const currentCrumb = breadcrumbMap[location.pathname] || 'Inicio';

  const loadTherapistPhone = useCallback(async () => {
    if (!user?.id) return;
    try {
      const { data: link } = await supabase
        .from('pacientes_terapeutas')
        .select('terapeuta_id')
        .eq('paciente_id', user.id)
        .maybeSingle();
      if (link?.terapeuta_id) {
        const { data: fisio } = await supabase
          .from('profiles')
          .select('telefono')
          .eq('id', link.terapeuta_id)
          .maybeSingle();
        if (fisio?.telefono) setTherapistPhone(fisio.telefono);
      }
    } catch {
      // phone unavailable
    }
    setTherapistPhone((prev) => prev || '+584124081077');
  }, [user]);


  useEffect(() => {
    loadTherapistPhone();
  }, [loadTherapistPhone]);

  // Inicializar Presencia Realtime en Supabase
  useEffect(() => {
    if (user?.id) {
      initGlobalPresence({
        id: user.id,
        role: user.role || 'paciente',
        full_name: user.full_name || 'Paciente',
      });
    }
  }, [user?.id, user?.role, user?.full_name]);

  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);


  const handleSignOut = () => {
    signOut();
    toast.info('Sesión cerrada');
    navigate('/login');
  };

  const quickActionItems: FloatingMenuItem[] = [
    {
      label: 'Videollamada',
      icon: <Video size={20} className="text-primary" />,
      onClick: async () => {
        if (!user?.id) { toast.info('No hay sesión activa'); return; }
        try {
          const { data: vinculacion } = await supabase
            .from('pacientes_terapeutas')
            .select('terapeuta_id')
            .eq('paciente_id', user.id)
            .maybeSingle();
          if (!vinculacion?.terapeuta_id) {
            toast.error('No tienes un fisioterapeuta asignado');
            return;
          }
          const fisioId = vinculacion.terapeuta_id;
          const jitsiUrl = `https://meet.jit.si/FisioMirror-${user.id}-${fisioId}`;
          window.open(jitsiUrl, '_blank');
          updatePresenceStatus('videoconsulta', window.location.pathname);

          // Notificar directamente al fisioterapeuta vía Supabase
          await notifyVideoCall({
            targetUserId: fisioId,
            callerName: user.full_name || 'Tu paciente',
            meetLink: jitsiUrl,
          });

            // Intento complementario de Edge Function si existe
            try {
              await fetch(`${supabaseUrl}/functions/v1/send-notification`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'Authorization': `Bearer ${supabaseAnonKey}`,
                },
              body: JSON.stringify({
                fisio_id: fisioId,
                type: 'videollamada',
                title: 'Videollamada entrante',
                message: `${user.full_name || 'Tu paciente'} quiere iniciar una videollamada`,
                link: jitsiUrl,
              }),
            });
          } catch {
            // opcional
          }
          toast.success('Videollamada iniciada. Notificación enviada en tiempo real.');
        } catch {
          toast.error('No se pudo iniciar la videollamada');
        }
      },
    },
    {
      label: 'Llamada',
      icon: <Phone size={20} className="text-primary" />,
      onClick: () => {
        if (therapistPhone) {
          window.location.href = `tel:${therapistPhone}`;
        } else {
          toast.info('No hay número de teléfono registrado');
        }
      },
    },
    {
      label: 'WhatsApp',
      icon: <MessageCircle size={20} className="text-primary" />,
      onClick: () => {
        if (therapistPhone) {
          const clean = therapistPhone.replace(/\D/g, '');
          window.open(`https://wa.me/${clean}`, '_blank');
        } else {
          toast.info('No hay número de WhatsApp registrado');
        }
      },
    },
    {
      label: 'Mensaje',
      icon: <Mail size={20} className="text-primary" />,
      onClick: () => {
        if (therapistPhone) {
          window.location.href = `sms:${therapistPhone}`;
        } else {
          toast.info('No hay número de teléfono registrado');
        }
      },
    },
  ];

  const renderBottomActions = (collapsed: boolean, onNavAway?: () => void) => (
    <div className={cn('shrink-0 border-t border-teal-100 dark:border-slate-800 p-3', collapsed ? 'flex flex-col items-center gap-2' : 'space-y-3')}>
      {!collapsed && (
        <div className="rounded-2xl bg-teal-50/80 dark:bg-slate-800/80 p-3 flex items-center gap-3 border border-teal-100/50 dark:border-slate-700/50">
          <div className="w-10 h-10 rounded-full bg-teal-500 flex items-center justify-center text-white font-bold text-sm overflow-hidden shrink-0 shadow-xs relative">
            {user?.avatar_url ? (
              <img src={user.avatar_url} alt="" className="w-full h-full object-cover" />
            ) : (
              user?.full_name?.charAt(0) || 'P'
            )}
            <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-emerald-500 border-2 border-white dark:border-slate-900" />
          </div>
          <div className="min-w-0">
            <p className="font-bold text-sm text-slate-900 dark:text-slate-100 truncate">{user?.full_name || 'Paciente'}</p>
            <div className="flex items-center gap-1.5 mt-0.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
              <p className="text-[10px] text-teal-600 dark:text-teal-400 uppercase tracking-wider font-semibold">{t('play.active')}</p>
            </div>
          </div>
        </div>
      )}
      <div className={cn(collapsed ? 'flex flex-col items-center gap-2' : 'flex items-center justify-between px-1')}>
        <button
          onClick={toggleTheme}
          className="p-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-teal-50 dark:hover:bg-slate-800 hover:text-teal-600 dark:hover:text-teal-400 transition-colors"
          aria-label={t('play.theme')}
        >
          {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        </button>
        <button
          onClick={() => { onNavAway?.(); setShowNotifications((v) => !v); }}
          className="relative p-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-teal-50 dark:hover:bg-slate-800 hover:text-teal-600 dark:hover:text-teal-400 transition-colors"
          aria-label={`Notificaciones, ${unreadCount} sin leer`}
        >
          <Bell size={18} />
          {unreadCount > 0 && (
            <span className="absolute top-1 right-1 min-w-[16px] h-[16px] bg-red-500 rounded-full text-white text-[9px] font-bold flex items-center justify-center px-1">
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          )}
        </button>
        <button
          onClick={() => { onNavAway?.(); setShowLogout(true); }}
          className="p-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-red-50 dark:hover:bg-red-900/30 hover:text-red-600 dark:hover:text-red-400 transition-colors"
          aria-label={t('play.logout')}
        >
          <LogOut size={18} />
        </button>
      </div>
    </div>
  );

  const sidebarContent = (collapsed: boolean, opts?: { onNavigate?: () => void; showToggle?: boolean }) => (
    <>
      <div className="flex items-center px-4 h-16 border-b border-teal-100/60 dark:border-slate-800/80 shrink-0 relative">
        {!collapsed ? (
          <div className="flex items-center gap-3 min-w-0 pr-6">
            <div className="flex flex-col min-w-0">
              <h1 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight leading-tight whitespace-nowrap">FisioMirror</h1>
              <p className="text-[10px] uppercase tracking-wider text-teal-600 dark:text-teal-400 font-bold whitespace-nowrap">{t('play.portal')}</p>
            </div>
          </div>
        ) : (
          <div className="w-full flex justify-center">
            <span className="text-sm font-extrabold tracking-tight text-teal-600 dark:text-teal-400 select-none">FM</span>
          </div>
        )}
        {opts?.showToggle && (
          <button
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            aria-label={sidebarCollapsed ? 'Expandir menú' : 'Colapsar menú'}
            className="hidden lg:flex absolute top-1/2 -translate-y-1/2 right-2 w-6 h-6 rounded-full bg-primary text-on-primary items-center justify-center text-xs shadow-md hover:scale-110 transition-transform z-10"
          >
            <Icon name={sidebarCollapsed ? 'chevron_right' : 'chevron_left'} size={14} />
          </button>
        )}
      </div>
      <nav className="flex-1 flex flex-col gap-1 p-2.5 overflow-y-auto overflow-x-hidden">
        {navItems.map((item) => {
          const IconComp = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={opts?.onNavigate}
              className={({ isActive }) =>
                cn(
                  'group relative flex items-center rounded-xl transition-all duration-200 select-none',
                  collapsed ? 'justify-center p-2.5 my-1' : 'gap-3 px-3.5 py-2.5 my-0.5',
                  isActive
                    ? 'text-teal-700 dark:text-teal-300 font-bold'
                    : 'text-slate-600 dark:text-slate-300 font-medium hover:text-slate-900 dark:hover:text-white'
                )
              }
              title={collapsed ? item.label : undefined}
            >
              {({ isActive }) => (
                <>
                  {isActive && (
                    <motion.div
                      layoutId="active-patient-nav-indicator"
                      className="absolute inset-0 rounded-xl bg-gradient-to-r from-teal-500/15 via-emerald-500/10 to-transparent border border-teal-400/30 dark:border-teal-500/30 -z-10 shadow-xs"
                      transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                    />
                  )}
                  <div
                    className={cn(
                      'w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105',
                      isActive
                        ? 'bg-teal-500 text-white shadow-sm shadow-teal-500/25'
                        : 'bg-slate-100 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 group-hover:bg-teal-50 dark:group-hover:bg-slate-700/80 group-hover:text-teal-600 dark:group-hover:text-teal-400'
                    )}
                  >
                    <IconComp size={18} />
                  </div>
                  {!collapsed && <span className="text-sm truncate flex-1">{item.label}</span>}
                </>
              )}
            </NavLink>
          );
        })}
      </nav>
      {renderBottomActions(collapsed, opts?.onNavigate)}
    </>
  );

  const desktopSidebar = (
    <aside
      data-sidebar="left"
      className="fixed left-0 top-0 h-[100dvh] z-40 flex flex-col bg-white dark:bg-slate-900 border-r border-slate-200/70 dark:border-slate-800 text-slate-900 dark:text-slate-200 transition-all duration-300 overflow-hidden"
      style={{ width: `${sidebarWidth}px` }}
    >
      {sidebarContent(sidebarCollapsed, { showToggle: true })}
    </aside>
  );

  return (
    <div className="flex flex-col lg:flex-row h-[100dvh] w-full max-w-full overflow-x-hidden overflow-hidden bg-background text-on-surface relative" style={{ ['--patient-sidebar-w' as string]: `${sidebarWidth}px`, ['--app-sidebar-w' as string]: `${sidebarWidth}px` }}>
      {/* Ambient Clinical Pastel Mesh Glow (Celeste, Menta y Lavanda suave) */}
      <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden">
        <div className="absolute -top-32 left-1/4 w-96 h-96 rounded-full bg-teal-400/10 dark:bg-teal-500/10 blur-[110px]" />
        <div className="absolute top-1/3 -right-20 w-80 h-80 rounded-full bg-sky-400/10 dark:bg-sky-500/10 blur-[100px]" />
        <div className="absolute -bottom-24 left-1/3 w-96 h-96 rounded-full bg-indigo-400/8 dark:bg-indigo-500/8 blur-[120px]" />
      </div>

      {/* Desktop sidebar navigation wrapper */}
      <div
        className="hidden lg:block shrink-0 h-full relative z-30 transition-all duration-300"
        style={{ width: `${sidebarWidth}px` }}
      >
        {desktopSidebar}
      </div>

      {/* Mobile sidebar drawer (slide-in from left with smooth glassmorphism) */}
      <AnimatePresence>
        {sidebarOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setSidebarOpen(false)}
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-sm z-50 lg:hidden flex"
          >
            <motion.div
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ type: 'spring', damping: 28, stiffness: 320 }}
              onClick={(e) => e.stopPropagation()}
              className="h-full w-72 max-w-[85vw] pl-[env(safe-area-inset-left,0px)] flex flex-col bg-white dark:bg-slate-900 border-r border-slate-200/70 dark:border-slate-800 text-slate-900 dark:text-slate-100 rounded-r-3xl shadow-2xl overflow-hidden"
            >
              <div className="p-4 flex items-center justify-between border-b border-teal-100/60 dark:border-slate-800">
                <div className="flex items-center gap-3">
                  <div>
                    <h2 className="text-base font-extrabold text-slate-900 dark:text-white leading-tight">FisioMirror</h2>
                    <p className="text-[10px] uppercase tracking-wider text-teal-600 dark:text-teal-400 font-bold">{t('play.portal')}</p>
                  </div>
                </div>
                <button
                  onClick={() => setSidebarOpen(false)}
                  className="p-2 rounded-xl text-slate-500 hover:text-slate-800 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  aria-label={t('play.closeMenu')}
                >
                  <X size={20} />
                </button>
              </div>
              <nav className="flex-1 px-3 py-3 space-y-1 overflow-y-auto">
                {navItems.map((item) => {
                  const IconComp = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      onClick={() => setSidebarOpen(false)}
                      className={({ isActive }) =>
                        cn(
                          'group relative flex items-center gap-3 px-3.5 py-2.5 my-0.5 rounded-xl transition-all duration-200 select-none',
                          isActive
                            ? 'text-teal-700 dark:text-teal-300 font-bold bg-teal-500/10'
                            : 'text-slate-600 dark:text-slate-300 font-medium hover:text-slate-900 dark:hover:text-white hover:bg-slate-100/60 dark:hover:bg-slate-800/60'
                        )
                      }
                    >
                      <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                        <IconComp size={18} />
                      </div>
                      <span className="text-sm truncate flex-1">{item.label}</span>
                    </NavLink>
                  );
                })}
              </nav>
              {renderBottomActions(false, () => setSidebarOpen(false))}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main content area with sticky header */}
      <main className="flex-1 min-w-0 flex flex-col w-full h-full overflow-hidden" data-scroll-root>
        {/* Sticky header — mobile (hamburger + title + actions) and desktop (breadcrumb + actions) */}
        <header className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-md sticky top-0 z-20 w-full min-w-0 flex items-center justify-between pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] sm:pl-[max(1.5rem,env(safe-area-inset-left))] sm:pr-[max(1.5rem,env(safe-area-inset-right))] h-16 border-b border-slate-200/80 dark:border-slate-800 shadow-xs shrink-0 gap-2 sm:gap-4">
          {/* Left: hamburger + back button + section title */}
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
            <button
              onClick={() => {
                if (window.innerWidth >= 1024) {
                  setSidebarCollapsed(!sidebarCollapsed);
                } else {
                  setSidebarOpen(true);
                }
              }}
              aria-label={t('play.openMenu', 'Menú')}
              title={sidebarCollapsed ? 'Expandir menú lateral' : 'Colapsar / Abrir menú lateral'}
              className="text-slate-700 dark:text-slate-200 shrink-0 p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/40"
            >
              <Menu size={22} className="text-teal-600 dark:text-teal-400" />
            </button>
            <BackButton />
            {/* Title / Section */}
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-slate-900 dark:text-white font-extrabold text-sm sm:text-base truncate">
                {currentCrumb}
              </span>
              <span className="hidden xl:inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-teal-500/10 text-teal-700 dark:text-teal-300 border border-teal-500/20 shrink-0">
                Paciente
              </span>
            </div>
          </div>
          {/* Right: actions — all buttons directly in header */}
          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            <HelpGuideButton /><div className={`online-indicator is-${isOnline ? 'online' : 'offline'} hidden md:inline-flex`}>
              <span className="dot" />
              <span>{isOnline ? t('common.online', 'En línea') : t('common.offline', 'Sin conexión')}</span>
            </div>
            <button
              onClick={() => setShowNotifications((v) => !v)}
              className="relative text-on-surface-variant hover:text-primary transition-colors active-scale p-1 sm:p-2 rounded-full"
              aria-label={`Notificaciones, ${unreadCount} sin leer`}
            >
              <Icon name="notifications" size={20} />
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-[16px] bg-error rounded-full text-white text-[9px] font-bold flex items-center justify-center px-1">{unreadCount > 9 ? '9+' : unreadCount}</span>
              )}
            </button>
            <select
              value={activeLanguage}
              onChange={(e) => changeAppLanguage(e.target.value as SupportedLanguage)}
              aria-label={t('common.changeLanguage', 'Cambiar idioma')}
              title={t('common.changeLanguage', 'Cambiar idioma')}
              className="shrink-0 w-10 appearance-none cursor-pointer rounded-lg border border-primary/30 bg-surface/80 px-0 py-1 text-center text-[11px] font-bold uppercase tracking-wider text-primary outline-none transition-colors hover:border-primary/60 focus:ring-2 focus:ring-primary/40 dark:bg-slate-900/80"
            >
              <option value="es">ES</option>
              <option value="en">EN</option>
              <option value="pt">PT</option>
            </select>
            <button
              onClick={toggleTheme}
              className="text-on-surface-variant hover:text-primary transition-colors active-scale p-1 sm:p-2 rounded-full"
              aria-label={t('common.changeTheme', 'Cambiar tema')}
            >
              <Icon name={theme === 'dark' ? 'light_mode' : 'dark_mode'} size={20} />
            </button>
            <button
              onClick={() => setPhysiChatOpen(true)}
              className="p-1 sm:p-2 rounded-xl text-on-surface-variant hover:text-primary hover:bg-primary/5 transition-colors active-scale flex items-center gap-1.5"
              aria-label={t('play.openPhysi')}
              title={t('play.physiChat')}
            >
              <Bot size={20} className="text-primary" />
              <span className="hidden xl:inline text-xs font-semibold text-primary">
                {t('navigation.chatbotPhysi', 'Chatbot Physi')}
              </span>
            </button>
            <button
              onClick={() => setShowLogout(true)}
              className="hidden sm:inline-flex text-on-surface-variant hover:text-error transition-colors active-scale p-1 sm:p-2 rounded-full"
              aria-label={t('play.logout')}
            >
              <Icon name="logout" size={20} />
            </button>
          </div>
        </header>
        {/* Scrollable content with clean spacing */}
        <div
          data-scroll-body
          className={cn(
            'flex-1 w-full min-w-0 overflow-y-auto overflow-x-hidden overscroll-contain pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] sm:pl-[max(1.5rem,env(safe-area-inset-left))] sm:pr-[max(1.5rem,env(safe-area-inset-right))] bg-teal-50/20 dark:bg-slate-950/20',
            location.pathname === '/ai-assistant'
              ? 'pt-3 sm:pt-4 pb-[max(5rem,calc(4rem+env(safe-area-inset-bottom)))] space-y-4 lg:p-5 lg:pb-5'
              : 'pt-5 sm:pt-7 pb-[max(5.5rem,calc(4.5rem+env(safe-area-inset-bottom)))] space-y-6 sm:space-y-8 lg:p-10 lg:pb-10'
          )}
        >
          {children}
          <ContextualFAQCard className="w-full" />
        </div>

        {/* Desktop footer */}
        <footer className="hidden lg:flex pt-6 pb-6 px-8 justify-between text-outline text-xs border-t divider-teal shrink-0">
          <span>&copy; 2026 FisioMirror</span>
          <div className="flex gap-4">
            <button onClick={() => setLegalModal('consent')} className="transition-colors hover:text-primary">{t('play.consent')}</button>
            <button onClick={() => setLegalModal('terms')} className="transition-colors hover:text-primary">{t('play.terms')}</button>
            <button onClick={() => setLegalModal('privacy')} className="transition-colors hover:text-primary">{t('play.privacy')}</button>
          </div>
        </footer>
      </main>

      {/* Botón de acción flotante — oculto en la página de chat de Physi */}
      {location.pathname !== '/ai-assistant' && createPortal(
        <FloatingMenu
          items={quickActionItems}
          ariaLabel="Acciones del paciente"
          className="fab-anchor fixed bottom-[calc(1.5rem+env(safe-area-inset-bottom))] right-[max(1.5rem,env(safe-area-inset-right))] z-40"
        />,
        document.body
      )}

      {/* Centro de Notificaciones Clínico Avanzado */}
      <NotificationDrawer
        isOpen={showNotifications}
        onClose={() => setShowNotifications(false)}
        userId={user?.id}
      />

      {/* Logout modal with mascot */}
      <AnimatePresence>
        {showLogout && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30 backdrop-blur-sm"
            onClick={() => setShowLogout(false)}
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="glass-panel rounded-3xl p-8 max-w-sm w-full mx-4 text-center max-h-[90dvh] overflow-y-auto"
            >
              <MascotAnimation type="goodbye" size="md" className="mx-auto mb-4" />
              <h3 className="font-headline-lg text-headline-lg gradient-text-editorial mb-2">{t('navigation.logoutConfirm', '¿Cerrar sesión?')}</h3>
              <p className="text-on-surface-variant text-sm mb-6">{t('navigation.logoutConfirmDesc', 'Tendrás que volver a ingresar tu token para acceder.')}</p>
              <div className="flex gap-3">
                <button
                  onClick={() => setShowLogout(false)}
                  className="flex-1 py-3 rounded-xl bg-surface-variant/40 text-on-surface-variant font-bold hover:bg-surface-variant/60 transition-all"
                >
                  {t('common.cancel', 'Cancelar')}
                </button>
                <button
                  onClick={handleSignOut}
                  className="flex-1 py-3 rounded-xl bg-error text-on-error font-bold hover:scale-[0.98] transition-all"
                >
                  {t('common.logout', 'Cerrar sesión')}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <LegalModal isOpen={legalModal !== null} onClose={() => setLegalModal(null)} type={legalModal ?? 'privacy'} />

      <PhysiChatbot isOpen={physiChatOpen} onClose={() => setPhysiChatOpen(false)} />
    </div>
  );
}
