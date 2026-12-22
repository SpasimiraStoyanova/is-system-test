DO $$ BEGIN RAISE EXCEPTION 'DEPRECATED: setup_admin_audit_tracking.sql е остарял и би отслабил RLS и санитайзването на audit_logs! Ползвайте setup_security_hardening_v2.sql + setup_audit_fixes_v3.sql.'; END $$;

-- =========================================================================
-- 👤 ПРОСЛЕДЯВАНЕ КОЙ АДМИНИСТРАТОР ПРАВИ ПРОМЕНИТЕ (ADMIN AUDIT TRACKING)
-- =========================================================================
-- Изпълнете този скрипт веднъж в Supabase Dashboard -> SQL Editor -> Run.
-- Той:
-- 1. Добавя колони changed_by и changed_by_email в public.audit_logs
-- 2. Обновява audit_log_trigger() автоматично да извлича логнатия админ от JWT
--    и да намира името му по имейл в таблица public.personal
-- 3. Закача одит тригера към всички важни административни таблици
-- =========================================================================

ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS changed_by text;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS changed_by_email text;

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow all on audit_logs" ON public.audit_logs;
DROP POLICY IF EXISTS "Allow default access" ON public.audit_logs;
DROP POLICY IF EXISTS "Enable read access for all users" ON public.audit_logs;
DROP POLICY IF EXISTS "Allow insert audit_logs for authenticated and anon" ON public.audit_logs;
DROP POLICY IF EXISTS "Anon read warehouse audit_logs only" ON public.audit_logs;
DROP POLICY IF EXISTS "Anon insert warehouse audit_logs only" ON public.audit_logs;
DROP POLICY IF EXISTS "Authenticated read audit_logs" ON public.audit_logs;
DROP POLICY IF EXISTS "Authenticated insert audit_logs" ON public.audit_logs;

-- Анонимните екрани (Инвентарен Детектив) имат достъп САМО до складовите таблици,
-- без никакъв достъп до personal, salary_monthly_logs и др.
CREATE POLICY "Anon read warehouse audit_logs only"
ON public.audit_logs
FOR SELECT
TO anon
USING (table_name IN ('inventory', 'inventory_gp', 'inventory_wip', 'sklad'));

CREATE POLICY "Anon insert warehouse audit_logs only"
ON public.audit_logs
FOR INSERT
TO anon
WITH CHECK (table_name IN ('inventory', 'inventory_gp', 'inventory_wip', 'sklad'));

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'is_admin_viewer'
    ) THEN
        EXECUTE $pol$
            CREATE POLICY "Authenticated read audit_logs"
            ON public.audit_logs
            FOR SELECT
            TO authenticated
            USING (
                table_name NOT IN ('personal', 'salary_monthly_logs', 'salary_bonus_rules', 'admin_secrets', 'admin_roles')
                OR NOT public.is_admin_viewer()
            )
        $pol$;
    ELSE
        EXECUTE $pol$
            CREATE POLICY "Authenticated read audit_logs"
            ON public.audit_logs
            FOR SELECT
            TO authenticated
            USING (true)
        $pol$;
    END IF;
END;
$$;

CREATE POLICY "Authenticated insert audit_logs"
ON public.audit_logs
FOR INSERT
TO authenticated
WITH CHECK (true);

REVOKE ALL ON public.audit_logs FROM public;
GRANT SELECT, INSERT ON public.audit_logs TO anon, authenticated;

-- Помощна функция за маскиране на пароли/ПИН-ове преди запис в audit_logs
CREATE OR REPLACE FUNCTION public._sanitize_audit_row(
    p_table text,
    p_row jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_res jsonb := p_row;
    v_pwd text;
BEGIN
    IF v_res IS NULL THEN
        RETURN NULL;
    END IF;

    IF LOWER(TRIM(COALESCE(p_table, ''))) = 'personal' THEN
        IF v_res ? 'password' THEN
            v_pwd := TRIM(COALESCE(v_res->>'password', ''));
            IF v_pwd = '' THEN
                v_res := jsonb_set(v_res, '{password}', 'null'::jsonb, true);
            ELSIF v_pwd NOT LIKE '•••_%' THEN
                v_res := jsonb_set(
                    v_res,
                    '{password}',
                    to_jsonb('•••_' || substr(md5(v_pwd), 1, 8)),
                    true
                );
            END IF;
        END IF;

        IF v_res ? 'ЕГН' THEN
            v_res := jsonb_set(v_res, '{ЕГН}', '"[REDACTED]"'::jsonb, true);
        END IF;
        IF v_res ? 'egn' THEN
            v_res := jsonb_set(v_res, '{egn}', '"[REDACTED]"'::jsonb, true);
        END IF;
    END IF;

    RETURN v_res;
END;
$$;

-- Помощна функция за резолвиране на текущия потребител (Име от personal / JWT)
CREATE OR REPLACE FUNCTION public.resolve_current_actor_info(
    OUT actor_name text,
    OUT actor_email text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_jwt jsonb;
    v_email text;
    v_name text;
BEGIN
    BEGIN
        v_jwt := auth.jwt();
    EXCEPTION WHEN OTHERS THEN
        v_jwt := NULL;
    END;

    v_email := NULLIF(TRIM(COALESCE(
        v_jwt ->> 'email',
        current_setting('request.jwt.claim.email', true),
        ''
    )), '');

    IF v_email IS NOT NULL THEN
        SELECT NULLIF(TRIM("Име"), '')
        INTO v_name
        FROM public.personal
        WHERE LOWER(TRIM("Имейл")) = LOWER(v_email)
        LIMIT 1;

        IF v_name IS NULL THEN
            v_name := NULLIF(TRIM(COALESCE(
                v_jwt -> 'user_metadata' ->> 'full_name',
                v_jwt -> 'user_metadata' ->> 'name',
                ''
            )), '');
        END IF;

        actor_email := v_email;
        actor_name := COALESCE(v_name, v_email);
    ELSE
        actor_email := NULL;
        actor_name := NULL;
    END IF;
END;
$$;

-- Обновена универсална тригер функция за audit_logs
CREATE OR REPLACE FUNCTION public.audit_log_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_actor_name text;
    v_actor_email text;
    v_old jsonb;
    v_new jsonb;
BEGIN
    SELECT actor_name, actor_email INTO v_actor_name, v_actor_email
    FROM public.resolve_current_actor_info();

    IF TG_OP = 'DELETE' THEN
        v_old := public._sanitize_audit_row(TG_TABLE_NAME, row_to_json(OLD)::jsonb);
        INSERT INTO public.audit_logs (table_name, action_type, old_data, changed_at, changed_by, changed_by_email)
        VALUES (TG_TABLE_NAME, TG_OP, v_old, now(), v_actor_name, v_actor_email);
        RETURN OLD;
    ELSIF TG_OP = 'UPDATE' THEN
        v_old := public._sanitize_audit_row(TG_TABLE_NAME, row_to_json(OLD)::jsonb);
        v_new := public._sanitize_audit_row(TG_TABLE_NAME, row_to_json(NEW)::jsonb);
        IF v_old IS DISTINCT FROM v_new THEN
            INSERT INTO public.audit_logs (table_name, action_type, old_data, new_data, changed_at, changed_by, changed_by_email)
            VALUES (TG_TABLE_NAME, TG_OP, v_old, v_new, now(), v_actor_name, v_actor_email);
        END IF;
        RETURN NEW;
    ELSIF TG_OP = 'INSERT' THEN
        v_new := public._sanitize_audit_row(TG_TABLE_NAME, row_to_json(NEW)::jsonb);
        INSERT INTO public.audit_logs (table_name, action_type, new_data, changed_at, changed_by, changed_by_email)
        VALUES (TG_TABLE_NAME, TG_OP, v_new, now(), v_actor_name, v_actor_email);
        RETURN NEW;
    END IF;
    RETURN NULL;
END;
$$;

-- Закачане на тригера към всички основни и административни таблици (ако съществуват)
DO $$
DECLARE
    t text;
BEGIN
    FOR t IN SELECT unnest(ARRAY[
        'plan',
        'marshruti',
        'bom',
        'Номенклатура',
        'sklad',
        'inventory',
        'inventory_gp',
        'inventory_wip',
        'personal',
        'porachki_materiali',
        'tooling_inventory',
        'factory_machines',
        'factory_tools',
        'factory_rooms',
        'salary_bonus_rules',
        'salary_monthly_logs',
        'audit_3s_auditors',
        'otcheti',
        'probi',
        'probi_components',
        'probi_inventory',
        'tooling_requests',
        'factory_tool_calibrations',
        'equipment_protocols',
        'spot_audits',
        'task_reminders',
        'material_requests'
    ])
    LOOP
        IF EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = t
        ) THEN
            EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_log ON public.%I', t);
            EXECUTE format('CREATE TRIGGER trg_audit_log AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.audit_log_trigger()', t);
        END IF;
    END LOOP;
END;
$$;

-- Еднократно изчистване на евентуални стари пароли в чист текст от audit_logs за personal
UPDATE public.audit_logs
SET old_data = public._sanitize_audit_row('personal', old_data),
    new_data = public._sanitize_audit_row('personal', new_data)
WHERE table_name = 'personal'
  AND (
      (old_data IS NOT NULL AND old_data ? 'password' AND old_data->>'password' IS NOT NULL AND TRIM(old_data->>'password') <> '' AND TRIM(old_data->>'password') NOT LIKE '•••_%')
      OR
      (new_data IS NOT NULL AND new_data ? 'password' AND new_data->>'password' IS NOT NULL AND TRIM(new_data->>'password') <> '' AND TRIM(new_data->>'password') NOT LIKE '•••_%')
  );

REVOKE ALL ON FUNCTION public._sanitize_audit_row(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_current_actor_info() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.audit_log_trigger() FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';

