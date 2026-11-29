import { supabase } from './supabase';

export type AuditSeverity = 'info' | 'warn' | 'error' | 'critical';

export interface AuditPayload {
  action: string;
  entityType: string;
  entityId?: string | null;
  actorId?: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  metadata?: Record<string, unknown>;
  severity?: AuditSeverity;
}

export interface AuditLogRow {
  id: string;
  created_at: string;
  actor_email: string | null;
  actor_role?: string | null;
  action: string;
  entity_type: string;
  entity_id?: string | null;
  severity?: string | null;
  description?: string | null;
  old_values?: Record<string, unknown> | null;
  new_values?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
}

export const AUDIT_LOGS_UPDATED_EVENT = 'fisiomirror:audit-updated';

const DEMO_AUDIT_KEY = 'fisiomirror_demo_audit_logs';
const CACHE_AUDIT_KEY = 'fisiomirror_local_audit_cache';
const SENSITIVE_KEYS = new Set(['password', 'password_hash', 'token', 'secret', 'vapid_private_key']);

function sanitizeRecord(obj: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!obj || typeof obj !== 'object') return null;
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE_KEYS.has(k.toLowerCase())) {
      cleaned[k] = '[PROTEGIDO]';
    } else {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

export function buildReadableAuditDescription(payload: {
  action: string;
  entityType: string;
  entityId?: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  metadata?: Record<string, unknown> | null;
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
}): string {
  const actor = payload.actorEmail || 'sistema';
  const meta = payload.metadata || {};

  switch (payload.action) {
    case 'AUTH_LOGIN_SUCCESS':
      return `${actor} inició sesión (${payload.actorRole || 'usuario'})`;
    case 'AUTH_LOGIN_FAILED':
      return `Intento fallido de inicio de sesión para ${actor}`;
    case 'AUTH_LOGOUT':
      return `${actor} cerró su sesión`;
    case 'AUTH_TOKEN_USED':
      return `${actor} activó cuenta con token de vinculación`;
    case 'CLINICAL_RECORD_ACCESSED':
      return `${actor} consultó el expediente clínico de ${String(meta.patient_name || payload.entityId || 'un paciente')}`;
    case 'CLINICAL_REPORT_EXPORTED':
      return `${actor} exportó informe clínico PDF (${String(meta.report_type || 'PDF')})`;
    case 'ROUTINE_ASSIGNED':
      return `${actor} asignó rutina «${String(meta.routine_name || 'personalizada')}» a ${String(meta.patient_name || payload.entityId || 'un paciente')}`;
    case 'ACTIVATION_TOKEN_CREATED':
      return `${actor} generó un token de activación clínica`;
    case 'ACTIVATION_TOKEN_DELETED':
      return `${actor} eliminó un token de activación`;
    case 'SESSION_ADJUSTMENT_CREATED':
      return `${actor} ajustó parámetros de sesión para ${String(meta.patient_name || payload.entityId || 'un paciente')}`;
    case 'PAIN_REPORT_CREATED':
      return `${actor} registró reporte de dolor (${String(meta.pain_level ?? '?')}/10)`;
    default: {
      const values = payload.newValues || payload.oldValues || {};
      const name =
        (values as Record<string, unknown>).full_name ||
        (values as Record<string, unknown>).ejercicio_nombre ||
        (values as Record<string, unknown>).nombre;
      const readable = payload.action.replace(/_/g, ' ').toLowerCase();
      return name ? `${actor}: ${readable} («${String(name)}»)` : `${actor}: ${readable}`;
    }
  }
}

const DEFAULT_DEMO_AUDIT_ROWS: AuditLogRow[] = [
  {
    id: 'demo-audit-1',
    created_at: new Date(Date.now() - 18 * 60_000).toISOString(),
    actor_email: 'carlos.mendoza@demo.fisiomirror.app',
    actor_role: 'paciente',
    action: 'PAIN_REPORT_CREATED',
    entity_type: 'pain_reports',
    severity: 'info',
    description: 'Carlos Mendoza registró seguimiento EVA (3/10) tras rutina de hombro.',
  },
  {
    id: 'demo-audit-2',
    created_at: new Date(Date.now() - 55 * 60_000).toISOString(),
    actor_email: 'dr.martinez@fisiomirror.app',
    actor_role: 'fisioterapeuta',
    action: 'CLINICAL_RECORD_ACCESSED',
    entity_type: 'profiles',
    severity: 'info',
    description: 'dr.martinez@fisiomirror.app consultó el expediente clínico de Carlos Mendoza.',
  },
  {
    id: 'demo-audit-3',
    created_at: new Date(Date.now() - 140 * 60_000).toISOString(),
    actor_email: 'dr.martinez@fisiomirror.app',
    actor_role: 'fisioterapeuta',
    action: 'ROUTINE_ASSIGNED',
    entity_type: 'rutinas',
    severity: 'info',
    description: 'dr.martinez@fisiomirror.app asignó rutina «Movilidad Escapular Fase II» a María Delgado.',
  },
];

function appendLocalAudit(storageKey: string, row: AuditLogRow) {
  if (typeof window === 'undefined') return;
  try {
    const raw = localStorage.getItem(storageKey);
    const list = raw ? (JSON.parse(raw) as AuditLogRow[]) : [];
    const next = [row, ...(Array.isArray(list) ? list : [])].slice(0, 50);
    localStorage.setItem(storageKey, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(AUDIT_LOGS_UPDATED_EVENT, { detail: row }));
  } catch {
    // ignore storage errors
  }
}

function readLocalAudit(storageKey: string): AuditLogRow[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(storageKey);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as AuditLogRow[]) : [];
  } catch {
    return [];
  }
}

/**
 * Registra un evento en la bitácora de auditoría forense de PostgreSQL/Supabase.
 * Diseñado con fail-soft y enmascarado de campos sensibles.
 */
export async function logAuditEvent(payload: AuditPayload): Promise<string | null> {
  const {
    action,
    entityType,
    entityId = null,
    actorId = null,
    actorEmail = null,
    actorRole = 'anonimo',
    metadata = {},
    severity = 'info',
  } = payload;

  const cleanMeta = sanitizeRecord({
    ...metadata,
    client_timestamp: new Date().toISOString(),
    user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : 'Server',
  }) || {};

  const localEntry: AuditLogRow = {
    id: `local-audit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    created_at: new Date().toISOString(),
    actor_email: actorEmail || 'sistema',
    actor_role: actorRole || 'anonimo',
    action,
    entity_type: entityType,
    entity_id: entityId,
    severity,
    description: buildReadableAuditDescription({
      action,
      entityType,
      entityId,
      actorEmail,
      actorRole,
      metadata: cleanMeta,
    }),
    metadata: cleanMeta,
  };

  const isDemoActor = Boolean(actorEmail && actorEmail.includes('demo.fisiomirror'));
  if (isDemoActor) {
    appendLocalAudit(DEMO_AUDIT_KEY, localEntry);
    return localEntry.id;
  }

  appendLocalAudit(CACHE_AUDIT_KEY, localEntry);

  try {
    const { data, error } = await supabase.rpc('log_audit_event', {
      p_action: action,
      p_entity_type: entityType,
      p_entity_id: entityId,
      p_actor_id: actorId,
      p_actor_email: actorEmail,
      p_actor_role: actorRole,
      p_metadata: cleanMeta,
      p_severity: severity,
    });

    if (error) {
      console.warn('[AuditLogs] Error registrando auditoría en Supabase:', error.message);
      return null;
    }

    return (data as string) || null;
  } catch (err: unknown) {
    console.warn('[AuditLogs] Fallo en servicio de auditoría:', (err as Error)?.message || err);
    return null;
  }
}

export async function fetchAuditLogs(options?: {
  limit?: number;
  severity?: string | null;
  isDemo?: boolean;
}): Promise<{ rows: AuditLogRow[]; source: 'demo' | 'rpc' | 'table' | 'local_fallback' }> {
  const limit = options?.limit ?? 15;
  const severity = options?.severity && options.severity !== 'all' ? options.severity : null;

  if (options?.isDemo) {
    const stored = readLocalAudit(DEMO_AUDIT_KEY);
    const merged = [...stored, ...DEFAULT_DEMO_AUDIT_ROWS]
      .filter((r) => !severity || (r.severity || 'info') === severity)
      .slice(0, limit);
    return { rows: merged, source: 'demo' };
  }

  // 1. RPC segura (funciona con auth custom sin exponer password_hash)
  try {
    const { data: rpcData, error: rpcErr } = await supabase.rpc('get_audit_logs', {
      p_limit: limit,
      p_severity: severity,
      p_entity_type: null,
    });
    if (!rpcErr && Array.isArray(rpcData)) {
      const sanitized = (rpcData as AuditLogRow[]).map((r) => ({
        ...r,
        old_values: sanitizeRecord(r.old_values),
        new_values: sanitizeRecord(r.new_values),
        metadata: sanitizeRecord(r.metadata),
      }));
      if (sanitized.length > 0) {
        return { rows: sanitized, source: 'rpc' };
      }
    }
  } catch {
    // try fallback below
  }

  // 2. Fallback a tabla audit_logs con sanitización cliente
  try {
    let query = supabase
      .from('audit_logs')
      .select('id, created_at, actor_email, actor_role, action, entity_type, entity_id, severity, description, old_values, new_values, metadata')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (severity) {
      query = query.eq('severity', severity);
    }

    const { data, error } = await query;
    if (!error && Array.isArray(data) && data.length > 0) {
      const sanitized = (data as AuditLogRow[]).map((r) => ({
        ...r,
        old_values: sanitizeRecord(r.old_values),
        new_values: sanitizeRecord(r.new_values),
        metadata: sanitizeRecord(r.metadata),
      }));
      return { rows: sanitized, source: 'table' };
    }
  } catch {
    // fallback to local session cache
  }

  // 3. Cache local de sesión si el esquema aún no tiene políticas para auth custom
  const cached = readLocalAudit(CACHE_AUDIT_KEY)
    .filter((r) => !severity || (r.severity || 'info') === severity)
    .slice(0, limit);

  return { rows: cached, source: 'local_fallback' };
}

/**
 * Evento especializado: Autenticación de usuario o validación de tokens
 */
export async function logAuthEvent(
  action: 'AUTH_LOGIN_SUCCESS' | 'AUTH_LOGIN_FAILED' | 'AUTH_LOGOUT' | 'AUTH_TOKEN_USED',
  details: {
    email?: string;
    userId?: string;
    role?: string;
    success: boolean;
    reason?: string;
  }
): Promise<void> {
  const severity: AuditSeverity = details.success ? 'info' : 'warn';
  await logAuditEvent({
    action,
    entityType: 'profiles',
    entityId: details.userId || null,
    actorId: details.userId || null,
    actorEmail: details.email || null,
    actorRole: details.role || (details.success ? 'usuario' : 'anonimo'),
    severity,
    metadata: {
      success: details.success,
      reason: details.reason || null,
    },
  });
}

/**
 * Evento especializado: Acceso o visualización de expediente clínico de paciente (Cumplimiento HIPAA / Privacidad)
 */
export async function logPatientRecordAccess(
  therapistId: string | undefined,
  therapistEmail: string | undefined,
  patientId: string,
  patientName?: string
): Promise<void> {
  await logAuditEvent({
    action: 'CLINICAL_RECORD_ACCESSED',
    entityType: 'profiles',
    entityId: patientId,
    actorId: therapistId || null,
    actorEmail: therapistEmail || null,
    actorRole: 'fisioterapeuta',
    severity: 'info',
    metadata: {
      patient_id: patientId,
      patient_name: patientName || 'No especificado',
      action_type: 'READ_ONLY_ACCESS',
    },
  });
}

/**
 * Evento especializado: Exportación o descarga de informe clínico PDF
 */
export async function logReportExport(
  actorId: string | undefined,
  actorEmail: string | undefined,
  patientId: string,
  reportType = 'PDF_EVOLUCION_CLINICA'
): Promise<void> {
  await logAuditEvent({
    action: 'CLINICAL_REPORT_EXPORTED',
    entityType: 'documentos_clinicos',
    entityId: patientId,
    actorId: actorId || null,
    actorEmail: actorEmail || null,
    actorRole: 'fisioterapeuta',
    severity: 'info',
    metadata: {
      patient_id: patientId,
      report_format: 'PDF',
      report_type: reportType,
    },
  });
}

export async function logRoutineAssigned(params: {
  therapistId?: string;
  therapistEmail?: string;
  patientId: string;
  patientName?: string;
  routineName: string;
}): Promise<void> {
  await logAuditEvent({
    action: 'ROUTINE_ASSIGNED',
    entityType: 'rutinas',
    entityId: params.patientId,
    actorId: params.therapistId || null,
    actorEmail: params.therapistEmail || null,
    actorRole: 'fisioterapeuta',
    severity: 'info',
    metadata: {
      patient_id: params.patientId,
      patient_name: params.patientName || 'Paciente',
      routine_name: params.routineName,
    },
  });
}

export async function logTokenCreated(params: {
  therapistId?: string;
  therapistEmail?: string;
  tokenId?: string;
}): Promise<void> {
  await logAuditEvent({
    action: 'ACTIVATION_TOKEN_CREATED',
    entityType: 'activation_tokens',
    entityId: params.tokenId || null,
    actorId: params.therapistId || null,
    actorEmail: params.therapistEmail || null,
    actorRole: 'fisioterapeuta',
    severity: 'info',
    metadata: {
      created_via: 'TokenGeneratorPage',
    },
  });
}
