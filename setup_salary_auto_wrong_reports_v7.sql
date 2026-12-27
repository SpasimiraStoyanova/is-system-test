-- =========================================================================
-- ⚖️ АВТОМАТИЧНИ ГРЕШНИ ОТЧЕТИ ОТ ДООТЧИТАНЕ_ДЕФИЦИТ В ДИГИТАЛНАТА КАРТА (v7)
-- =========================================================================
-- Изпълнете в Supabase Dashboard -> SQL Editor -> Run (след v6).
--
-- Какво прави:
--  Обновява public.get_worker_live_card(...), като добавя колоната "ID План"
--  към върнатия масив my_otcheti, за да може терминалната дигитална карта
--  автоматично да засича доотчитанията ("ID План" = 'ДООТЧИТАНЕ_ДЕФИЦИТ')
--  точно както модул „Заплати & Бонуси“ в Админ панела.
-- =========================================================================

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

    -- Добавено "ID План" за автоматично разпознаване на ДООТЧИТАНЕ_ДЕФИЦИТ
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', o.id,
        'ID План', o."ID План",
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

NOTIFY pgrst, 'reload schema';
