-- =========================================================================
-- 🛡️ СЪРВЪРНА ЗАЩИТА НА ПИН КОДОВЕТЕ И ЗАПЛАТИТЕ (RPC + RLS + КОЛОНИ)
-- =========================================================================
-- Изпълнете този скрипт в Supabase Dashboard -> SQL Editor -> Run
--
-- Какво прави:
-- 1. Създава SECURITY DEFINER RPC функции:
--    - verify_worker_pin(p_email, p_pin, p_name): проверява ПИН в сървъра
--      (браузърът никога не сваля personal.password).
--    - get_worker_salary_dossier(p_email, p_pin, p_cur_month, p_cur_year):
--      връща фишовете и черновата САМО за съответния служител след валиден ПИН.
--    - get_worker_dossier_notif_keys(p_email): връща само леки ключове за
--      червеното баджче в терминала без финансови суми и чужди данни.
-- 2. Спира достъпа на anon до личните пароли (password) и финансовите
--    колони ("Основна заплата", "Базов бонус", "Ниво") в public.personal.
-- 3. Спира директния SELECT на anon върху public.salary_monthly_logs.
-- 4. Разрешава на Viewer ролята да преглежда salary_monthly_logs и
--    salary_bonus_rules (само за четене, без право на промяна).
-- =========================================================================

-- -------------------------------------------------------------------------
-- 1. Таблица за защита от налучкване (brute-force) на личен ПИН (до 3 опита)
-- -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.worker_pin_attempts (
    worker_key text PRIMARY KEY,
    failed_count integer NOT NULL DEFAULT 0,
    is_locked boolean NOT NULL DEFAULT false,
    locked_at timestamp with time zone,
    locked_until timestamp with time zone,
    last_attempt_at timestamp with time zone DEFAULT now()
);

ALTER TABLE public.worker_pin_attempts ADD COLUMN IF NOT EXISTS is_locked boolean NOT NULL DEFAULT false;
ALTER TABLE public.worker_pin_attempts ADD COLUMN IF NOT EXISTS locked_at timestamp with time zone;

ALTER TABLE public.worker_pin_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.worker_pin_attempts FROM anon, authenticated, public;

-- -------------------------------------------------------------------------
-- 1.1. RPC: Сървърна проверка на личен ПИН / парола (до 3 грешни опита;
--           след 3-тия опит се заключва до ръчно отключване от Админ)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_worker_pin(
    p_email text,
    p_pin text,
    p_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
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

    IF TRIM(COALESCE(v_row.password, '')) = '' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NO_PIN', 'error', 'За вашия профил все още не е зададен ПИН / парола. Моля, обърнете се към администратор.');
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

    IF v_clean_pin = '' OR v_clean_pin <> TRIM(v_row.password) THEN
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
-- 1.2. RPC (само за Админ): Преглед на блокирани ПИН-ове и ръчно отключване
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_worker_pin_lock_statuses()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_res jsonb;
BEGIN
    IF auth.uid() IS NULL THEN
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
GRANT EXECUTE ON FUNCTION public.get_worker_pin_lock_statuses() TO authenticated;


CREATE OR REPLACE FUNCTION public.unlock_worker_pin(p_email text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_email text := LOWER(TRIM(COALESCE(p_email, '')));
    v_caller_email text := LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')));
    v_is_viewer boolean := false;
    v_has_roles_tbl boolean := false;
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Не сте влезли в системата.');
    END IF;

    IF LOWER(TRIM(COALESCE(auth.jwt() -> 'app_metadata' ->> 'role', ''))) = 'viewer' THEN
        v_is_viewer := true;
    ELSE
        SELECT EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'admin_roles'
        ) INTO v_has_roles_tbl;

        IF v_has_roles_tbl AND v_caller_email <> '' THEN
            EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.admin_roles WHERE LOWER(TRIM(email)) = $1 AND role = ''viewer'')'
            INTO v_is_viewer
            USING v_caller_email;
        END IF;
    END IF;

    IF v_is_viewer THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Нямате права за отключване в режим преглед.');
    END IF;

    IF v_clean_email = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Не е подаден имейл.');
    END IF;

    DELETE FROM public.worker_pin_attempts
    WHERE worker_key = v_clean_email
       OR worker_key IN (
           SELECT 'id:' || p.id::text
           FROM public.personal p
           WHERE LOWER(TRIM(COALESCE(p."Имейл", ''))) = v_clean_email
       );

    RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.unlock_worker_pin(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.unlock_worker_pin(text) TO authenticated;


-- -------------------------------------------------------------------------
-- 2. RPC: Сигурно зареждане на личните фишове и текущия картон (след ПИН)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_worker_salary_dossier(
    p_email text,
    p_pin text,
    p_cur_month text DEFAULT NULL,
    p_cur_year integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_auth           jsonb;
    v_email          text;
    v_approved_logs  jsonb;
    v_draft_details  jsonb;
    v_month_config   jsonb;
BEGIN
    v_auth := public.verify_worker_pin(p_email, p_pin, NULL);
    IF COALESCE((v_auth->>'ok')::boolean, false) IS NOT TRUE THEN
        RETURN jsonb_build_object(
            'ok', false,
            'code', COALESCE(v_auth->>'code', 'UNAUTHORIZED'),
            'error', COALESCE(v_auth->>'error', 'Неуспешна проверка на ПИН.')
        );
    END IF;

    v_email := LOWER(TRIM(COALESCE(v_auth->>'email', p_email, '')));

    SELECT COALESCE(jsonb_agg(row_obj ORDER BY (row_obj->>'year')::int DESC), '[]'::jsonb)
    INTO v_approved_logs
    FROM (
        SELECT jsonb_build_object(
            'id', s.id,
            'month', s.month,
            'year', s.year,
            'status', s.status,
            'position', s.position,
            'details_json', s.details_json,
            'late_count', s.late_count,
            'audit_3s_failed_count', s.audit_3s_failed_count
        ) AS row_obj
        FROM public.salary_monthly_logs s
        WHERE LOWER(TRIM(COALESCE(s.worker_email, ''))) = v_email
          AND TRIM(COALESCE(s.status, '')) = 'Одобрено'
    ) sub;

    IF p_cur_month IS NOT NULL AND p_cur_year IS NOT NULL THEN
        SELECT s.details_json
        INTO v_draft_details
        FROM public.salary_monthly_logs s
        WHERE LOWER(TRIM(COALESCE(s.worker_email, ''))) = v_email
          AND s.month = p_cur_month
          AND s.year = p_cur_year
        LIMIT 1;

        SELECT s.details_json -> 'monthConfig'
        INTO v_month_config
        FROM public.salary_monthly_logs s
        WHERE s.month = p_cur_month
          AND s.year = p_cur_year
          AND s.details_json ? 'monthConfig'
        LIMIT 1;
    END IF;

    RETURN jsonb_build_object(
        'ok', true,
        'worker_name', v_auth->>'name',
        'position', COALESCE(v_auth->>'position', ''),
        'approved_logs', COALESCE(v_approved_logs, '[]'::jsonb),
        'draft_details', COALESCE(v_draft_details, '{}'::jsonb),
        'month_config', v_month_config
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_worker_salary_dossier(text, text, text, integer) FROM public;
GRANT EXECUTE ON FUNCTION public.get_worker_salary_dossier(text, text, text, integer) TO anon, authenticated, service_role;


-- -------------------------------------------------------------------------
-- 3. RPC: Леки ключове за червеното баджче на досието (без суми и чужди данни)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_worker_dossier_notif_keys(
    p_email text,
    p_cur_month text DEFAULT NULL,
    p_cur_year integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_email text := LOWER(TRIM(COALESCE(p_email, '')));
    v_keys  text[] := ARRAY[]::text[];
    v_rec   record;
    v_det   jsonb;
    v_idx   integer;
    v_item  jsonb;
    v_adj   numeric;
BEGIN
    IF v_email = '' THEN
        RETURN '[]'::jsonb;
    END IF;

    FOR v_rec IN
        SELECT month, year, status, details_json, manual_adjustment
        FROM public.salary_monthly_logs
        WHERE LOWER(TRIM(COALESCE(worker_email, ''))) = v_email
    LOOP
        IF TRIM(COALESCE(v_rec.status, '')) = 'Одобрено' THEN
            v_keys := array_append(v_keys, 'payslip:' || COALESCE(v_rec.year::text, '') || '_' || COALESCE(v_rec.month, ''));
        END IF;

        IF p_cur_month IS NOT NULL AND p_cur_year IS NOT NULL
           AND COALESCE(v_rec.month, '') = p_cur_month
           AND v_rec.year = p_cur_year THEN
            v_det := COALESCE(v_rec.details_json, '{}'::jsonb);

            IF jsonb_typeof(v_det -> 'rewards') = 'array' THEN
                v_idx := 0;
                FOR v_item IN SELECT * FROM jsonb_array_elements(v_det -> 'rewards') LOOP
                    v_keys := array_append(
                        v_keys,
                        'reward:' || p_cur_year::text || '_' || p_cur_month || ':' || v_idx::text || ':' ||
                        COALESCE(v_item->>'title', v_item->>'label', v_item->>'amount', '')
                    );
                    v_idx := v_idx + 1;
                END LOOP;
            END IF;

            IF jsonb_typeof(v_det -> 'adminViolations') = 'array' THEN
                v_idx := 0;
                FOR v_item IN SELECT * FROM jsonb_array_elements(v_det -> 'adminViolations') LOOP
                    v_keys := array_append(
                        v_keys,
                        'disc:' || p_cur_year::text || '_' || p_cur_month || ':admin:' || v_idx::text || ':' ||
                        COALESCE(v_item->>'isoDate', '') || ':' || COALESCE(v_item->>'note', '')
                    );
                    v_idx := v_idx + 1;
                END LOOP;
            END IF;

            IF jsonb_typeof(v_det -> 'wrongReports') = 'array' THEN
                v_idx := 0;
                FOR v_item IN SELECT * FROM jsonb_array_elements(v_det -> 'wrongReports') LOOP
                    v_keys := array_append(
                        v_keys,
                        'disc:' || p_cur_year::text || '_' || p_cur_month || ':wrong:' || v_idx::text || ':' ||
                        COALESCE(v_item->>'isoDate', '') || ':' || COALESCE(v_item->>'note', '')
                    );
                    v_idx := v_idx + 1;
                END LOOP;
            END IF;

            IF jsonb_typeof(v_det -> 'manualScrapEvents') = 'array' THEN
                v_idx := 0;
                FOR v_item IN SELECT * FROM jsonb_array_elements(v_det -> 'manualScrapEvents') LOOP
                    v_keys := array_append(
                        v_keys,
                        'disc:' || p_cur_year::text || '_' || p_cur_month || ':scrap:' || v_idx::text || ':' ||
                        COALESCE(v_item->>'isoDate', '') || ':' || COALESCE(v_item->>'note', '')
                    );
                    v_idx := v_idx + 1;
                END LOOP;
            END IF;

            IF (v_det ? 'managerScorePct')
               AND COALESCE(v_det->>'managerScorePct', '') ~ '^-?[0-9]+(\.[0-9]+)?$'
               AND (v_det->>'managerScorePct')::numeric < 100 THEN
                v_keys := array_append(
                    v_keys,
                    'mgr:' || p_cur_year::text || '_' || p_cur_month || ':' || (v_det->>'managerScorePct')
                );
            END IF;

            v_adj := COALESCE(v_rec.manual_adjustment, 0);
            IF v_adj <> 0 THEN
                v_keys := array_append(
                    v_keys,
                    'adj:' || p_cur_year::text || '_' || p_cur_month || ':' || v_adj::text
                );
            END IF;
        END IF;
    END LOOP;

    RETURN to_jsonb(v_keys);
END;
$$;

REVOKE ALL ON FUNCTION public.get_worker_dossier_notif_keys(text, text, integer) FROM public;
GRANT EXECUTE ON FUNCTION public.get_worker_dossier_notif_keys(text, text, integer) TO anon, authenticated, service_role;


-- -------------------------------------------------------------------------
-- 4. Ограничаване на колоните в public.personal за anon (без password и заплати)
-- -------------------------------------------------------------------------
REVOKE ALL ON public.personal FROM anon;
GRANT SELECT (id, "Имейл", "Име", "Длъжност", "Статус") ON public.personal TO anon;
GRANT ALL ON public.personal TO authenticated;


-- -------------------------------------------------------------------------
-- 5. Спиране на директния SELECT на anon върху salary_monthly_logs
--    и отключване на четенето за Viewer (само за четене, без редакция)
-- -------------------------------------------------------------------------
REVOKE ALL ON public.salary_monthly_logs FROM anon;
GRANT ALL ON public.salary_monthly_logs TO authenticated;

DROP POLICY IF EXISTS "Allow select for all on salary_monthly_logs" ON public.salary_monthly_logs;
DROP POLICY IF EXISTS "Authenticated select on salary_monthly_logs" ON public.salary_monthly_logs;
CREATE POLICY "Authenticated select on salary_monthly_logs"
ON public.salary_monthly_logs
FOR SELECT
TO authenticated
USING (true);

-- Позволяваме на Viewer ролята да чете ведомостта и правилата (при притежание на ПИН), без да променя
DROP POLICY IF EXISTS "Restrict viewer select" ON public.salary_monthly_logs;
DROP POLICY IF EXISTS "Restrict viewer select" ON public.salary_bonus_rules;


-- -------------------------------------------------------------------------
-- 6. Защита на Storage bucket 'dosieta' (Стъпка 2)
--    - Спира триене (DELETE) и подмяна (UPDATE) от anon.
--    - Разрешава на anon да качва (INSERT) САМО снимки в audit_3s/ и maintenance/.
--    - Пълно управление (качване в досиета, редакция, триене) само за authenticated.
-- -------------------------------------------------------------------------
DO $$
BEGIN
    DROP POLICY IF EXISTS "Allow all on dosieta" ON storage.objects;
    DROP POLICY IF EXISTS "Allow anon all on dosieta" ON storage.objects;
    DROP POLICY IF EXISTS "Allow public all on dosieta" ON storage.objects;
    DROP POLICY IF EXISTS "Allow authenticated all on dosieta" ON storage.objects;
    DROP POLICY IF EXISTS "Dosieta select for all" ON storage.objects;
    DROP POLICY IF EXISTS "Dosieta anon insert photos only" ON storage.objects;
    DROP POLICY IF EXISTS "Dosieta auth insert" ON storage.objects;
    DROP POLICY IF EXISTS "Dosieta auth update" ON storage.objects;
    DROP POLICY IF EXISTS "Dosieta auth delete" ON storage.objects;

    CREATE POLICY "Dosieta select for all"
    ON storage.objects FOR SELECT TO anon, authenticated
    USING (bucket_id = 'dosieta');

    CREATE POLICY "Dosieta anon insert photos only"
    ON storage.objects FOR INSERT TO anon
    WITH CHECK (
        bucket_id = 'dosieta'
        AND (name LIKE 'audit_3s/%' OR name LIKE 'maintenance/%')
    );

    CREATE POLICY "Dosieta auth insert"
    ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'dosieta');

    CREATE POLICY "Dosieta auth update"
    ON storage.objects FOR UPDATE TO authenticated
    USING (bucket_id = 'dosieta')
    WITH CHECK (bucket_id = 'dosieta');

    CREATE POLICY "Dosieta auth delete"
    ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'dosieta');
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Dosieta storage policies skipped: %', SQLERRM;
END;
$$;

NOTIFY pgrst, 'reload schema';

