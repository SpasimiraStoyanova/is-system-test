-- =========================================================================
-- 🛡️ НАДГРАЖДАНЕ НА СИГУРНОСТТА И ДОСИЕТАТА (v3)
-- =========================================================================
-- Изпълнете този скрипт в Supabase Dashboard -> SQL Editor -> Run
-- СЛЕД setup_security_hardening_v2.sql (безопасен е за многократно пускане).
--
-- Какво прави:
--  1. Позволява на роля Viewer да отключва финансовите данни САМО за четене
--     чрез вярна финансова парола (verify_finance_pin). Смяната на паролата
--     (change_finance_pin) и всички редакции остават ЗАБРАНЕНИ за Viewer.
--  2. Вдига силата на bcrypt хеширането на cost 10 (gen_salt('bf', 10)) —
--     това НЕ променя изискваната дължина на паролата, а прави хеша 16x по-силен.
--  3. Запазва заключването на работнически ПИН след 3 грешни опита до ръчно
--     отключване от Админ панела (според изискването), но проверява lockout преди
--     NO_PIN статуса.
--  4. Добавя сървърна RPC функция get_worker_live_card(...) — при отваряне на
--     дигиталната карта в досието браузърът получава САМО данните на конкретния
--     работник след ПИН проверка (без да сваля чекиранията, GPS координатите,
--     отчетите и 3S одитите на колегите му!).
-- =========================================================================

-- -------------------------------------------------------------------------
-- 1. verify_finance_pin: позволява на Viewer да въведе паролата за преглед
-- -------------------------------------------------------------------------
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
        INSERT INTO public.finance_pin_attempts (user_key, failed_count, locked_until, updated_at)
        VALUES (v_user_email, v_failed, now() + make_interval(mins => v_lock_minutes), now())
        ON CONFLICT (user_key) DO UPDATE
        SET failed_count = EXCLUDED.failed_count,
            locked_until = EXCLUDED.locked_until,
            updated_at = now();
        RAISE EXCEPTION 'Твърде много грешни опити за финансова парола. Достъпът е временно заключен за % мин.', v_lock_minutes;
    ELSE
        INSERT INTO public.finance_pin_attempts (user_key, failed_count, locked_until, updated_at)
        VALUES (v_user_email, v_failed, NULL, now())
        ON CONFLICT (user_key) DO UPDATE
        SET failed_count = EXCLUDED.failed_count,
            locked_until = NULL,
            updated_at = now();
    END IF;

    RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_finance_pin(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.verify_finance_pin(text) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 2. change_finance_pin: bcrypt cost 10 (НЕ променя дължината на паролата)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.change_finance_pin(p_old_pin text, p_new_pin text)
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

-- Прехеширане на евентуални plaintext пароли с cost 10
UPDATE public.personal
SET password = crypt(TRIM(password), gen_salt('bf', 10))
WHERE password IS NOT NULL
  AND TRIM(password) <> ''
  AND TRIM(password) !~ '^\$2[aby]\$[0-9]{2}\$.{53}$';

-- -------------------------------------------------------------------------
-- 3. get_worker_live_card: връща САМО данните на конкретния работник
--    (без чужди чекирания, GPS координати, отчети и 3S одити)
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

    -- Агрегирани колективни почивни дни (САМО списък с дати, без чужди лични данни)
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
            FROM generate_series(
                make_date(v_target_year, v_target_month, 1),
                (make_date(v_target_year, v_target_month, 1) + interval '1 month - 1 day')::date,
                interval '1 day'
            ) AS d
        )
        SELECT COALESCE(jsonb_agg(to_char(md.dt, 'YYYY-MM-DD') ORDER BY md.dt), '[]'::jsonb)
        INTO v_auto_off_dates
        FROM month_days md
        LEFT JOIN daily_counts dc ON dc.iso_date = to_char(md.dt, 'YYYY-MM-DD')
        WHERE EXTRACT(ISODOW FROM md.dt) NOT IN (6, 7)
          AND to_char(md.dt, 'YYYY-MM-DD') < v_today_iso
          AND COALESCE(dc.worker_cnt, 0) < v_plant_thresh;
    END IF;

    -- Лични чекирания (САМО на този работник)
    SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c."Време" ASC), '[]'::jsonb)
    INTO v_my_checks
    FROM public.chekiraniya c
    WHERE LOWER(TRIM(COALESCE(c."Имейл", ''))) = v_email
      AND c."Време" >= p_month_start
      AND c."Време" <= p_month_end;

    -- Лични отчети (САМО на този работник)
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

    -- Лични звена в 3S
    SELECT COALESCE(jsonb_agg(to_jsonb(w)), '[]'::jsonb)
    INTO v_worker_3s
    FROM public.audit_3s_workers w
    WHERE COALESCE(w.is_active, true) = true
      AND (
          LOWER(TRIM(COALESCE(w.worker_name, ''))) = v_email
          OR (v_name_norm <> '' AND LOWER(TRIM(COALESCE(w.worker_name, ''))) = v_name_norm)
      );

    -- Лични 3S одити
    SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.created_at DESC), '[]'::jsonb)
    INTO v_my_ind_audits
    FROM public.audit_3s_logs a
    WHERE a.created_at >= p_month_start
      AND a.created_at <= p_month_end
      AND COALESCE(a.target_type, '') <> 'area'
      AND (
          LOWER(TRIM(COALESCE(a.target_name, ''))) = v_email
          OR (v_name_norm <> '' AND LOWER(TRIM(COALESCE(a.target_name, ''))) = v_name_norm)
      );

    -- Събираме звената само на този работник за общите зонови 3S одити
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
        WHERE a.created_at >= p_month_start
          AND a.created_at <= p_month_end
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
        WHERE a.created_at >= p_month_start
          AND a.created_at <= p_month_end
          AND a.target_type = 'area'
          AND LOWER(TRIM(COALESCE(a.sector, ''))) = ANY(v_sectors);
    END IF;

    -- Правила за бонуси (публични прагове, без лични заплати)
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

NOTIFY pgrst, 'reload schema';
