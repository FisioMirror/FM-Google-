import { AnimatePresence, motion } from 'framer-motion';
import { X, Download, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { useInstall } from '../../lib/installApi';

function Toast({ message, onDone }: { message: string; onDone: () => void }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 40 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 40 }}
      onAnimationComplete={(def) => {
        if ((def as Record<string, unknown>).opacity === 0) onDone();
      }}
      className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[200] max-w-xs w-full mx-4"
    >
      <div className="bg-slate-800 dark:bg-slate-700 text-white text-sm rounded-2xl px-4 py-3 shadow-xl text-center leading-snug">
        {message}
      </div>
    </motion.div>
  );
}

export function InstallModal() {
  const { modalOpen, closeModal, triggerInstall, isInstallable } = useInstall();
  const [toast, setToast] = useState<string | null>(null);
  const [showToast, setShowToast] = useState(false);

  const handleInstall = async () => {
    if (!isInstallable) {
      closeModal();
      setToast('Abre el menú del navegador y toca "Agregar a pantalla principal" o "Instalar app".');
      setShowToast(true);
      setTimeout(() => setShowToast(false), 5000);
      return;
    }
    const outcome = await triggerInstall();
    if (outcome === 'accepted') {
      closeModal();
    }
  };

  return (
    <>
      <AnimatePresence>
        {modalOpen && (
          <motion.div
            key="install-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center p-4 pb-[max(1rem,env(safe-area-inset-bottom))] bg-black/40 backdrop-blur-sm"
            onClick={closeModal}
          >
            <motion.div
              key="install-modal"
              initial={{ opacity: 0, y: 60, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 40, scale: 0.95 }}
              transition={{ type: 'spring', damping: 22, stiffness: 280 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-3xl overflow-y-auto max-h-[90dvh] shadow-2xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border border-slate-200/80 dark:border-slate-800"
            >
              {/* Header */}
              <div className="relative px-6 pt-6 pb-4 text-center">
                <button
                  onClick={closeModal}
                  className="absolute top-4 right-4 p-1.5 rounded-xl text-primary-400 dark:text-slate-400 hover:bg-white/20 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>

                {/* App icon */}
                <div className="mx-auto mb-4 w-20 h-20 rounded-2xl overflow-hidden shadow-lg ring-2 ring-white/40">
                  <img
                    src="/192x192.png"
                    alt="FisioMirror"
                    className="w-full h-full object-cover"
                  />
                </div>

                <h2 className="text-xl font-bold text-primary-800 dark:text-slate-100">
                  Instala FisioMirror
                </h2>
                <p className="mt-1 text-sm text-primary-500 dark:text-slate-400 font-medium">
                  Tele-rehabilitación inteligente
                </p>
              </div>

              {/* Body */}
              <div className="px-6 pb-2">
                <p className="text-sm text-primary-600 dark:text-slate-300 text-center leading-relaxed">
                  FisioMirror te permite hacer ejercicios de tele-rehabilitación guiados por IA.
                  Instálala en tu dispositivo para acceder más rápido, incluso sin conexión.
                </p>

                <div className="mt-4 flex flex-col gap-2">
                  <div className="flex items-center gap-2 text-xs text-primary-500 dark:text-slate-400">
                    <Smartphone className="w-4 h-4 text-accent flex-shrink-0" />
                    Acceso directo desde tu pantalla de inicio
                  </div>
                  <div className="flex items-center gap-2 text-xs text-primary-500 dark:text-slate-400">
                    <Download className="w-4 h-4 text-accent flex-shrink-0" />
                    Disponible sin conexión a internet
                  </div>
                </div>
              </div>

              {/* Actions */}
              <div className="px-6 py-5 flex flex-col gap-2">
                <button
                  onClick={handleInstall}
                  className="w-full py-3 px-4 rounded-2xl bg-gradient-to-r from-primary-600 to-accent text-white font-semibold text-sm shadow-lg hover:opacity-90 active:scale-[0.98] transition-all flex items-center justify-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  Instalar ahora
                </button>
                <button
                  onClick={closeModal}
                  className="w-full py-3 px-4 rounded-2xl text-primary-500 dark:text-slate-400 font-medium text-sm hover:bg-white/20 active:scale-[0.98] transition-all"
                >
                  Ahora no
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence onExitComplete={() => setToast(null)}>
        {showToast && toast && (
          <Toast key="install-toast" message={toast} onDone={() => setShowToast(false)} />
        )}
      </AnimatePresence>
    </>
  );
}

export function PWAInstallButton({ className = '' }: { className?: string }) {
  const { isInstalled, isInstallable, openModal, triggerInstall } = useInstall();

  if (isInstalled) {
    return (
      <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs font-semibold ${className}`}>
        <Smartphone className="w-3.5 h-3.5" />
        App instalada
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        if (isInstallable) {
          void triggerInstall();
        } else {
          openModal();
        }
      }}
      className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs sm:text-sm font-semibold shadow-sm transition-all active:scale-95 ${className}`}
    >
      <Download className="w-4 h-4" />
      Instalar FisioMirror (PWA)
    </button>
  );
}

