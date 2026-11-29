import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import { useToast } from './ui/toastApi';
import {
  readAndClearSharedTargetPayload,
  resolveCustomProtocolRoute,
  setPendingPWAPayload,
} from '../lib/pwaCapabilities';

interface LaunchParamsLike {
  files?: Array<{
    getFile: () => Promise<File>;
  }>;
}

export function PWAIntegrationHandler() {
  const navigate = useNavigate();
  const location = useLocation();
  const user = useAuthStore((s) => s.user);
  const toast = useToast();

  // 1. Escuchar mensajes de navegación disparados desde NotificationClick en sw.ts
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (data?.type === 'PUSH_NAVIGATE' && typeof data.url === 'string' && data.url.startsWith('/')) {
        navigate(data.url);
      }
    };

    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [navigate]);

  // 2. Manejar protocol_handlers (?protocol=web+fisiomirror://...) y Web Share Target (?shared=1)
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const protocolParam = params.get('protocol');
    if (protocolParam) {
      const targetRoute = resolveCustomProtocolRoute(protocolParam);
      if (targetRoute) {
        navigate(targetRoute, { replace: true });
        return;
      }
    }

    if (params.get('shared') === '1') {
      void (async () => {
        const shared = await readAndClearSharedTargetPayload();
        if (!shared) return;
        setPendingPWAPayload(shared);
        toast.info('Contenido compartido recibido', {
          description: shared.files.length > 0
            ? `${shared.files.length} archivo(s) listo(s) para procesar.`
            : shared.title || shared.text || 'Enlace recibido en FisioMirror.',
        });

        if (user?.role === 'fisioterapeuta') {
          navigate('/ocr-scanner?imported=1', { replace: true });
        } else if (user) {
          navigate('/ai-assistant?imported=1', { replace: true });
        }
      })();
    }
  }, [location.search, navigate, toast, user]);

  // 3. Manejar File Handlers API (window.launchQueue)
  useEffect(() => {
    const win = window as Window & {
      launchQueue?: {
        setConsumer: (consumer: (launchParams: LaunchParamsLike) => void) => void;
      };
    };

    if (!win.launchQueue?.setConsumer) return;

    win.launchQueue.setConsumer((launchParams) => {
      if (!launchParams?.files || launchParams.files.length === 0) return;
      void (async () => {
        const files: File[] = [];
        for (const handle of launchParams.files || []) {
          try {
            const f = await handle.getFile();
            if (f) files.push(f);
          } catch {
            // ignore unreadable handle
          }
        }
        if (files.length === 0) return;

        setPendingPWAPayload({
          source: 'file_handler',
          files,
          receivedAt: new Date().toISOString(),
        });

        toast.success(`${files.length} archivo(s) abierto(s) en FisioMirror`);
        if (user?.role === 'fisioterapeuta') {
          navigate('/ocr-scanner?imported=1');
        } else if (user) {
          navigate('/ai-assistant?imported=1');
        }
      })();
    });
  }, [navigate, toast, user]);

  return null;
}
