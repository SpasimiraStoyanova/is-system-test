-- =========================================================================
-- 🛠️ ПОПРАВКИ НА ГРЕШКИ И АТОМАРНОСТ (v6)
-- =========================================================================
-- Изпълнете този скрипт в Supabase Dashboard -> SQL Editor -> Run
-- СЛЕД v2, v3, v4 и v5 (напълно безопасен за многократно пускане).
--
-- Какво поправя:
--  1. finance_pin_attempts: добавя липсващата колона updated_at (и синхронизира
--     last_attempt_at + updated_at в verify_finance_pin), за да не хвърля 42703
--     при грешен финансов ПИН и да работи brute-force заключването.
--  2. verify_worker_pin: проверява lockout (worker_pin_attempts) ПРЕДИ NO_PIN.
--  3. get_worker_live_card: филтрира audit_3s_logs по COALESCE(audit_date,
--     датата от created_at в Europe/Sofia), съвпадайки с терминала.
--  4. auto_complete_finished_plans: премахва поднизовото LIKE съвпадение за
--     операции ('Оп 1' вече не съвпада с 'Оп 10') и поддържа комбинирани ID План.
--  5. ship_plans_atomic: маркира като 'Изпратено' и комбинирани кашони с
--     разделени със запетая ID План (съвпада с mark_plan_packed).
--  6. accept_material_order_atomic: добавя незадължителен p_qty (за потвърдено
--     получено количество от екрана „Поръчки материали“ и saveForm) + audit_logs.
--  7. add_inventory_atomic: нов атомарен RPC за добавяне в Склад Детайли (плюс
--     евентуален брак) + otcheti + audit_logs в 1 транзакция.
--  8. Fail-closed RLS за *_admin_write политиките от v2: изисква изрично
--     public.is_admin() AND NOT public.is_admin_viewer().
-- =========================================================================

-- -------------------------------------------------------------------------
-- 1. finance_pin_attempts + verify_finance_pin (поправка за updated_at / last_attempt_at)
-- -------------------------------------------------------------------------
DO $$
BEGIN
    IF to_regclass('public.finance_pin_attempts') IS NOT NULL THEN
        ALTER TABLE public.finance_pin_attempts
            ADD COLUMN IF NOT EXISTS last_attempt_at timestamp with time zone NOT NULL DEFAULT now();
        ALTER TABLE public.finance_pin_attempts
            ADD COLUMN IF NOT EXISTS updated_at timestamp with time zone NOT NULL DEFAULT now();
    END IF;
END $$;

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
        INSERT INTO public.finance_pin_attempts (user_key, failed_count, locked_until, last_attempt_at, updated_at)
        VALUES (v_user_email, v_failed, now() + make_interval(mins => v_lock_minutes), now(), now())
        ON CONFLICT (user_key) DO UPDATE
        SET failed_count = EXCLUDED.failed_count,
            locked_until = EXCLUDED.locked_until,
            last_attempt_at = now(),
            updated_at = now();
        RAISE EXCEPTION 'Твърде много грешни опити за финансова парола. Достъпът е временно заключен за % мин.', v_lock_minutes;
    ELSE
        INSERT INTO public.finance_pin_attempts (user_key, failed_count, locked_until, last_attempt_at, updated_at)
        VALUES (v_user_email, v_failed, NULL, now(), now())
        ON CONFLICT (user_key) DO UPDATE
        SET failed_count = EXCLUDED.failed_count,
            locked_until = NULL,
            last_attempt_at = now(),
            updated_at = now();
    END IF;

    RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_finance_pin(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.verify_finance_pin(text) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 2. verify_worker_pin: проверка на lockout ПРЕДИ NO_PIN статуса
-- -------------------------------------------------------------------------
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

    -- Първо проверяваме заключване (lockout), преди NO_PIN статуса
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

    v_stored_pwd := TRIM(COALESCE(v_row.password, ''));
    IF v_stored_pwd = '' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NO_PIN', 'error', 'За вашия профил все още не е зададен ПИН / парола. Моля, обърнете се към администратор.');
    END IF;

    -- Приемаме САМО валиден bcrypt хеш (без plaintext fallback)
    IF v_stored_pwd !~ '^\$2[aby]\$[0-9]{2}\$.{53}$' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NO_PIN', 'error', 'ПИН кодът трябва да бъде зададен наново от администратор.');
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
-- 3. get_worker_live_card: филтриране на audit_3s_logs по audit_date (или created_at)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_worker_live_card(
    p_email text,
    p_pin text,
    p_month_start timestamptz,
    p_month_end timestamptz,
    p_year integer DEFAULT NULL,
    p_month_num integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_auth jsonb;
    v_email text;
    v_name text;
    v_name_norm text;
    v_position text;
    v_target_year integer;
    v_target_month integer;
    v_today_iso text;
    v_month_start_date date;
    v_month_end_date date;
    v_peak_count integer := 0;
    v_plant_thresh integer := 1;
    v_active_days integer := 0;
    v_auto_off_dates jsonb := '[]'::jsonb;
    v_my_checks jsonb := '[]'::jsonb;
    v_my_otcheti jsonb := '[]'::jsonb;
    v_worker_3s jsonb := '[]'::jsonb;
    v_my_ind_audits jsonb := '[]'::jsonb;
    v_my_area_audits jsonb := '[]'::jsonb;
    v_sectors text[] := ARRAY[]::text[];
    v_bonus_rules jsonb := '[]'::jsonb;
BEGIN
    v_auth := public.verify_worker_pin(p_email, p_pin, NULL);
    IF NOT COALESCE((v_auth ->> 'ok')::boolean, false) THEN
        RETURN v_auth;
    END IF;

    v_email := LOWER(TRIM(COALESCE(v_auth ->> 'email', p_email, '')));

    SELECT
        TRIM(COALESCE(p."Име", v_email)),
        LOWER(TRIM(COALESCE(p."Име", v_email))),
        TRIM(COALESCE(p."Длъжност", ''))
    INTO v_name, v_name_norm, v_position
    FROM public.personal p
    WHERE LOWER(TRIM(COALESCE(p."Имейл", ''))) = v_email
    LIMIT 1;

    v_target_year := COALESCE(p_year, EXTRACT(YEAR FROM (p_month_start + interval '2 days') AT TIME ZONE 'Europe/Sofia')::integer);
    v_target_month := COALESCE(p_month_num, EXTRACT(MONTH FROM (p_month_start + interval '2 days') AT TIME ZONE 'Europe/Sofia')::integer);
    v_today_iso := to_char(now() AT TIME ZONE 'Europe/Sofia', 'YYYY-MM-DD');
    v_month_start_date := make_date(v_target_year, v_target_month, 1);
    v_month_end_date := (v_month_start_date + interval '1 month - 1 day')::date;

    WITH daily_counts AS (
        SELECT
            to_char(c."Време" AT TIME ZONE 'Europe/Sofia', 'YYYY-MM-DD') AS iso_date,
            COUNT(DISTINCT LOWER(TRIM(COALESCE(c."Имейл", '')))) AS worker_cnt
        FROM public.chekiraniya c
        WHERE c."Действие" = 'Влизане'
          AND c."Време" >= p_month_start
          AND c."Време" <= p_month_end
          AND EXTRACT(YEAR FROM c."Време" AT TIME ZONE 'Europe/Sofia')::integer = v_target_year
          AND EXTRACT(MONTH FROM c."Време" AT TIME ZONE 'Europe/Sofia')::integer = v_target_month
        GROUP BY 1
    )
    SELECT COUNT(*)::integer, COALESCE(MAX(worker_cnt), 0)::integer
    INTO v_active_days, v_peak_count
    FROM daily_counts;

    v_plant_thresh := CASE WHEN v_peak_count >= 3 THEN GREATEST(2, FLOOR(v_peak_count * 0.2)::integer) ELSE 1 END;

    IF v_active_days >= 2 THEN
        WITH daily_counts AS (
            SELECT
                to_char(c."Време" AT TIME ZONE 'Europe/Sofia', 'YYYY-MM-DD') AS iso_date,
                COUNT(DISTINCT LOWER(TRIM(COALESCE(c."Имейл", '')))) AS worker_cnt
            FROM public.chekiraniya c
            WHERE c."Действие" = 'Влизане'
              AND c."Време" >= p_month_start
              AND c."Време" <= p_month_end
              AND EXTRACT(YEAR FROM c."Време" AT TIME ZONE 'Europe/Sofia')::integer = v_target_year
              AND EXTRACT(MONTH FROM c."Време" AT TIME ZONE 'Europe/Sofia')::integer = v_target_month
            GROUP BY 1
        ),
        month_days AS (
            SELECT d::date AS dt
            FROM generate_series(v_month_start_date, v_month_end_date, interval '1 day') AS d
        )
        SELECT COALESCE(jsonb_agg(to_char(md.dt, 'YYYY-MM-DD') ORDER BY md.dt), '[]'::jsonb)
        INTO v_auto_off_dates
        FROM month_days md
        LEFT JOIN daily_counts dc ON dc.iso_date = to_char(md.dt, 'YYYY-MM-DD')
        WHERE EXTRACT(ISODOW FROM md.dt) NOT IN (6, 7)
          AND to_char(md.dt, 'YYYY-MM-DD') < v_today_iso
          AND COALESCE(dc.worker_cnt, 0) < v_plant_thresh;
    END IF;

    SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c."Време" ASC), '[]'::jsonb)
    INTO v_my_checks
    FROM public.chekiraniya c
    WHERE LOWER(TRIM(COALESCE(c."Имейл", ''))) = v_email
      AND c."Време" >= p_month_start
      AND c."Време" <= p_month_end;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', o.id,
        'ID Детайл', o."ID Детайл",
        'Операция', o."Операция",
        'Количество', o."Количество",
        'Оператор', o."Оператор",
        'Статус', o."Статус",
        'Дата', o."Дата"
    ) ORDER BY o."Дата" ASC), '[]'::jsonb)
    INTO v_my_otcheti
    FROM public.otcheti o
    WHERE o."Дата" >= p_month_start
      AND o."Дата" <= p_month_end
      AND (
          LOWER(TRIM(COALESCE(o."Оператор", ''))) = v_email
          OR (v_name_norm <> '' AND LOWER(TRIM(COALESCE(o."Оператор", ''))) = v_name_norm)
      );

    SELECT COALESCE(jsonb_agg(to_jsonb(w)), '[]'::jsonb)
    INTO v_worker_3s
    FROM public.audit_3s_workers w
    WHERE COALESCE(w.is_active, true) = true
      AND (
          LOWER(TRIM(COALESCE(w.worker_name, ''))) = v_email
          OR (v_name_norm <> '' AND LOWER(TRIM(COALESCE(w.worker_name, ''))) = v_name_norm)
      );

    -- Филтрираме 3S одитите по audit_date (или created_at в Europe/Sofia) за пълно съответствие с клиента
    SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.created_at DESC), '[]'::jsonb)
    INTO v_my_ind_audits
    FROM public.audit_3s_logs a
    WHERE COALESCE(a.audit_date, (a.created_at AT TIME ZONE 'Europe/Sofia')::date) BETWEEN v_month_start_date AND v_month_end_date
      AND COALESCE(a.target_type, '') <> 'area'
      AND (
          LOWER(TRIM(COALESCE(a.target_name, ''))) = v_email
          OR (v_name_norm <> '' AND LOWER(TRIM(COALESCE(a.target_name, ''))) = v_name_norm)
      );

    SELECT COALESCE(ARRAY_AGG(DISTINCT s), ARRAY[]::text[])
    INTO v_sectors
    FROM (
        SELECT LOWER(TRIM(COALESCE(w.sector, ''))) AS s
        FROM public.audit_3s_workers w
        WHERE COALESCE(w.is_active, true) = true
          AND (
              LOWER(TRIM(COALESCE(w.worker_name, ''))) = v_email
              OR (v_name_norm <> '' AND LOWER(TRIM(COALESCE(w.worker_name, ''))) = v_name_norm)
          )
        UNION
        SELECT LOWER(TRIM(COALESCE(a.sector, ''))) AS s
        FROM public.audit_3s_logs a
        WHERE COALESCE(a.audit_date, (a.created_at AT TIME ZONE 'Europe/Sofia')::date) BETWEEN v_month_start_date AND v_month_end_date
          AND COALESCE(a.target_type, '') <> 'area'
          AND (
              LOWER(TRIM(COALESCE(a.target_name, ''))) = v_email
              OR (v_name_norm <> '' AND LOWER(TRIM(COALESCE(a.target_name, ''))) = v_name_norm)
          )
    ) sub
    WHERE s <> '';

    IF array_length(v_sectors, 1) IS NOT NULL THEN
        SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.created_at DESC), '[]'::jsonb)
        INTO v_my_area_audits
        FROM public.audit_3s_logs a
        WHERE COALESCE(a.audit_date, (a.created_at AT TIME ZONE 'Europe/Sofia')::date) BETWEEN v_month_start_date AND v_month_end_date
          AND a.target_type = 'area'
          AND LOWER(TRIM(COALESCE(a.sector, ''))) = ANY(v_sectors);
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'rule_code', r.rule_code,
        'threshold', r.threshold,
        'penalty_amount', r.penalty_amount,
        'is_active', r.is_active
    )), '[]'::jsonb)
    INTO v_bonus_rules
    FROM public.salary_bonus_rules r;

    RETURN jsonb_build_object(
        'ok', true,
        'worker', jsonb_build_object('Име', v_name, 'Длъжност', v_position),
        'auto_off_dates', v_auto_off_dates,
        'my_checks', v_my_checks,
        'my_otcheti', v_my_otcheti,
        'worker_3s_rows', v_worker_3s,
        'my_ind_audits', v_my_ind_audits,
        'my_area_audits', v_my_area_audits,
        'bonus_rules', v_bonus_rules
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_worker_live_card(text, text, timestamptz, timestamptz, integer, integer) FROM public;
GRANT EXECUTE ON FUNCTION public.get_worker_live_card(text, text, timestamptz, timestamptz, integer, integer) TO anon, authenticated, service_role;

-- -------------------------------------------------------------------------
-- 4. auto_complete_finished_plans: точно съвпадение на операции и комбиниран ID План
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
                v_plan.id::text = ANY(regexp_split_to_array(COALESCE(o."ID План", ''), '\s*,\s*'))
                OR (o."ID План" IS NULL AND LOWER(TRIM(COALESCE(o."ID Детайл", ''))) = LOWER(TRIM(COALESCE(v_plan."ID Детайл", ''))))
            )
              AND LOWER(TRIM(COALESCE(o."Статус", ''))) IN ('отчетено', 'изпратено')
            GROUP BY LOWER(TRIM(o."Операция"))
        ) done
          ON done.op_name = req.op_name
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
-- 5. ship_plans_atomic: поддържа комбинирани кашони (ID План разделени със запетая)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ship_plans_atomic(
    p_month text,
    p_year integer,
    p_admin_name text DEFAULT 'Администратор'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_actor text := COALESCE(NULLIF(TRIM(COALESCE(p_admin_name, '')), ''), 'Администратор');
    v_plan_ids text[] := ARRAY[]::text[];
    v_shipped_count integer := 0;
    v_rec record;
    v_det_id text;
BEGIN
    IF auth.uid() IS NULL OR public.is_admin_viewer() OR NOT public.is_admin() THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Нямате права за експедиция на планове.');
    END IF;

    FOR v_rec IN
        SELECT p.id, p."Вътрешно име", COALESCE(p."Целево количество", 0) AS qty
        FROM public.plan p
        WHERE p."Месец" = p_month
          AND p."Година" = p_year
          AND p."Статус" IN ('Завършен', '📦 Опакован')
        FOR UPDATE
    LOOP
        UPDATE public.plan SET "Статус" = '🚚 Изпратен' WHERE id = v_rec.id;

        SELECT COALESCE(n."ID Детайл", v_rec."Вътрешно име")
        INTO v_det_id
        FROM public."Номенклатура" n
        WHERE n."Вътрешно име" = v_rec."Вътрешно име"
           OR n."ID Детайл" = v_rec."Вътрешно име"
        LIMIT 1;

        IF v_det_id IS NULL OR TRIM(v_det_id) = '' THEN
            v_det_id := v_rec."Вътрешно име";
        END IF;

        INSERT INTO public.otcheti ("ID План", "ID Детайл", "Операция", "Количество", "Статус", "Оператор", "Дата")
        VALUES (v_rec.id::text, TRIM(v_det_id), 'Експедиция', v_rec.qty, 'Изпратено', 'Система (Логистика) — ' || v_actor, now());

        v_plan_ids := array_append(v_plan_ids, v_rec.id::text);
        v_shipped_count := v_shipped_count + 1;
    END LOOP;

    IF v_shipped_count = 0 THEN
        RETURN jsonb_build_object('ok', true, 'shipped_count', 0);
    END IF;

    -- Маркираме както самостоятелни, така и комбинирани кашони (напр. '123, 456') като 'Изпратено'
    UPDATE public.otcheti
    SET "Статус" = 'Изпратено'
    WHERE "Операция" ILIKE '%Опаковане%'
      AND "Статус" = 'Отчетено'
      AND regexp_split_to_array(COALESCE("ID План", ''), '\s*,\s*') && v_plan_ids;

    RETURN jsonb_build_object('ok', true, 'shipped_count', v_shipped_count);
END;
$$;

REVOKE ALL ON FUNCTION public.ship_plans_atomic(text, integer, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.ship_plans_atomic(text, integer, text) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 6. accept_material_order_atomic: добавя опционален p_qty + audit_logs
-- -------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.accept_material_order_atomic(bigint, date);

CREATE OR REPLACE FUNCTION public.accept_material_order_atomic(
    p_order_id bigint,
    p_accept_date date DEFAULT CURRENT_DATE,
    p_qty numeric DEFAULT NULL,
    p_admin_name text DEFAULT 'Администратор'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order record;
    v_sk record;
    v_item text;
    v_qty numeric := 0;
    v_curr_dost numeric := 0;
    v_curr_ost numeric := 0;
    v_sk_found boolean := false;
    v_actor text := COALESCE(NULLIF(TRIM(COALESCE(p_admin_name, '')), ''), 'Администратор');
    v_email text := LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')));
BEGIN
    IF auth.uid() IS NULL OR public.is_admin_viewer() OR NOT public.is_admin() THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Нямате права за приемане на поръчки.');
    END IF;

    SELECT id, "Материал", "Количество", "Статус"
    INTO v_order
    FROM public.porachki_materiali
    WHERE id = p_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Поръчката не е намерена.');
    END IF;

    IF COALESCE(v_order."Статус", '') = 'Прието' THEN
        RETURN jsonb_build_object('ok', true, 'skipped', true);
    END IF;

    v_item := TRIM(COALESCE(v_order."Материал", ''));
    v_qty := COALESCE(p_qty, v_order."Количество", 0);

    IF v_qty < 0 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Количеството за приемане не може да бъде отрицателно.');
    END IF;

    IF v_item <> '' AND v_qty > 0 THEN
        SELECT "ID Детайл", "Доставено", "Остатък"
        INTO v_sk
        FROM public.sklad
        WHERE TRIM(COALESCE("ID Детайл", '')) = v_item
        LIMIT 1
        FOR UPDATE;
        v_sk_found := FOUND;

        IF NOT v_sk_found THEN
            SELECT "ID Детайл", "Доставено", "Остатък"
            INTO v_sk
            FROM public.sklad
            WHERE LOWER(TRIM(COALESCE("ID Детайл", ''))) = LOWER(v_item)
            LIMIT 1
            FOR UPDATE;
            v_sk_found := FOUND;
        END IF;

        IF NOT v_sk_found THEN
            RETURN jsonb_build_object('ok', false, 'error', 'Материалът "' || v_item || '" не е намерен в Склад Материали (sklad).');
        END IF;

        BEGIN
            v_curr_dost := COALESCE(NULLIF(TRIM(REPLACE(COALESCE(v_sk."Доставено", '0'), ',', '.')), ''), '0')::numeric;
        EXCEPTION WHEN OTHERS THEN
            v_curr_dost := 0;
        END;
        v_curr_ost := COALESCE(v_sk."Остатък", 0)::numeric;

        UPDATE public.sklad
        SET "Доставено" = (v_curr_dost + v_qty)::text,
            "Остатък" = (v_curr_ost + v_qty)::double precision
        WHERE "ID Детайл" = v_sk."ID Детайл";

        INSERT INTO public.audit_logs (table_name, action_type, old_data, new_data, changed_by, changed_by_email, changed_at)
        VALUES (
            'sklad', 'DELIVERY_RECEIVE',
            jsonb_build_object('ID Детайл', v_sk."ID Детайл", 'Доставено', v_curr_dost, 'Остатък', v_curr_ost),
            jsonb_build_object('ID Детайл', v_sk."ID Детайл", 'Заприходено', v_qty, 'Поръчка_ID', p_order_id, 'Приел', v_actor),
            v_actor, v_email, now()
        );
    END IF;

    UPDATE public.porachki_materiali
    SET "Статус" = 'Прието',
        "Дата на приемане" = COALESCE(p_accept_date, CURRENT_DATE)
    WHERE id = p_order_id;

    RETURN jsonb_build_object('ok', true, 'skipped', false, 'material', v_item, 'qty', v_qty);
END;
$$;

REVOKE ALL ON FUNCTION public.accept_material_order_atomic(bigint, date, numeric, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.accept_material_order_atomic(bigint, date, numeric, text) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 7. add_inventory_atomic: атомарно добавяне (и/или брак) в inventory
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.add_inventory_atomic(
    p_det text,
    p_op text,
    p_qty numeric DEFAULT 0,
    p_defects_qty numeric DEFAULT 0,
    p_admin_name text DEFAULT 'Администратор'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_det text := TRIM(COALESCE(p_det, ''));
    v_op text := TRIM(COALESCE(p_op, ''));
    v_qty numeric := COALESCE(p_qty, 0);
    v_defects numeric := GREATEST(0, COALESCE(p_defects_qty, 0));
    v_actor text := COALESCE(NULLIF(TRIM(COALESCE(p_admin_name, '')), ''), 'Администратор');
    v_email text := LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')));
    v_row record;
    v_found boolean := false;
    v_curr_qty numeric := 0;
    v_new_qty numeric := 0;
    v_exact_det text;
    v_exact_op text;
BEGIN
    IF auth.uid() IS NULL OR public.is_admin_viewer() OR NOT public.is_admin() THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Нямате права за промяна на складови наличности.');
    END IF;

    IF v_det = '' OR v_op = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Липсва детайл или операция.');
    END IF;

    IF LOWER(v_op) = 'готов детайл' THEN
        v_op := 'готов продукт';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('inv_adj|' || LOWER(v_det) || '|' || LOWER(v_op)));

    SELECT id, "ID Детайл", "Операция", COALESCE("Количество", 0) AS qty
    INTO v_row
    FROM public.inventory
    WHERE LOWER(TRIM(COALESCE("ID Детайл", ''))) = LOWER(v_det)
      AND LOWER(TRIM(COALESCE("Операция", ''))) = LOWER(v_op)
    LIMIT 1
    FOR UPDATE;

    v_found := FOUND;
    IF v_found THEN
        v_curr_qty := COALESCE(v_row.qty, 0);
        v_exact_det := v_row."ID Детайл";
        v_exact_op := v_row."Операция";
    ELSE
        v_curr_qty := 0;
        v_exact_det := v_det;
        v_exact_op := v_op;
    END IF;

    v_new_qty := v_curr_qty + v_qty - v_defects;
    IF v_new_qty < 0 THEN
        RETURN jsonb_build_object(
            'ok', false,
            'code', 'INSUFFICIENT_STOCK',
            'error', 'Недостатъчна наличност! Опитвате се да извадите повече бройки, отколкото има в склада (Налични: ' || v_curr_qty::text || ').'
        );
    END IF;

    IF v_found THEN
        UPDATE public.inventory SET "Количество" = v_new_qty WHERE id = v_row.id;
    ELSE
        INSERT INTO public.inventory ("ID Детайл", "Операция", "Количество")
        VALUES (v_exact_det, v_exact_op, v_new_qty);
    END IF;

    IF v_qty <> 0 THEN
        INSERT INTO public.otcheti ("ID План", "ID Детайл", "Операция", "Количество", "Статус", "Оператор", "Дата")
        VALUES (NULL, v_exact_det, v_exact_op, v_qty, 'Отчетено', 'СИСТЕМА (Корекция наличност) — ' || v_actor, now());
    END IF;

    IF v_defects > 0 THEN
        INSERT INTO public.otcheti ("ID План", "ID Детайл", "Операция", "Количество", "Статус", "Оператор", "Дата")
        VALUES (NULL, v_exact_det, v_exact_op, v_defects, 'Брак', 'СИСТЕМА (Корекция наличност - Брак) — ' || v_actor, now());
    END IF;

    INSERT INTO public.audit_logs (table_name, action_type, old_data, new_data, changed_by, changed_by_email, changed_at)
    VALUES (
        'inventory', 'MANUAL_ADJUSTMENT',
        jsonb_build_object('Количество', v_curr_qty),
        jsonb_build_object('ID Детайл', v_exact_det, 'Операция', v_exact_op, 'Разлика', (v_qty - v_defects), 'Брак', v_defects, 'Ново Количество', v_new_qty),
        v_actor, v_email, now()
    );

    RETURN jsonb_build_object('ok', true, 'old_qty', v_curr_qty, 'new_qty', v_new_qty);
END;
$$;

REVOKE ALL ON FUNCTION public.add_inventory_atomic(text, text, numeric, numeric, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.add_inventory_atomic(text, text, numeric, numeric, text) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 8. Fail-closed RLS за *_admin_write политиките (вместо само NOT is_admin_viewer())
-- -------------------------------------------------------------------------
DO $$
DECLARE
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
    IF to_regclass('public.chekiraniya') IS NOT NULL THEN
        DROP POLICY IF EXISTS "chekiraniya_admin_write" ON public.chekiraniya;
        CREATE POLICY "chekiraniya_admin_write" ON public.chekiraniya FOR ALL TO authenticated
            USING (public.is_admin() AND NOT public.is_admin_viewer())
            WITH CHECK (public.is_admin() AND NOT public.is_admin_viewer());
    END IF;

    FOREACH v_tbl IN ARRAY v_term_ro_tables
    LOOP
        IF to_regclass('public.' || quote_ident(v_tbl)) IS NOT NULL THEN
            EXECUTE format('DROP POLICY IF EXISTS "op_ro_admin_write" ON public.%I', v_tbl);
            EXECUTE format('CREATE POLICY "op_ro_admin_write" ON public.%I FOR ALL TO authenticated USING (public.is_admin() AND NOT public.is_admin_viewer()) WITH CHECK (public.is_admin() AND NOT public.is_admin_viewer())', v_tbl);
        END IF;
    END LOOP;

    FOREACH v_tbl IN ARRAY v_term_rw_tables
    LOOP
        IF to_regclass('public.' || quote_ident(v_tbl)) IS NOT NULL THEN
            EXECUTE format('DROP POLICY IF EXISTS "op_rw_admin_write" ON public.%I', v_tbl);
            EXECUTE format('CREATE POLICY "op_rw_admin_write" ON public.%I FOR ALL TO authenticated USING (public.is_admin() AND NOT public.is_admin_viewer()) WITH CHECK (public.is_admin() AND NOT public.is_admin_viewer())', v_tbl);
        END IF;
    END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
