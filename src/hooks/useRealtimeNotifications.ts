import { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import {
  AppNotification,
  DEMO_NOTIF_UPDATED_EVENT,
  fetchNotifications,
  getDemoUserAliases,
  getUnreadCount,
  isDemoNotifUser,
  markAsRead as apiMarkAsRead,
  markAllAsRead as apiMarkAllAsRead,
  deleteNotification as apiDeleteNotification,
  playNotificationSound,
} from '../lib/notificationService';
import {
  isPushPreferenceEnabled,
  showServiceWorkerNotification,
  syncAppBadge,
} from '../lib/pushNotifications';
import { useToast } from '../components/ui/toastApi';

export type NotificationFilter = 'todas' | 'no_leidas' | 'clinica' | 'seguridad';

interface RealtimeSharedState {
  userId: string | null;
  notifications: AppNotification[];
  unreadCount: number;
  loading: boolean;
}

let sharedState: RealtimeSharedState = {
  userId: null,
  notifications: [],
  unreadCount: 0,
  loading: false,
};

let activeChannel: any = null;
let activeChannelTopic: string | null = null;
let activeDemoUid: string | null = null;
let demoCleanup: (() => void) | null = null;
let activeSubscriberCount = 0;
let teardownTimer: ReturnType<typeof setTimeout> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;

const stateListeners = new Set<(state: RealtimeSharedState) => void>();
const toastCallbacks = new Set<(title: string, desc?: string) => void>();
// Evita repetir el toast si la misma notificacion llega varias veces (reintentos de canal)
const recentlyToasted = new Set<string>();
// Segunda barrera: mismo titulo+mensaje no se repite dentro de 10s aunque cambie el id
let lastToastKey: string | null = null;
let lastToastAt = 0;

function notifyStateListeners() {
  syncAppBadge(sharedState.unreadCount);
  stateListeners.forEach((fn) => fn(sharedState));
}

async function loadSharedNotifications(uid: string) {
  if (!uid) return;
  sharedState = { ...sharedState, loading: true };
  notifyStateListeners();

  try {
    const [list, unread] = await Promise.all([
      fetchNotifications(uid),
      getUnreadCount(uid),
    ]);
    sharedState = {
      userId: uid,
      notifications: list,
      unreadCount: unread,
      loading: false,
    };
    notifyStateListeners();
  } catch {
    sharedState = { ...sharedState, loading: false };
    notifyStateListeners();
  }
}

function teardownActiveChannel() {
  if (activeChannel) {
    try {
      supabase.removeChannel(activeChannel);
    } catch {
      // ignore
    }
    activeChannel = null;
    activeChannelTopic = null;
  }

  if (demoCleanup) {
    demoCleanup();
    demoCleanup = null;
  }
  activeDemoUid = null;

  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startSubscription(uid: string) {
  if (!uid) return;

  if (teardownTimer) {
    clearTimeout(teardownTimer);
    teardownTimer = null;
  }

  if (isDemoNotifUser(uid)) {
    if (sharedState.userId === uid && activeDemoUid === uid) {
      return;
    }
    teardownActiveChannel();
    sharedState.userId = uid;
    activeDemoUid = uid;
    loadSharedNotifications(uid);

    const aliases = getDemoUserAliases(uid);
    const handleDemoUpdate = (ev: Event) => {
      loadSharedNotifications(uid);
      const customEv = ev as CustomEvent<{ action?: string; notification?: AppNotification }>;
      const newNotif = customEv?.detail?.action === 'insert' ? customEv.detail.notification : undefined;
      if (newNotif && aliases.includes(newNotif.user_id)) {
        const isMuted =
          typeof window !== 'undefined' &&
          localStorage.getItem('fisiomirror_notif_sound_muted') === 'true';
        if (!isMuted) {
          playNotificationSound(newNotif.type);
        }
        const firstToast = toastCallbacks.values().next().value;
        if (firstToast && !recentlyToasted.has(newNotif.id)) {
          recentlyToasted.add(newNotif.id);
          firstToast(newNotif.title, newNotif.message);
        }
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener(DEMO_NOTIF_UPDATED_EVENT, handleDemoUpdate);
      window.addEventListener('storage', handleDemoUpdate);
      demoCleanup = () => {
        window.removeEventListener(DEMO_NOTIF_UPDATED_EVENT, handleDemoUpdate);
        window.removeEventListener('storage', handleDemoUpdate);
      };
    }
    return;
  }

  // If already subscribed to this user with an active, valid channel, don't recreate
  if (
    sharedState.userId === uid &&
    activeChannel &&
    activeChannelTopic &&
    (activeChannel.state === 'joined' || activeChannel.state === 'joining')
  ) {
    return;
  }

  // Clean up any prior channel
  teardownActiveChannel();

  sharedState.userId = uid;
  loadSharedNotifications(uid);

  // Clean up any stale channels in supabase client for this user
  try {
    const existingChannels = supabase.getChannels();
    existingChannels.forEach((ch) => {
      if (ch.topic && ch.topic.includes(`realtime-notifs-${uid}`)) {
        supabase.removeChannel(ch);
      }
    });
  } catch {
    // ignore
  }

  // Unique channel name with timestamp avoids collision even during fast unmount/mount
  const channelName = `realtime-notifs-${uid}-${Date.now()}`;
  activeChannelTopic = channelName;

  const channel = supabase
    .channel(channelName)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'notifications',
        filter: `user_id=eq.${uid}`,
      },
      (payload) => {
        if (payload.eventType === 'INSERT') {
          const newNotif = payload.new as AppNotification;
          const updated = [newNotif, ...sharedState.notifications.filter((n) => n.id !== newNotif.id)];
          const unread = updated.filter((n) => !n.read).length;

          sharedState = {
            ...sharedState,
            notifications: updated,
            unreadCount: unread,
          };
          notifyStateListeners();

          // Audio chime
          const isMuted =
            typeof window !== 'undefined' &&
            localStorage.getItem('fisiomirror_notif_sound_muted') === 'true';
          if (!isMuted) {
            playNotificationSound(newNotif.type);
          }

          // Single toast alert across all open components
          const alreadyShown = newNotif?.id ? recentlyToasted.has(newNotif.id) : false;
          if (newNotif?.id && !alreadyShown) {
            recentlyToasted.add(newNotif.id);
            if (recentlyToasted.size > 200) {
              const oldest = recentlyToasted.values().next().value;
              if (oldest) recentlyToasted.delete(oldest);
            }
          }
          const toastKey = String(newNotif?.title || '') + '|' + String(newNotif?.message || '');
          const isRepeat = toastKey === lastToastKey && Date.now() - lastToastAt < 10_000;
          const firstToast = toastCallbacks.values().next().value;
          if (firstToast && !alreadyShown && !isRepeat) {
            lastToastKey = toastKey;
            lastToastAt = Date.now();
            firstToast(newNotif.title, newNotif.message);
          }

          // Notificación nativa del sistema si la pestaña está en segundo plano
          if (
            typeof document !== 'undefined' &&
            document.hidden &&
            isPushPreferenceEnabled() &&
            !alreadyShown
          ) {
            void showServiceWorkerNotification({
              title: newNotif.title,
              body: newNotif.message,
              link: newNotif.link || '/',
              type: newNotif.type,
              tag: `fisiomirror-rt-${newNotif.id}`,
            });
          }
        } else if (payload.eventType === 'UPDATE') {
          const updated = payload.new as AppNotification;
          const list = sharedState.notifications.map((n) => (n.id === updated.id ? updated : n));
          const unread = list.filter((n) => !n.read).length;

          sharedState = {
            ...sharedState,
            notifications: list,
            unreadCount: unread,
          };
          notifyStateListeners();
        } else if (payload.eventType === 'DELETE') {
          const oldId = (payload.old as any)?.id;
          if (oldId) {
            const list = sharedState.notifications.filter((n) => n.id !== oldId);
            const unread = list.filter((n) => !n.read).length;

            sharedState = {
              ...sharedState,
              notifications: list,
              unreadCount: unread,
            };
            notifyStateListeners();
          }
        }
      }
    )
    .subscribe();

  activeChannel = channel;

  // Background polling every 45s as backup
  pollTimer = setInterval(() => {
    if (sharedState.userId) {
      loadSharedNotifications(sharedState.userId);
    }
  }, 45_000);
}

function releaseSubscription() {
  activeSubscriberCount = Math.max(0, activeSubscriberCount - 1);
  if (activeSubscriberCount === 0) {
    // Debounce teardown to avoid thrashing between route navigations
    if (teardownTimer) clearTimeout(teardownTimer);
    teardownTimer = setTimeout(() => {
      if (activeSubscriberCount === 0) {
        teardownActiveChannel();
        sharedState = {
          userId: null,
          notifications: [],
          unreadCount: 0,
          loading: false,
        };
      }
    }, 2500);
  }
}

export function useRealtimeNotifications(userId?: string) {
  const toast = useToast();
  const [state, setState] = useState<RealtimeSharedState>(sharedState);
  const [activeFilter, setActiveFilter] = useState<NotificationFilter>('todas');
  const [soundMuted, setSoundMuted] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('fisiomirror_notif_sound_muted') === 'true';
    }
    return false;
  });

  const toggleSound = useCallback(() => {
    setSoundMuted((prev) => {
      const next = !prev;
      localStorage.setItem('fisiomirror_notif_sound_muted', String(next));
      return next;
    });
  }, []);

  // Connect toast handler
  useEffect(() => {
    const handleToast = (title: string, desc?: string) => {
      toast.info(title, { description: desc });
    };
    toastCallbacks.add(handleToast);
    return () => {
      toastCallbacks.delete(handleToast);
    };
  }, [toast]);

  // Connect to shared notifications state & subscription
  useEffect(() => {
    if (!userId) return;

    activeSubscriberCount += 1;
    startSubscription(userId);

    const handleStateUpdate = (newState: RealtimeSharedState) => {
      setState({ ...newState });
    };

    stateListeners.add(handleStateUpdate);
    // Initial sync
    setState({ ...sharedState });

    return () => {
      stateListeners.delete(handleStateUpdate);
      releaseSubscription();
    };
  }, [userId]);

  const markRead = useCallback(
    async (id: string) => {
      const list = sharedState.notifications.map((n) => (n.id === id ? { ...n, read: true } : n));
      const unread = list.filter((n) => !n.read).length;
      sharedState = {
        ...sharedState,
        notifications: list,
        unreadCount: unread,
      };
      notifyStateListeners();
      await apiMarkAsRead(id);
    },
    []
  );

  const markAllRead = useCallback(async () => {
    if (!userId) return;
    const list = sharedState.notifications.map((n) => ({ ...n, read: true }));
    sharedState = {
      ...sharedState,
      notifications: list,
      unreadCount: 0,
    };
    notifyStateListeners();
    toast.success('Todas las notificaciones marcadas como leídas');
    await apiMarkAllAsRead(userId);
  }, [userId, toast]);

  const removeNotification = useCallback(
    async (id: string) => {
      const list = sharedState.notifications.filter((n) => n.id !== id);
      const unread = list.filter((n) => !n.read).length;
      sharedState = {
        ...sharedState,
        notifications: list,
        unreadCount: unread,
      };
      notifyStateListeners();
      await apiDeleteNotification(id);
    },
    []
  );

  const refresh = useCallback(async () => {
    if (userId) {
      await loadSharedNotifications(userId);
    }
  }, [userId]);

  const filteredNotifications = useMemo(() => {
    switch (activeFilter) {
      case 'no_leidas':
        return state.notifications.filter((n) => !n.read);
      case 'clinica':
        return state.notifications.filter((n) =>
          ['clinica', 'ejercicio', 'rutina', 'videollamada'].includes(n.type)
        );
      case 'seguridad':
        return state.notifications.filter((n) =>
          ['seguridad', 'sistema'].includes(n.type)
        );
      case 'todas':
      default:
        return state.notifications;
    }
  }, [state.notifications, activeFilter]);

  return {
    notifications: filteredNotifications,
    rawCount: state.notifications.length,
    unreadCount: state.unreadCount,
    loading: state.loading,
    activeFilter,
    setActiveFilter,
    soundMuted,
    toggleSound,
    markRead,
    markAllRead,
    removeNotification,
    refresh,
  };
}
