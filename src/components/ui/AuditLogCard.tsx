import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { History, RefreshCw, ShieldCheck } from 'lucide-react';
import { Skeleton } from './Skeleton';
import { useAuthStore } from '../../stores/authStore';
import { isDemoAccount } from '../../lib/demoAuth';
import {
  AUDIT_LOGS_UPDATED_EVENT,
  buildReadableAuditDescription,
  fetchAuditLogs,
  type AuditLogRow,
} from '../../lib/auditService';

function formatWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

type SeverityFilter = 'all' | 'info' | 'warn';

export function AuditLogCard({ className }: { className?: string }) {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const isDemo = isDemoAccount(user);

  const [rows, setRows] = useState<AuditLogRow[]>([]);
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const result = await fetchAuditLogs({
        limit: 15,
        severity: severityFilter,
        isDemo,
      });
      setRows(result.rows);
    } catch {
      setError(true);
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [isDemo, severityFilter]);

  useEffect(() => {
    void load();
    const onUpdated = () => void load();
    window.addEventListener(AUDIT_LOGS_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(AUDIT_LOGS_UPDATED_EVENT, onUpdated);
  }, [load]);

  return (
    <section className={className}>
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
          <History size={18} className="text-teal-600 dark:text-teal-400 shrink-0" />
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
              {t('auditLog.title', 'Bitácora de actividad')}
            </h3>
            <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
              {t('auditLog.subtitle', 'Quién hizo qué y cuándo, en lenguaje claro')}
            </p>
          </div>
          <div className="ml-auto flex items-center gap-1">
            {(['all', 'info', 'warn'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setSeverityFilter(f)}
                className={`px-2 py-1 rounded-lg text-[10px] font-semibold transition-colors ${
                  severityFilter === f
                    ? 'bg-teal-600 text-white'
                    : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {f === 'all' ? 'Todas' : f === 'info' ? 'Clínica' : 'Alertas'}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              aria-label={t('auditLog.refresh', 'Actualizar bitácora')}
              title={t('auditLog.refresh', 'Actualizar bitácora')}
              className="p-2 rounded-lg text-slate-500 hover:text-teal-600 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-40"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>

        {loading ? (
          <div className="p-4 space-y-3" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="space-y-1.5">
                <Skeleton variant="text" width="82%" height={12} />
                <Skeleton variant="text" width="38%" height={9} />
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="p-4 text-xs text-slate-500 dark:text-slate-400">
            {t('auditLog.error', 'No se pudo leer la bitácora en este momento.')}
          </div>
        ) : rows.length === 0 ? (
          <div className="p-5 text-center">
            <ShieldCheck size={26} className="mx-auto text-slate-300 dark:text-slate-600 mb-2" />
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t('auditLog.empty', 'Todavía no hay acciones registradas.')}
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
            {rows.map((row) => (
              <li key={row.id} className="px-4 py-2.5 flex items-start gap-2.5">
                <span
                  className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${
                    row.severity === 'critical' || row.severity === 'error'
                      ? 'bg-red-500'
                      : row.severity === 'warn'
                      ? 'bg-amber-500'
                      : 'bg-teal-500'
                  }`}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] leading-relaxed text-slate-700 dark:text-slate-300 break-words">
                    {row.description ||
                      buildReadableAuditDescription({
                        action: row.action,
                        entityType: row.entity_type,
                        entityId: row.entity_id,
                        actorEmail: row.actor_email,
                        actorRole: row.actor_role,
                        metadata: row.metadata,
                        oldValues: row.old_values,
                        newValues: row.new_values,
                      })}
                  </p>
                  <p className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-2">
                    <span>{formatWhen(row.created_at)}</span>
                    {row.actor_role && (
                      <span className="px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 capitalize">
                        {row.actor_role}
                      </span>
                    )}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export default AuditLogCard;
