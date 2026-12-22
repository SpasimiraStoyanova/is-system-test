-- =========================================================================
-- SECURITY HARDENING v2 (ТЕСТОВА СРЕДА)
-- =========================================================================
-- Какво прави този скрипт (БЕЗ да пипа OneSignal функциите):
--  1. Защита срещу brute-force за финансовата парола (finance_pin_attempts:
--     5 грешни опита -> 15 мин. временно заключване) + SET search_path с pg_temp.
--  2. Стриктен allowlist public.is_admin() (admin_roles.role = 'admin'),
--     вместо fail-open NOT is_admin_viewer().
--  3. RPC public.has_worker_pin(p_email) (boolean) за Админ панела, за да НЕ
--     тегли колоната personal.password.
--  4. Премахва plaintext fallback в verify_worker_pin() (след автоматично
--     bcrypt-хеширане на евентуални останали нехеширани стойности).
--  5. Добавя реална сървърна проверка в auto_complete_finished_plans(bigint[])
--     (мониторите продължават да работят, но не може да се затварят чужди
--     незавършени планове!).
--  6. Затяга audit_logs и _sanitize_audit_row() (премахва обратимия md5 префикс,
--     маскира ЕГН/заплати/бонуси/нива/ПИН, премахва anon SELECT/INSERT,
--     закача audit trigger към admin_roles).
--  7. Премахва auto-open политиката "Allow default access" (FOR ALL TO anon).
--  8. Ограничава размера и MIME типовете на buckets `dosieta` и `workshop-photos`.
--  9. Ограничава SELECT върху `admin_roles` (всеки вижда само своя запис или is_admin()).
--
-- ВАЖНО: Изпълнете в Supabase SQL Editor. Преди да се приложи strict is_admin(),
-- проверете дали вашите админ имейли са добавени в public.admin_roles с role = 'admin'!
-- =========================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -------------------------------------------------------------------------
-- 1. Проверка за admin_roles + helper public.is_admin()
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.admin_roles ar
        WHERE LOWER(TRIM(COALESCE(ar.email, ''))) = LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')))
          AND LOWER(TRIM(COALESCE(ar.role, ''))) = 'admin'
    );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM public;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;

-- Гарантираме, че всеки вижда само собствения си ред в admin_roles (админите виждат всички)
DO $$
BEGIN
    IF to_regclass('public.admin_roles') IS NOT NULL THEN
        ALTER TABLE public.admin_roles ENABLE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS "admin_roles_select_authenticated" ON public.admin_roles;
        DROP POLICY IF EXISTS "Allow authenticated read admin_roles" ON public.admin_roles;
        CREATE POLICY "admin_roles_select_self_or_admin"
        ON public.admin_roles FOR SELECT TO authenticated
        USING (
            LOWER(TRIM(COALESCE(email, ''))) = LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')))
            OR public.is_admin()
        );
    END IF;
END $$;

-- -------------------------------------------------------------------------
-- 2. Защита на финансовата парола срещу brute-force + search_path hardening
-- -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.finance_pin_attempts (
    user_key text PRIMARY KEY,
    failed_count integer NOT NULL DEFAULT 0,
    locked_until timestamp with time zone NULL,
    last_attempt_at timestamp with time zone NOT NULL DEFAULT now()
);

ALTER TABLE public.finance_pin_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.finance_pin_attempts FROM anon, authenticated, public;

CREATE OR REPLACE FUNCTION public.verify_finance_pin(p_pin text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_user_email text := LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')));
    v_hash text;
    v_clean_pin text := TRIM(COALESCE(p_pin, ''));
    v_failed integer := 0;
    v_locked_until timestamp with time zone := NULL;
    v_max_attempts constant integer := 5;
    v_lock_minutes constant integer := 15;
    v_ok boolean := false;
BEGIN
    IF auth.uid() IS NULL OR v_user_email = '' THEN
        RETURN false;
    END IF;

    -- Viewer има право да отключва финансовите данни за четене с вярна парола.
    -- Редакциите и смяната на паролата остават блокирани от change_finance_pin и RLS.

    PERFORM pg_advisory_xact_lock(hashtext('finance_pin_attempt|' || v_user_email));

    SELECT failed_count, locked_until
    INTO v_failed, v_locked_until
    FROM public.finance_pin_attempts
    WHERE user_key = v_user_email;

    IF v_locked_until IS NOT NULL AND v_locked_until > now() THEN
        RAISE EXCEPTION 'Твърде много грешни опити за финансова парола. Опитайте отново след % мин.',
            GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_locked_until - now())) / 60.0));
    END IF;

    IF v_clean_pin = '' THEN
        RETURN false;
    END IF;

    SELECT secret_hash INTO v_hash
    FROM public.admin_secrets
    WHERE secret_key = 'finance_pin'
    LIMIT 1;

    IF v_hash IS NULL OR TRIM(v_hash) = '' THEN
        RETURN false;
    END IF;

    v_ok := (crypt(v_clean_pin, v_hash) = v_hash);

    IF v_ok THEN
        DELETE FROM public.finance_pin_attempts WHERE user_key = v_user_email;
        RETURN true;
    END IF;

    v_failed := COALESCE(v_failed, 0) + 1;
    IF v_failed >= v_max_attempts THEN
        INSERT INTO public.finance_pin_attempts (user_key, failed_count, locked_until, last_attempt_at)
        VALUES (v_user_email, 0, now() + make_interval(mins => v_lock_minutes), now())
        ON CONFLICT (user_key) DO UPDATE
        SET failed_count = 0,
            locked_until = now() + make_interval(mins => v_lock_minutes),
            last_attempt_at = now();
    ELSE
        INSERT INTO public.finance_pin_attempts (user_key, failed_count, locked_until, last_attempt_at)
        VALUES (v_user_email, v_failed, NULL, now())
        ON CONFLICT (user_key) DO UPDATE
        SET failed_count = EXCLUDED.failed_count,
            locked_until = NULL,
            last_attempt_at = now();
    END IF;

    RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_finance_pin(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.verify_finance_pin(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.change_finance_pin(
    p_old_pin text,
    p_new_pin text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_user_email text := LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')));
    v_old text := TRIM(COALESCE(p_old_pin, ''));
    v_new text := TRIM(COALESCE(p_new_pin, ''));
    v_old_ok boolean := false;
BEGIN
    IF auth.uid() IS NULL OR v_user_email = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Необходим е вход в системата.');
    END IF;

    IF public.is_admin_viewer() OR NOT public.is_admin() THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Само оторизирани администратори могат да сменят финансовата парола.');
    END IF;

    IF LENGTH(v_new) < 6 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Новата финансова парола трябва да е поне 6 символа.');
    END IF;

    v_old_ok := public.verify_finance_pin(v_old);
    IF NOT v_old_ok THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Текущата финансова парола е грешна.');
    END IF;

    INSERT INTO public.admin_secrets (secret_key, secret_hash, updated_by, updated_at)
    VALUES ('finance_pin', crypt(v_new, gen_salt('bf', 10)), v_user_email, now())
    ON CONFLICT (secret_key) DO UPDATE
    SET secret_hash = EXCLUDED.secret_hash,
        updated_by = EXCLUDED.updated_by,
        updated_at = now();

    RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.change_finance_pin(text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.change_finance_pin(text, text) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 3. RPC has_worker_pin(p_email) — проверява дали служител има зададен ПИН,
--    без да връща колоната `password` към браузъра
-- -------------------------------------------------------------------------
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
    IF public.is_admin_viewer() THEN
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

-- -------------------------------------------------------------------------
-- 4. Хеширане на евентуални останали plaintext пароли + махане на plaintext fallback
-- -------------------------------------------------------------------------
UPDATE public.personal
SET password = crypt(TRIM(password), gen_salt('bf', 10))
WHERE password IS NOT NULL
  AND TRIM(password) <> ''
  AND TRIM(password) !~ '^\$2[aby]\$[0-9]{2}\$.{53}$';

CREATE OR REPLACE FUNCTION public.verify_worker_pin(
    p_email text,
    p_pin text,
    p_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_clean_email    text := LOWER(TRIM(COALESCE(p_email, '')));
    v_clean_name     text := LOWER(TRIM(COALESCE(p_name, '')));
    v_clean_pin      text := TRIM(COALESCE(p_pin, ''));
    v_row            record;
    v_attempt_key    text;
    v_failed_count   integer := 0;
    v_is_locked      boolean := false;
    v_locked_until   timestamp with time zone := NULL;
    v_max_attempts   constant integer := 3;
    v_stored_pwd     text;
    v_pin_matches    boolean := false;
BEGIN
    IF v_clean_email <> '' THEN
        SELECT id, "Имейл", "Име", "Длъжност", "Статус", password
        INTO v_row
        FROM public.personal
        WHERE LOWER(TRIM(COALESCE("Имейл", ''))) = v_clean_email
        LIMIT 1;
    ELSIF v_clean_name <> '' THEN
        SELECT id, "Имейл", "Име", "Длъжност", "Статус", password
        INTO v_row
        FROM public.personal
        WHERE LOWER(TRIM(COALESCE("Име", ''))) = v_clean_name
        LIMIT 1;
    ELSE
        RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'error', 'Не е подаден имейл или име.');
    END IF;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'error', 'Не е намерен профил в списъка на персонала.');
    END IF;

    IF COALESCE(v_row."Статус", '') = 'Блокиран' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'BLOCKED', 'error', 'Достъпът на вашия профил е временно блокиран.');
    END IF;

    v_stored_pwd := TRIM(COALESCE(v_row.password, ''));
    IF v_stored_pwd = '' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NO_PIN', 'error', 'За вашия профил все още не е зададен ПИН / парола. Моля, обърнете се към администратор.');
    END IF;

    -- Приемаме САМО валиден bcrypt хеш (без plaintext fallback)
    IF v_stored_pwd !~ '^\$2[aby]\$[0-9]{2}\$.{53}$' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NO_PIN', 'error', 'ПИН кодът трябва да бъде зададен наново от администратор.');
    END IF;

    v_attempt_key := COALESCE(NULLIF(LOWER(TRIM(COALESCE(v_row."Имейл", ''))), ''), 'id:' || v_row.id::text);
    PERFORM pg_advisory_xact_lock(hashtext('worker_pin_attempt|' || v_attempt_key));

    SELECT a.failed_count, COALESCE(a.is_locked, false), a.locked_until
    INTO v_failed_count, v_is_locked, v_locked_until
    FROM public.worker_pin_attempts a
    WHERE a.worker_key = v_attempt_key;

    IF v_is_locked OR COALESCE(v_failed_count, 0) >= v_max_attempts THEN
        RETURN jsonb_build_object(
            'ok', false,
            'code', 'PIN_LOCKED',
            'attempts_left', 0,
            'error', 'Достъпът до досието е блокиран след 3 грешни ПИН опита. Обърнете се към администратор, за да ви отключи.'
        );
    END IF;

    IF v_clean_pin <> '' THEN
        v_pin_matches := (crypt(v_clean_pin, v_stored_pwd) = v_stored_pwd);
    END IF;

    IF NOT v_pin_matches THEN
        v_failed_count := COALESCE(v_failed_count, 0) + 1;

        IF v_failed_count >= v_max_attempts THEN
            INSERT INTO public.worker_pin_attempts (worker_key, failed_count, is_locked, locked_at, locked_until, last_attempt_at)
            VALUES (v_attempt_key, v_max_attempts, true, now(), NULL, now())
            ON CONFLICT (worker_key) DO UPDATE
            SET failed_count = EXCLUDED.failed_count,
                is_locked = true,
                locked_at = now(),
                locked_until = NULL,
                last_attempt_at = now();

            RETURN jsonb_build_object(
                'ok', false,
                'code', 'PIN_LOCKED',
                'attempts_left', 0,
                'error', 'Въведени са 3 поредни грешни ПИН кода. Достъпът е блокиран — обърнете се към администратор за отключване.'
            );
        ELSE
            INSERT INTO public.worker_pin_attempts (worker_key, failed_count, is_locked, locked_at, locked_until, last_attempt_at)
            VALUES (v_attempt_key, v_failed_count, false, NULL, NULL, now())
            ON CONFLICT (worker_key) DO UPDATE
            SET failed_count = EXCLUDED.failed_count,
                is_locked = false,
                locked_at = NULL,
                locked_until = NULL,
                last_attempt_at = now();

            RETURN jsonb_build_object(
                'ok', false,
                'code', 'WRONG_PIN',
                'attempts_left', v_max_attempts - v_failed_count,
                'error', format('Въведената парола / ПИН код е грешен. Оставащи опити: %s от %s.', v_max_attempts - v_failed_count, v_max_attempts)
            );
        END IF;
    END IF;

    DELETE FROM public.worker_pin_attempts WHERE worker_key = v_attempt_key;

    RETURN jsonb_build_object(
        'ok', true,
        'code', 'OK',
        'id', v_row.id,
        'email', LOWER(TRIM(COALESCE(v_row."Имейл", ''))),
        'name', COALESCE(NULLIF(TRIM(v_row."Име"), ''), v_row."Имейл"),
        'position', COALESCE(v_row."Длъжност", ''),
        'status', COALESCE(v_row."Статус", '')
    );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_worker_pin(text, text, text) FROM public;
GRANT EXECUTE ON FUNCTION public.verify_worker_pin(text, text, text) TO anon, authenticated, service_role;

-- -------------------------------------------------------------------------
-- 5. Сървърна валидация в auto_complete_finished_plans(bigint[])
--    (TV мониторите продължават да работят, но не може да се затваря незавършен план)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auto_complete_finished_plans(
    p_plan_ids bigint[]
)
RETURNS bigint[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_updated bigint[] := ARRAY[]::bigint[];
    v_plan record;
    v_target numeric;
    v_has_route boolean := false;
    v_unmet_ops integer := 0;
BEGIN
    IF p_plan_ids IS NULL OR array_length(p_plan_ids, 1) IS NULL THEN
        RETURN ARRAY[]::bigint[];
    END IF;

    FOR v_plan IN
        SELECT id, "ID Детайл", "Целево количество"
        FROM public.plan
        WHERE id = ANY(p_plan_ids)
          AND "Статус" = 'Активен'
    LOOP
        v_target := COALESCE(NULLIF(regexp_replace(REPLACE(COALESCE(v_plan."Целево количество"::text, '0'), ',', '.'), '[^0-9.-]', '', 'g'), '')::numeric, 0);
        IF v_target <= 0 OR TRIM(COALESCE(v_plan."ID Детайл", '')) = '' THEN
            CONTINUE;
        END IF;

        -- Проверяваме дали детайлът има маршрут и дали всяка операция в него е достигнала целевото количество
        SELECT EXISTS (
            SELECT 1
            FROM public.marshruti m
            WHERE LOWER(TRIM(COALESCE(m."Код на детайла", ''))) = LOWER(TRIM(COALESCE(v_plan."ID Детайл", '')))
              AND TRIM(COALESCE(m."Име на операция", '')) <> ''
        ) INTO v_has_route;

        IF NOT v_has_route THEN
            CONTINUE;
        END IF;

        SELECT COUNT(*)
        INTO v_unmet_ops
        FROM (
            SELECT DISTINCT LOWER(TRIM(m."Име на операция")) AS op_name
            FROM public.marshruti m
            WHERE LOWER(TRIM(COALESCE(m."Код на детайла", ''))) = LOWER(TRIM(COALESCE(v_plan."ID Детайл", '')))
              AND TRIM(COALESCE(m."Име на операция", '')) <> ''
        ) req
        LEFT JOIN (
            SELECT
                LOWER(TRIM(o."Операция")) AS op_name,
                SUM(COALESCE(NULLIF(regexp_replace(REPLACE(COALESCE(o."Количество"::text, '0'), ',', '.'), '[^0-9.-]', '', 'g'), '')::numeric, 0)) AS done_qty
            FROM public.otcheti o
            WHERE (
                o."ID План"::text = v_plan.id::text
                OR (o."ID План" IS NULL AND LOWER(TRIM(COALESCE(o."ID Детайл", ''))) = LOWER(TRIM(COALESCE(v_plan."ID Детайл", ''))))
            )
              AND LOWER(TRIM(COALESCE(o."Статус", ''))) IN ('отчетено', 'изпратено')
            GROUP BY LOWER(TRIM(o."Операция"))
        ) done
          ON done.op_name = req.op_name
          OR done.op_name LIKE '%' || req.op_name || '%'
        WHERE COALESCE(done.done_qty, 0) < v_target;

        IF v_unmet_ops = 0 THEN
            UPDATE public.plan
            SET "Статус" = 'Завършен'
            WHERE id = v_plan.id
              AND "Статус" = 'Активен';
            v_updated := array_append(v_updated, v_plan.id);
        END IF;
    END LOOP;

    RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_complete_finished_plans(bigint[]) FROM public;
GRANT EXECUTE ON FUNCTION public.auto_complete_finished_plans(bigint[]) TO anon, authenticated, service_role;

-- -------------------------------------------------------------------------
-- 6. По-строго маскиране в audit_logs (без обратим md5 префикс) + забрана за anon
-- -------------------------------------------------------------------------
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
    v_k text;
BEGIN
    IF v_res IS NULL THEN
        RETURN NULL;
    END IF;

    -- Маскираме чувствителни полета в personal и admin_secrets (необратимо)
    IF LOWER(TRIM(COALESCE(p_table, ''))) IN ('personal', 'admin_secrets') THEN
        FOR v_k IN SELECT key FROM jsonb_object_keys(v_res) AS key
        LOOP
            IF LOWER(v_k) IN ('password', 'secret_hash', 'pin', 'егн', 'egn', 'основна заплата', 'базов бонус', 'ниво') THEN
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

-- Почистваме стари audit_logs записи, останали с ЕГН или md5-хеш на парола
UPDATE public.audit_logs
SET old_data = public._sanitize_audit_row(table_name, old_data),
    new_data = public._sanitize_audit_row(table_name, new_data)
WHERE LOWER(TRIM(COALESCE(table_name, ''))) IN ('personal', 'admin_secrets');

DO $$
BEGIN
    IF to_regclass('public.audit_logs') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Allow anon insert audit_logs" ON public.audit_logs;
        DROP POLICY IF EXISTS "Allow anon select audit_logs" ON public.audit_logs;
        DROP POLICY IF EXISTS "Allow public read audit_logs" ON public.audit_logs;
        DROP POLICY IF EXISTS "Allow authenticated insert audit_logs" ON public.audit_logs;

        REVOKE ALL ON public.audit_logs FROM anon, public;
        GRANT SELECT, INSERT ON public.audit_logs TO authenticated;

        CREATE POLICY "audit_logs_auth_insert_non_viewer"
        ON public.audit_logs FOR INSERT TO authenticated
        WITH CHECK (
            auth.uid() IS NOT NULL
            AND NOT public.is_admin_viewer()
        );
    END IF;
END $$;

-- Закачаме audit trigger към admin_roles, за да се записват смени на роли
DO $$
BEGIN
    IF to_regclass('public.admin_roles') IS NOT NULL
       AND to_regprocedure('public.audit_log_trigger()') IS NOT NULL THEN
        DROP TRIGGER IF EXISTS trg_audit_admin_roles ON public.admin_roles;
        CREATE TRIGGER trg_audit_admin_roles
        AFTER INSERT OR UPDATE OR DELETE ON public.admin_roles
        FOR EACH ROW EXECUTE FUNCTION public.audit_log_trigger();
    END IF;
END $$;

-- -------------------------------------------------------------------------
-- 7. Премахване на auto-open политиката "Allow default access" И създаване
--    на явни политики за оперативните таблици, нужни на терминала и мониторите
--    (без да се пипат чувствителните таблици като personal, salary_*, admin_roles,
--     admin_secrets, audit_logs, acc_*, planner_bobini и т.н.)
-- -------------------------------------------------------------------------
DO $$
DECLARE
    v_pol record;
    v_tbl text;
    v_term_ro_tables text[] := ARRAY[
        'bom', 'marshruti', 'Номенклатура', 'sklad_bufferi', 'stock', 'sklad_history',
        'system_commands', 'factory_rooms', 'factory_machines', 'factory_tools',
        'tooling_inventory', 'factory_tool_calibrations', 'porachki_materiali',
        'audit_3s_auditors', 'audit_3s_areas', 'audit_3s_templates', 'audit_3s_workers'
    ];
    v_term_rw_tables text[] := ARRAY[
        'otcheti', 'inventory', 'inventory_gp', 'inventory_wip', 'sklad',
        'material_requests', 'factory_events', 'factory_maintenance_log',
        'tooling_requests', 'probi', 'probi_components', 'probi_inventory',
        'task_reminders', 'worker_machines'
    ];
BEGIN
    -- Премахваме старата глобална политика "Allow default access"
    FOR v_pol IN
        SELECT schemaname, tablename, policyname
        FROM pg_policies
        WHERE schemaname = 'public'
          AND policyname = 'Allow default access'
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', v_pol.policyname, v_pol.schemaname, v_pol.tablename);
    END LOOP;

    -- chekiraniya: терминал/check-in има нужда от SELECT + INSERT; админ (не-viewer) — пълен достъп
    IF to_regclass('public.chekiraniya') IS NOT NULL THEN
        ALTER TABLE public.chekiraniya ENABLE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS "chekiraniya_anon_select" ON public.chekiraniya;
        DROP POLICY IF EXISTS "chekiraniya_anon_insert" ON public.chekiraniya;
        DROP POLICY IF EXISTS "chekiraniya_auth_select" ON public.chekiraniya;
        DROP POLICY IF EXISTS "chekiraniya_admin_write" ON public.chekiraniya;
        CREATE POLICY "chekiraniya_anon_select" ON public.chekiraniya FOR SELECT TO anon USING (true);
        CREATE POLICY "chekiraniya_anon_insert" ON public.chekiraniya FOR INSERT TO anon WITH CHECK (true);
        CREATE POLICY "chekiraniya_auth_select" ON public.chekiraniya FOR SELECT TO authenticated USING (true);
        CREATE POLICY "chekiraniya_admin_write" ON public.chekiraniya FOR ALL TO authenticated
            USING (NOT public.is_admin_viewer()) WITH CHECK (NOT public.is_admin_viewer());
    END IF;

    -- Таблици само за четене от терминала/мониторите; админ (не-viewer) — пълен достъп
    FOREACH v_tbl IN ARRAY v_term_ro_tables
    LOOP
        IF to_regclass('public.' || quote_ident(v_tbl)) IS NOT NULL THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_tbl);
            EXECUTE format('DROP POLICY IF EXISTS "op_ro_anon_select" ON public.%I', v_tbl);
            EXECUTE format('DROP POLICY IF EXISTS "op_ro_auth_select" ON public.%I', v_tbl);
            EXECUTE format('DROP POLICY IF EXISTS "op_ro_admin_write" ON public.%I', v_tbl);
            EXECUTE format('CREATE POLICY "op_ro_anon_select" ON public.%I FOR SELECT TO anon USING (true)', v_tbl);
            EXECUTE format('CREATE POLICY "op_ro_auth_select" ON public.%I FOR SELECT TO authenticated USING (true)', v_tbl);
            EXECUTE format('CREATE POLICY "op_ro_admin_write" ON public.%I FOR ALL TO authenticated USING (NOT public.is_admin_viewer()) WITH CHECK (NOT public.is_admin_viewer())', v_tbl);
        END IF;
    END LOOP;

    -- Оперативни таблици за работа на терминала/пакетажа; админ (не-viewer) — пълен достъп
    FOREACH v_tbl IN ARRAY v_term_rw_tables
    LOOP
        IF to_regclass('public.' || quote_ident(v_tbl)) IS NOT NULL THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_tbl);
            EXECUTE format('DROP POLICY IF EXISTS "op_rw_anon_all" ON public.%I', v_tbl);
            EXECUTE format('DROP POLICY IF EXISTS "op_rw_auth_select" ON public.%I', v_tbl);
            EXECUTE format('DROP POLICY IF EXISTS "op_rw_admin_write" ON public.%I', v_tbl);
            EXECUTE format('CREATE POLICY "op_rw_anon_all" ON public.%I FOR ALL TO anon USING (true) WITH CHECK (true)', v_tbl);
            EXECUTE format('CREATE POLICY "op_rw_auth_select" ON public.%I FOR SELECT TO authenticated USING (true)', v_tbl);
            EXECUTE format('CREATE POLICY "op_rw_admin_write" ON public.%I FOR ALL TO authenticated USING (NOT public.is_admin_viewer()) WITH CHECK (NOT public.is_admin_viewer())', v_tbl);
        END IF;
    END LOOP;
END $$;

-- -------------------------------------------------------------------------
-- 8. Ограничаване на размер и MIME типове в Storage buckets
-- -------------------------------------------------------------------------
DO $$
BEGIN
    UPDATE storage.buckets
    SET public = false,
        file_size_limit = 15728640, -- 15 MB
        allowed_mime_types = ARRAY[
            'application/pdf',
            'image/jpeg', 'image/png', 'image/webp',
            'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-excel',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'text/csv', 'text/plain', 'application/rtf',
            'application/vnd.oasis.opendocument.text',
            'application/vnd.oasis.opendocument.spreadsheet'
        ]
    WHERE id = 'dosieta';

    UPDATE storage.buckets
    SET file_size_limit = 10485760, -- 10 MB
        allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']
    WHERE id = 'workshop-photos';
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Неуспешно обновяване на лимити за storage buckets: %', SQLERRM;
END $$;

-- -------------------------------------------------------------------------
-- 9. Разрешава преход към '📦 Опакован' САМО от статус 'Завършен'
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_plan_packed(
    p_plan_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_plan        record;
    v_target_qty  numeric;
    v_packed_qty  numeric := 0;
BEGIN
    IF p_plan_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'code', 'INVALID_ID');
    END IF;

    SELECT id, "Целево количество", "Статус"
    INTO v_plan
    FROM public.plan
    WHERE id = p_plan_id
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
    END IF;

    IF v_plan."Статус" <> 'Завършен' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NOT_COMPLETED', 'status', v_plan."Статус");
    END IF;

    v_target_qty := COALESCE(v_plan."Целево количество", 0);
    IF v_target_qty <= 0 THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NO_TARGET');
    END IF;

    SELECT COALESCE(SUM(COALESCE("Количество", 0)), 0)
    INTO v_packed_qty
    FROM public.otcheti
    WHERE "Статус" = 'Отчетено'
      AND "Операция" ILIKE 'Опаковане - Кашон №%'
      AND p_plan_id::text = ANY(regexp_split_to_array(COALESCE("ID План", ''), '\s*,\s*'));

    IF v_packed_qty >= v_target_qty THEN
        UPDATE public.plan
        SET "Статус" = '📦 Опакован'
        WHERE id = p_plan_id
          AND "Статус" = 'Завършен';
        RETURN jsonb_build_object('ok', true, 'code', 'PACKED', 'packed_qty', v_packed_qty, 'target_qty', v_target_qty);
    END IF;

    RETURN jsonb_build_object('ok', false, 'code', 'NOT_ENOUGH_PACKED', 'packed_qty', v_packed_qty, 'target_qty', v_target_qty);
END;
$$;

REVOKE ALL ON FUNCTION public.mark_plan_packed(bigint) FROM public;
GRANT EXECUTE ON FUNCTION public.mark_plan_packed(bigint) TO anon, authenticated, service_role;

-- -------------------------------------------------------------------------
-- 10. Опресняване на PostgREST кеша
-- -------------------------------------------------------------------------
NOTIFY pgrst, 'reload schema';
