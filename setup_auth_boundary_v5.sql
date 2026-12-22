-- =========================================================================
-- 🔐 АРХИТЕКТУРЕН ЕТАП 4: ЕДИННА СЪРВЪРНА ГРАНИЦА ЗА ПРАВА (v5)
-- =========================================================================
-- Изпълнете този скрипт в Supabase Dashboard -> SQL Editor -> Run
-- СЛЕД setup_security_hardening_v2.sql, setup_audit_fixes_v3.sql и
-- setup_atomic_warehouse_rpcs_v4.sql.
--
-- Какво прави (БЕЗ да чупи терминалите и TV мониторите):
--  1. has_worker_pin(p_email) -> изисква изрично public.is_admin() (allowlist).
--  2. get_worker_pin_lock_statuses() -> позволява само is_admin() OR is_admin_viewer().
--  3. _sanitize_audit_row() -> маскира и iban, телефон/phone, адрес/address,
--     както и details_json / manual_notes в salary_monthly_logs.
--  4. audit_logs -> премахва остарелите политики от setup_admin_audit_tracking.sql
--     и изисква public.is_admin() AND NOT public.is_admin_viewer() за INSERT.
-- =========================================================================

-- 1. has_worker_pin: само изричен админ от admin_roles (fail-closed)
CREATE OR REPLACE FUNCTION public.has_worker_pin(p_email text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_email text := LOWER(TRIM(COALESCE(p_email, '')));
    v_has boolean := false;
BEGIN
    IF auth.uid() IS NULL OR v_email = '' THEN
        RETURN false;
    END IF;
    IF public.is_admin_viewer() OR NOT public.is_admin() THEN
        RETURN false;
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.personal p
        WHERE LOWER(TRIM(COALESCE(p."Имейл", ''))) = v_email
          AND TRIM(COALESCE(p.password, '')) <> ''
    ) INTO v_has;

    RETURN COALESCE(v_has, false);
END;
$$;

REVOKE ALL ON FUNCTION public.has_worker_pin(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.has_worker_pin(text) TO authenticated, service_role;

-- 2. get_worker_pin_lock_statuses: достъпно само за admin или viewer от admin_roles
CREATE OR REPLACE FUNCTION public.get_worker_pin_lock_statuses()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_res jsonb;
BEGIN
    IF auth.uid() IS NULL OR NOT (public.is_admin() OR public.is_admin_viewer()) THEN
        RETURN '[]'::jsonb;
    END IF;

    SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
            'worker_key', a.worker_key,
            'failed_count', a.failed_count,
            'is_locked', COALESCE(a.is_locked, false) OR a.failed_count >= 3,
            'locked_at', a.locked_at,
            'last_attempt_at', a.last_attempt_at
        )
    ), '[]'::jsonb)
    INTO v_res
    FROM public.worker_pin_attempts a;

    RETURN COALESCE(v_res, '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.get_worker_pin_lock_statuses() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_worker_pin_lock_statuses() TO authenticated, service_role;

-- 3. Разширено маскиране в audit_logs (вкл. лични данни и заплати)
CREATE OR REPLACE FUNCTION public._sanitize_audit_row(p_table text, p_row jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_res jsonb := p_row;
    v_tbl text := LOWER(TRIM(COALESCE(p_table, '')));
    v_k text;
BEGIN
    IF v_res IS NULL THEN
        RETURN NULL;
    END IF;

    IF v_tbl IN ('personal', 'admin_secrets', 'salary_monthly_logs') THEN
        FOR v_k IN SELECT key FROM jsonb_object_keys(v_res) AS key
        LOOP
            IF LOWER(v_k) IN (
                'password', 'secret_hash', 'pin',
                'егн', 'egn', 'iban', 'телефон', 'phone', 'адрес', 'address',
                'основна заплата', 'базов бонус', 'ниво',
                'details_json', 'manual_notes'
            ) THEN
                IF v_res ->> v_k IS NULL OR TRIM(COALESCE(v_res ->> v_k, '')) = '' THEN
                    v_res := jsonb_set(v_res, ARRAY[v_k], 'null'::jsonb, true);
                ELSE
                    v_res := jsonb_set(v_res, ARRAY[v_k], '"[СКРИТО]"'::jsonb, true);
                END IF;
            END IF;
        END LOOP;
    END IF;

    RETURN v_res;
END;
$$;

UPDATE public.audit_logs
SET old_data = public._sanitize_audit_row(table_name, old_data),
    new_data = public._sanitize_audit_row(table_name, new_data)
WHERE LOWER(TRIM(COALESCE(table_name, ''))) IN ('personal', 'admin_secrets', 'salary_monthly_logs');

-- 4. Премахване на остарелите audit_logs политики + строг INSERT allowlist
DO $$
BEGIN
    IF to_regclass('public.audit_logs') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Anon read warehouse audit_logs only" ON public.audit_logs;
        DROP POLICY IF EXISTS "Anon insert warehouse audit_logs only" ON public.audit_logs;
        DROP POLICY IF EXISTS "Authenticated read audit_logs" ON public.audit_logs;
        DROP POLICY IF EXISTS "Authenticated insert audit_logs" ON public.audit_logs;
        DROP POLICY IF EXISTS "audit_logs_auth_insert_non_viewer" ON public.audit_logs;
        DROP POLICY IF EXISTS "audit_logs_auth_insert_admin_only" ON public.audit_logs;
        DROP POLICY IF EXISTS "audit_logs_auth_select_admin_or_viewer" ON public.audit_logs;

        CREATE POLICY "audit_logs_auth_select_admin_or_viewer"
            ON public.audit_logs
            FOR SELECT
            TO authenticated
            USING (public.is_admin() OR public.is_admin_viewer());

        CREATE POLICY "audit_logs_auth_insert_admin_only"
            ON public.audit_logs
            FOR INSERT
            TO authenticated
            WITH CHECK (public.is_admin() AND NOT public.is_admin_viewer());
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';
