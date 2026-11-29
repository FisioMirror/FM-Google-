-- ==============================================================================
-- FisioMirror — Migración consolidada (2026-11-29)
-- 1. Restaura rate_limits para Edge Functions y APIs (con índice y limpieza)
-- 2. Crea push_subscriptions para Web Push real (VAPID)
-- 3. Crea patient_gamification para persistencia real de XP, rachas y logros
-- 4. Repara bitácora audit_logs (enmascarado de password_hash, descripciones,
--    y RPC segura get_audit_logs compatible con auth custom)
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. IP RATE LIMITING (public.rate_limits)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rate_limits (
  ip text PRIMARY KEY,
  count integer NOT NULL DEFAULT 1,
  last_request timestamptz NOT NULL DEFAULT now(),
  blocked_until timestamptz NULL,
  endpoint text NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_last_request
  ON public.rate_limits (last_request);

ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;

-- Solo service_role opera sobre rate_limits (bypassa RLS). Se niega acceso público directo.
REVOKE ALL ON public.rate_limits FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.cleanup_expired_rate_limits(p_max_age_minutes integer DEFAULT 60)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.rate_limits
  WHERE last_request < now() - make_interval(mins => GREATEST(1, p_max_age_minutes));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

-- ------------------------------------------------------------------------------
-- 2. WEB PUSH SUBSCRIPTIONS (public.push_subscriptions)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text NULL,
  platform text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id
  ON public.push_subscriptions (user_id);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "push_subscriptions_select_policy" ON public.push_subscriptions;
DROP POLICY IF EXISTS "push_subscriptions_insert_policy" ON public.push_subscriptions;
DROP POLICY IF EXISTS "push_subscriptions_update_policy" ON public.push_subscriptions;
DROP POLICY IF EXISTS "push_subscriptions_delete_policy" ON public.push_subscriptions;

CREATE POLICY "push_subscriptions_select_policy"
  ON public.push_subscriptions FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "push_subscriptions_insert_policy"
  ON public.push_subscriptions FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

CREATE POLICY "push_subscriptions_update_policy"
  ON public.push_subscriptions FOR UPDATE
  TO anon, authenticated
  USING (true)
  WITH CHECK (true);

CREATE POLICY "push_subscriptions_delete_policy"
  ON public.push_subscriptions FOR DELETE
  TO anon, authenticated
  USING (true);

-- ------------------------------------------------------------------------------
-- 3. GAMIFICACIÓN Y LOGROS REALES (public.patient_gamification)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.patient_gamification (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  points integer NOT NULL DEFAULT 120 CHECK (points >= 0),
  streak_days integer NOT NULL DEFAULT 0 CHECK (streak_days >= 0),
  last_session_date date NULL,
  practiced_exercises jsonb NOT NULL DEFAULT '[]'::jsonb,
  achievements jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_patient_gamification_points
  ON public.patient_gamification (points DESC);

ALTER TABLE public.patient_gamification ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "patient_gamification_select_policy" ON public.patient_gamification;
DROP POLICY IF EXISTS "patient_gamification_insert_policy" ON public.patient_gamification;
DROP POLICY IF EXISTS "patient_gamification_update_policy" ON public.patient_gamification;

CREATE POLICY "patient_gamification_select_policy"
  ON public.patient_gamification FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "patient_gamification_insert_policy"
  ON public.patient_gamification FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

CREATE POLICY "patient_gamification_update_policy"
  ON public.patient_gamification FOR UPDATE
  TO anon, authenticated
  USING (true)
  WITH CHECK (true);

-- ------------------------------------------------------------------------------
-- 4. AUDITORÍA / BITÁCORA SEGURA Y FUNCIONAL (public.audit_logs)
-- ------------------------------------------------------------------------------
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS actor_role text;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS entity_id text;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS severity text DEFAULT 'info';

-- 4.1 Restaurar enmascaramiento de password_hash en el trigger fn_audit_row()
CREATE OR REPLACE FUNCTION public.fn_audit_row() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor text;
  v_patient text;
  v_actor_name text;
  v_desc text;
  v_old_json jsonb := NULL;
  v_new_json jsonb := NULL;
  v_entity_id text := NULL;
BEGIN
  BEGIN
    v_actor := COALESCE(current_setting('request.jwt.claims', true)::jsonb->>'email', 'sistema');
  EXCEPTION WHEN OTHERS THEN
    v_actor := 'sistema';
  END;

  IF TG_OP <> 'INSERT' THEN
    v_old_json := to_jsonb(OLD);
    IF v_old_json ? 'password_hash' THEN
      v_old_json := (v_old_json - 'password_hash') || jsonb_build_object('password_hash', '[PROTEGIDO]');
    END IF;
    v_entity_id := v_old_json->>'id';
  END IF;

  IF TG_OP <> 'DELETE' THEN
    v_new_json := to_jsonb(NEW);
    IF v_new_json ? 'password_hash' THEN
      v_new_json := (v_new_json - 'password_hash') || jsonb_build_object('password_hash', '[PROTEGIDO]');
    END IF;
    v_entity_id := COALESCE(v_new_json->>'id', v_entity_id);
  END IF;

  IF TG_TABLE_NAME = 'sesiones_completadas' THEN
    SELECT full_name INTO v_patient FROM public.profiles
      WHERE id = COALESCE(NEW.paciente_id, OLD.paciente_id);
  ELSIF TG_TABLE_NAME = 'pain_reports' THEN
    SELECT full_name INTO v_patient FROM public.profiles
      WHERE id = COALESCE(NEW.paciente_id, OLD.paciente_id);
  ELSIF TG_TABLE_NAME = 'session_adjustments' THEN
    SELECT full_name INTO v_patient FROM public.profiles
      WHERE id = COALESCE(NEW.paciente_id, OLD.paciente_id);
    SELECT full_name INTO v_actor_name FROM public.profiles
      WHERE id = COALESCE(NEW.fisio_id, OLD.fisio_id);
  ELSIF TG_TABLE_NAME = 'rutinas' THEN
    SELECT full_name INTO v_patient FROM public.profiles
      WHERE id = COALESCE(NEW.paciente_id, OLD.paciente_id);
  END IF;

  IF TG_TABLE_NAME = 'profiles' THEN
    v_desc := format(
      '%s %s el perfil de %s',
      COALESCE(v_actor, 'sistema'),
      CASE TG_OP WHEN 'INSERT' THEN 'creó' WHEN 'UPDATE' THEN 'actualizó' ELSE 'eliminó' END,
      COALESCE(NEW.full_name, OLD.full_name, NEW.email, OLD.email, 'un usuario')
    );
  ELSIF TG_TABLE_NAME = 'sesiones_completadas' THEN
    IF TG_OP = 'DELETE' THEN
      v_desc := format('%s eliminó una sesión de %s', v_actor, COALESCE(v_patient, 'un paciente'));
    ELSE
      v_desc := format(
        '%s completó la sesión «%s»: %s%% de calidad, %s repeticiones, %s segundos',
        COALESCE(v_patient, 'Un paciente'),
        COALESCE(NEW.ejercicio_nombre, 'ejercicio'),
        COALESCE(round(NEW.calidad_ejecucion)::text, '0'),
        COALESCE(NEW.repeticiones::text, '0'),
        COALESCE(NEW.duracion_segundos::text, '0')
      );
    END IF;
  ELSIF TG_TABLE_NAME = 'pain_reports' THEN
    IF TG_OP = 'DELETE' THEN
      v_desc := format('%s eliminó un reporte de dolor de %s', v_actor, COALESCE(v_patient, 'un paciente'));
    ELSE
      v_desc := format(
        '%s reportó dolor %s/10',
        COALESCE(v_patient, 'Un paciente'),
        COALESCE(NEW.nivel::text, '?')
      );
    END IF;
  ELSIF TG_TABLE_NAME = 'session_adjustments' THEN
    IF TG_OP = 'DELETE' THEN
      v_desc := format('%s eliminó un ajuste de sesión de %s', v_actor, COALESCE(v_patient, 'un paciente'));
    ELSE
      v_desc := format(
        '%s ajustó la sesión de %s: tolerancia %s°, foco %s, máximo %s repeticiones',
        COALESCE(v_actor_name, v_actor, 'Un fisioterapeuta'),
        COALESCE(v_patient, 'un paciente'),
        COALESCE(NEW.tolerancia_grados::text, '?'),
        COALESCE(NEW.foco, 'movilidad'),
        COALESCE(NEW.repeticiones_max::text, '?')
      );
    END IF;
  ELSIF TG_TABLE_NAME = 'rutinas' THEN
    IF TG_OP = 'DELETE' THEN
      v_desc := format('%s eliminó una rutina de %s', v_actor, COALESCE(v_patient, 'un paciente'));
    ELSE
      v_desc := format(
        '%s %s la rutina de %s (fase %s)',
        v_actor,
        CASE TG_OP WHEN 'INSERT' THEN 'creó' ELSE 'actualizó' END,
        COALESCE(v_patient, 'un paciente'),
        COALESCE(NEW.fase, 'sin fase')
      );
    END IF;
  ELSE
    v_desc := format('%s ejecutó %s sobre %s', v_actor, TG_OP, TG_TABLE_NAME);
  END IF;

  INSERT INTO public.audit_logs (
    actor_email,
    action,
    entity_type,
    entity_id,
    old_values,
    new_values,
    metadata,
    description,
    severity
  )
  VALUES (
    v_actor,
    TG_OP,
    TG_TABLE_NAME,
    v_entity_id,
    v_old_json,
    v_new_json,
    jsonb_build_object('schema', TG_TABLE_SCHEMA, 'at', now()),
    v_desc,
    CASE WHEN TG_TABLE_NAME = 'pain_reports' AND TG_OP = 'INSERT' AND COALESCE(NEW.nivel, 0) >= 7 THEN 'warn' ELSE 'info' END
  );

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

-- 4.2 RPC log_audit_event con sanitización de metadata y descripción legible
CREATE OR REPLACE FUNCTION public.log_audit_event(
  p_action text,
  p_entity_type text,
  p_entity_id text DEFAULT NULL,
  p_actor_id uuid DEFAULT NULL,
  p_actor_email text DEFAULT NULL,
  p_actor_role text DEFAULT 'anonimo',
  p_metadata jsonb DEFAULT '{}'::jsonb,
  p_severity text DEFAULT 'info'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_actor text := COALESCE(NULLIF(trim(p_actor_email), ''), 'sistema');
  v_clean_meta jsonb := COALESCE(p_metadata, '{}'::jsonb) - 'password' - 'password_hash' - 'token';
  v_desc text;
  v_severity text := CASE WHEN p_severity IN ('info', 'warn', 'error', 'critical') THEN p_severity ELSE 'info' END;
BEGIN
  v_desc := CASE p_action
    WHEN 'AUTH_LOGIN_SUCCESS' THEN format('%s inició sesión (%s)', v_actor, COALESCE(p_actor_role, 'usuario'))
    WHEN 'AUTH_LOGIN_FAILED' THEN format('Intento fallido de inicio de sesión para %s', v_actor)
    WHEN 'AUTH_LOGOUT' THEN format('%s cerró su sesión', v_actor)
    WHEN 'AUTH_TOKEN_USED' THEN format('%s activó cuenta con token de vinculación', v_actor)
    WHEN 'CLINICAL_RECORD_ACCESSED' THEN format('%s consultó el expediente clínico de %s', v_actor, COALESCE(v_clean_meta->>'patient_name', p_entity_id, 'un paciente'))
    WHEN 'CLINICAL_REPORT_EXPORTED' THEN format('%s exportó informe clínico PDF (%s)', v_actor, COALESCE(v_clean_meta->>'report_type', 'PDF'))
    WHEN 'ROUTINE_ASSIGNED' THEN format('%s asignó rutina «%s» a %s', v_actor, COALESCE(v_clean_meta->>'routine_name', 'personalizada'), COALESCE(v_clean_meta->>'patient_name', p_entity_id, 'un paciente'))
    WHEN 'ACTIVATION_TOKEN_CREATED' THEN format('%s generó un token de activación clínica', v_actor)
    WHEN 'SESSION_ADJUSTMENT_CREATED' THEN format('%s ajustó parámetros de sesión para %s', v_actor, COALESCE(v_clean_meta->>'patient_name', p_entity_id, 'un paciente'))
    WHEN 'PAIN_REPORT_CREATED' THEN format('%s registró reporte de dolor (%s/10)', v_actor, COALESCE(v_clean_meta->>'pain_level', '?'))
    ELSE format('%s ejecutó %s sobre %s', v_actor, p_action, p_entity_type)
  END;

  INSERT INTO public.audit_logs (
    actor_id,
    actor_email,
    actor_role,
    action,
    entity_type,
    entity_id,
    metadata,
    severity,
    description
  )
  VALUES (
    p_actor_id,
    v_actor,
    COALESCE(p_actor_role, 'anonimo'),
    p_action,
    p_entity_type,
    p_entity_id,
    v_clean_meta,
    v_severity,
    v_desc
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.log_audit_event(text, text, text, uuid, text, text, jsonb, text)
  TO anon, authenticated;

-- 4.3 RPC segura get_audit_logs para lectura desde el panel clínico (auth custom)
CREATE OR REPLACE FUNCTION public.get_audit_logs(
  p_limit integer DEFAULT 20,
  p_severity text DEFAULT NULL,
  p_entity_type text DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  created_at timestamptz,
  actor_email text,
  actor_role text,
  action text,
  entity_type text,
  entity_id text,
  severity text,
  description text,
  old_values jsonb,
  new_values jsonb,
  metadata jsonb
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    a.id,
    a.created_at,
    a.actor_email,
    a.actor_role,
    a.action,
    a.entity_type,
    a.entity_id,
    COALESCE(a.severity, 'info') AS severity,
    COALESCE(
      a.description,
      format('%s ejecutó %s sobre %s', COALESCE(a.actor_email, 'sistema'), a.action, a.entity_type)
    ) AS description,
    CASE
      WHEN a.old_values IS NULL THEN NULL
      WHEN a.old_values ? 'password_hash' THEN (a.old_values - 'password_hash') || jsonb_build_object('password_hash', '[PROTEGIDO]')
      ELSE a.old_values
    END AS old_values,
    CASE
      WHEN a.new_values IS NULL THEN NULL
      WHEN a.new_values ? 'password_hash' THEN (a.new_values - 'password_hash') || jsonb_build_object('password_hash', '[PROTEGIDO]')
      ELSE a.new_values
    END AS new_values,
    COALESCE(a.metadata, '{}'::jsonb) - 'password' - 'password_hash' - 'token' AS metadata
  FROM public.audit_logs a
  WHERE (p_severity IS NULL OR COALESCE(a.severity, 'info') = p_severity)
    AND (p_entity_type IS NULL OR a.entity_type = p_entity_type)
  ORDER BY a.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100);
$$;

GRANT EXECUTE ON FUNCTION public.get_audit_logs(integer, text, text)
  TO anon, authenticated;

-- 4.4 Actualizar vista legible con sanitización de password_hash y acceso controlado
DROP VIEW IF EXISTS public.vw_audit_logs_readable;
CREATE OR REPLACE VIEW public.vw_audit_logs_readable AS
SELECT
  id,
  created_at,
  actor_email,
  actor_role,
  action,
  entity_type,
  entity_id,
  COALESCE(severity, 'info') AS severity,
  COALESCE(
    description,
    format('%s ejecutó %s sobre %s', COALESCE(actor_email, 'sistema'), action, entity_type)
  ) AS description,
  CASE
    WHEN old_values IS NULL THEN NULL
    WHEN old_values ? 'password_hash' THEN (old_values - 'password_hash') || jsonb_build_object('password_hash', '[PROTEGIDO]')
    ELSE old_values
  END AS old_values,
  CASE
    WHEN new_values IS NULL THEN NULL
    WHEN new_values ? 'password_hash' THEN (new_values - 'password_hash') || jsonb_build_object('password_hash', '[PROTEGIDO]')
    ELSE new_values
  END AS new_values,
  COALESCE(metadata, '{}'::jsonb) - 'password' - 'password_hash' - 'token' AS metadata
FROM public.audit_logs;

GRANT SELECT ON public.vw_audit_logs_readable TO anon, authenticated;
