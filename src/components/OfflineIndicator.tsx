import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { RefreshCw, WifiOff, Upload } from "lucide-react";
import { getPendingSyncCount, OFFLINE_QUEUE_EVENT } from "../lib/offlineDB";
import { flushOfflineQueue, OFFLINE_SYNC_STATE_EVENT } from "../lib/offlineSync";

export function OfflineIndicator() {
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== "undefined" ? !navigator.onLine : false
  );
  const [pendingCount, setPendingCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);

  useEffect(() => {
    let active = true;
    void getPendingSyncCount().then((count) => {
      if (active) setPendingCount(count);
    });

    const goOffline = () => setIsOffline(true);
    const goOnline = () => setIsOffline(false);
    const onQueueUpdate = (ev: Event) => {
      const detail = (ev as CustomEvent<{ count?: number }>).detail;
      if (typeof detail?.count === "number") {
        setPendingCount(detail.count);
      } else {
        void getPendingSyncCount().then((count) => {
          if (active) setPendingCount(count);
        });
      }
    };
    const onSyncState = (ev: Event) => {
      const detail = (ev as CustomEvent<{ syncing?: boolean }>).detail;
      setIsSyncing(Boolean(detail?.syncing));
    };

    window.addEventListener("offline", goOffline);
    window.addEventListener("online", goOnline);
    window.addEventListener(OFFLINE_QUEUE_EVENT, onQueueUpdate);
    window.addEventListener(OFFLINE_SYNC_STATE_EVENT, onSyncState);

    return () => {
      active = false;
      window.removeEventListener("offline", goOffline);
      window.removeEventListener("online", goOnline);
      window.removeEventListener(OFFLINE_QUEUE_EVENT, onQueueUpdate);
      window.removeEventListener(OFFLINE_SYNC_STATE_EVENT, onSyncState);
    };
  }, []);

  const visible = isOffline || pendingCount > 0 || isSyncing;

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 20 }}
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50"
        >
          {isOffline ? (
            <div className="flex items-center gap-2 px-4 py-2 rounded-full bg-warning/15 text-warning border border-warning/30 text-sm font-medium shadow-glass backdrop-blur-md">
              <WifiOff className="w-4 h-4 shrink-0" />
              <span>
                Sin conexión
                {pendingCount > 0
                  ? ` · ${pendingCount} pendiente${pendingCount > 1 ? "s" : ""}`
                  : ""}
              </span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void flushOfflineQueue()}
              disabled={isSyncing}
              className="flex items-center gap-2 px-4 py-2 rounded-full bg-teal-500/15 text-teal-600 dark:text-teal-300 border border-teal-500/30 text-sm font-medium shadow-glass backdrop-blur-md hover:bg-teal-500/25 transition-colors disabled:opacity-70"
            >
              {isSyncing ? (
                <RefreshCw className="w-4 h-4 shrink-0 animate-spin" />
              ) : (
                <Upload className="w-4 h-4 shrink-0" />
              )}
              <span>
                {isSyncing
                  ? `Sincronizando ${pendingCount || ""}...`
                  : `Sincronizar ${pendingCount} pendiente${pendingCount > 1 ? "s" : ""}`}
              </span>
            </button>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
