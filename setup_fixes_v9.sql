-- =========================================================================
-- 🛡️ КОМПЛЕКСНИ КОРЕКЦИИ (v9): ПОСТОЯННО ЗАКЛЮЧВАНЕ НА ФИНАНСОВ ПИН,
--    ЕДИННИ ADVISORY LOCKS (_norm_ws), СКЛАДОВИ RPC И ПЛАНОВИ ПРОВЕРКИ
-- =========================================================================
-- Изпълнете в Supabase Dashboard -> SQL Editor -> Run (след v2–v8).
-- Напълно безопасен за многократно изпълнение.
--
-- Какво оправя:
--  1. verify_finance_pin: премахва RAISE EXCEPTION (който връщаше назад
--     locked_until!), занулява failed_count при заключване и прави блокировката
--     ПОСТОЯННА (до изрично отключване от пълен администратор през Админ панела).
--  2. Добавя get_finance_pin_lock_statuses() и unlock_finance_pin(text) за
--     управление/отключване от пълни администратори.
--  3. Уеднаквява advisory lock ключовете ('inv|' / 'sklad|') и _norm_ws(...)
--     в _adjust_inventory_stock, adjust_inventory_atomic, add_inventory_atomic,
--     transform_inventory_atomic и accept_material_order_atomic (липсващи/различни
--     ключове при едновременна работа).
--  4. _adjust_inventory_stock: обновява 1 заключен ред по id (вместо всички
--     дублирани редове наведнъж).
--  5. accept_material_order_atomic: заключва по ctid, не нулира историческо
--     "Доставено" при нечислов текст, изисква v_qty > 0 и обновява
--     porachki_materiali."Количество" с реално приетото количество.
--  6. auto_complete_finished_plans: изключва ръчни корекции ('СИСТЕМА (Корекция%'),
--     добавя TRIM, безопасен числов regex и _norm_ws(...).
--  7. mark_plan_packed: заключва реда FOR UPDATE, ползва IS DISTINCT FROM
--     'Завършен', добавя TRIM и филтрира по съвпадащ "ID Детайл" в комбинирани кашони.
--  8. get_worker_live_card: валидира p_month_num (1..12), смята колективните
--     почивни дни само по активни служители и запазва "ID План" (от v7).
-- =========================================================================

CREATE OR REPLACE FUNCTION public._norm_ws(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
    SELECT LOWER(TRIM(regexp_replace(COALESCE(p_text, ''), '\s+', ' ', 'g')));
$$;
REVOKE ALL ON FUNCTION public._norm_ws(text) FROM PUBLIC, anon, authenticated;

-- -------------------------------------------------------------------------
-- 1. Финансов ПИН: постоянно заключване след 5 грешни опита до отключване
--    от пълен администратор в Админ панела (без RAISE EXCEPTION rollback!)
-- -------------------------------------------------------------------------
ALTER TABLE public.finance_pin_attempts
    ADD COLUMN IF NOT EXISTS updated_at timestamp with time zone DEFAULT now();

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

    -- Ако акаунтът е заключен (locked_until е в бъдеще / 9999-12-31), връщаме false
    -- (НЕ ползваме RAISE EXCEPTION, за да не се rollback-не записът!)
    IF v_locked_until IS NOT NULL AND v_locked_until > now() THEN
        RETURN false;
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
        VALUES (v_user_email, 0, '9999-12-31 23:59:59+00'::timestamptz, now(), now())
        ON CONFLICT (user_key) DO UPDATE
        SET failed_count = 0,
            locked_until = '9999-12-31 23:59:59+00'::timestamptz,
            last_attempt_at = now(),
            updated_at = now();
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

CREATE OR REPLACE FUNCTION public.get_finance_pin_lock_statuses()
RETURNS TABLE (
    user_key text,
    failed_count integer,
    is_locked boolean,
    locked_until timestamp with time zone,
    last_attempt_at timestamp with time zone
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF auth.uid() IS NULL OR public.is_admin_viewer() OR NOT public.is_admin() THEN
        RAISE EXCEPTION 'Само пълни администратори имат достъп до статуса на финансовия ПИН.';
    END IF;

    RETURN QUERY
    SELECT
        f.user_key,
        COALESCE(f.failed_count, 0)::integer,
        (f.locked_until IS NOT NULL AND f.locked_until > now()) AS is_locked,
        f.locked_until,
        f.last_attempt_at
    FROM public.finance_pin_attempts f
    ORDER BY f.last_attempt_at DESC NULLS LAST;
END;
$$;

REVOKE ALL ON FUNCTION public.get_finance_pin_lock_statuses() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_finance_pin_lock_statuses() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.unlock_finance_pin(p_user_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_target text := LOWER(TRIM(COALESCE(p_user_key, '')));
    v_actor_email text := LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')));
BEGIN
    IF auth.uid() IS NULL OR public.is_admin_viewer() OR NOT public.is_admin() THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Само пълни администратори могат да отключват финансов ПИН.');
    END IF;

    IF v_target = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Невалиден акаунт.');
    END IF;

    DELETE FROM public.finance_pin_attempts WHERE LOWER(TRIM(user_key)) = v_target;

    INSERT INTO public.audit_logs (table_name, action_type, old_data, new_data, changed_by, changed_by_email, changed_at)
    VALUES (
        'finance_pin_attempts', 'UNLOCK',
        jsonb_build_object('user_key', v_target, 'is_locked', true),
        jsonb_build_object('user_key', v_target, 'is_locked', false),
        v_actor_email, v_actor_email, now()
    );

    RETURN jsonb_build_object('ok', true, 'user_key', v_target);
END;
$$;

REVOKE ALL ON FUNCTION public.unlock_finance_pin(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.unlock_finance_pin(text) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 2. _adjust_inventory_stock: обновява 1 заключен ред по id (без умножаване
--    при дублирани редове) и ползва единния lock 'inv|' || _norm_ws(...)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._adjust_inventory_stock(
    p_raw_part text,
    p_op text,
    p_delta numeric,
    p_insert_if_missing boolean DEFAULT true
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_part_key text := public._norm_ws(p_raw_part);
    v_op_key text := public._norm_ws(p_op);
    v_raw_part text := COALESCE(NULLIF(TRIM(regexp_replace(COALESCE(p_raw_part, ''), '\s+', ' ', 'g')), ''), v_part_key);
    v_raw_op text := COALESCE(NULLIF(TRIM(regexp_replace(COALESCE(p_op, ''), '\s+', ' ', 'g')), ''), v_op_key);
    v_row_id bigint;
    v_curr_qty numeric := 0;
BEGIN
    IF v_part_key = '' OR v_op_key = '' OR COALESCE(p_delta, 0) = 0 THEN
        RETURN;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('inv|' || v_part_key || '|' || v_op_key));

    SELECT id,
           CASE
               WHEN REPLACE(TRIM(COALESCE("Количество"::text, '')), ',', '.') ~ '^-?[0-9]+(\.[0-9]+)?$'
               THEN CAST(REPLACE(TRIM("Количество"::text), ',', '.') AS numeric)
               ELSE 0
           END
    INTO v_row_id, v_curr_qty
    FROM public.inventory
    WHERE public._norm_ws("ID Детайл") = v_part_key
      AND public._norm_ws("Операция") = v_op_key
    ORDER BY id ASC
    LIMIT 1
    FOR UPDATE;

    IF FOUND THEN
        UPDATE public.inventory
        SET "Количество" = v_curr_qty + p_delta
        WHERE id = v_row_id;
    ELSIF p_insert_if_missing THEN
        INSERT INTO public.inventory ("ID Детайл", "Операция", "Количество")
        VALUES (v_raw_part, v_raw_op, p_delta);
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION public._adjust_inventory_stock(text, text, numeric, boolean) FROM PUBLIC, anon, authenticated;

-- -------------------------------------------------------------------------
-- 3. adjust_inventory_atomic: единен lock 'inv|' || _norm_ws(...)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.adjust_inventory_atomic(
    p_det text,
    p_op text,
    p_delta numeric,
    p_expected_qty numeric,
    p_mode text DEFAULT 'adjust',
    p_admin_name text DEFAULT 'Администратор'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_det text := TRIM(regexp_replace(COALESCE(p_det, ''), '\s+', ' ', 'g'));
    v_op text := TRIM(regexp_replace(COALESCE(p_op, ''), '\s+', ' ', 'g'));
    v_det_key text;
    v_op_key text;
    v_mode text := LOWER(TRIM(COALESCE(p_mode, 'adjust')));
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

    v_det_key := public._norm_ws(v_det);
    v_op_key := public._norm_ws(v_op);

    PERFORM pg_advisory_xact_lock(hashtext('inv|' || v_det_key || '|' || v_op_key));

    SELECT id, "ID Детайл", "Операция", COALESCE("Количество", 0) AS qty
    INTO v_row
    FROM public.inventory
    WHERE public._norm_ws("ID Детайл") = v_det_key
      AND public._norm_ws("Операция") = v_op_key
    ORDER BY id ASC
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

    IF p_expected_qty IS NOT NULL AND v_curr_qty IS DISTINCT FROM p_expected_qty THEN
        RETURN jsonb_build_object(
            'ok', false,
            'code', 'CONFLICT',
            'error', 'Наличността беше променена междувременно (текуща: ' || v_curr_qty::text || '). Моля, опреснете и опитайте отново.'
        );
    END IF;

    IF v_mode = 'delete' THEN
        IF NOT v_found THEN
            RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'error', 'Записът не е намерен или вече е изтрит.');
        END IF;

        DELETE FROM public.inventory WHERE id = v_row.id;

        IF v_curr_qty <> 0 THEN
            INSERT INTO public.otcheti ("ID План", "ID Детайл", "Операция", "Количество", "Статус", "Оператор", "Дата")
            VALUES (NULL, v_exact_det, v_exact_op, -v_curr_qty, 'Отчетено', 'СИСТЕМА (Корекция наличност - Нулиране) — ' || v_actor, now());
        END IF;

        INSERT INTO public.audit_logs (table_name, action_type, old_data, new_data, changed_by, changed_by_email, changed_at)
        VALUES (
            'inventory', 'DELETE',
            jsonb_build_object('Количество', v_curr_qty, 'Операция', v_exact_op),
            jsonb_build_object('ID Детайл', v_exact_det, 'Операция', v_exact_op, 'Разлика', -v_curr_qty, 'Ново Количество', 0),
            v_actor, v_email, now()
        );

        RETURN jsonb_build_object('ok', true, 'old_qty', v_curr_qty, 'new_qty', 0);
    END IF;

    v_new_qty := v_curr_qty + COALESCE(p_delta, 0);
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

    IF COALESCE(p_delta, 0) <> 0 THEN
        INSERT INTO public.otcheti ("ID План", "ID Детайл", "Операция", "Количество", "Статус", "Оператор", "Дата")
        VALUES (NULL, v_exact_det, v_exact_op, p_delta, 'Отчетено', 'СИСТЕМА (Корекция наличност) — ' || v_actor, now());
    END IF;

    INSERT INTO public.audit_logs (table_name, action_type, old_data, new_data, changed_by, changed_by_email, changed_at)
    VALUES (
        'inventory', 'UPDATE',
        jsonb_build_object('Количество', v_curr_qty),
        jsonb_build_object('ID Детайл', v_exact_det, 'Операция', v_exact_op, 'Разлика', COALESCE(p_delta, 0), 'Ново Количество', v_new_qty),
        v_actor, v_email, now()
    );

    RETURN jsonb_build_object('ok', true, 'old_qty', v_curr_qty, 'new_qty', v_new_qty);
END;
$$;
REVOKE ALL ON FUNCTION public.adjust_inventory_atomic(text, text, numeric, numeric, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.adjust_inventory_atomic(text, text, numeric, numeric, text, text) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 4. add_inventory_atomic: единен lock 'inv|' || _norm_ws(...)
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
    v_det text := TRIM(regexp_replace(COALESCE(p_det, ''), '\s+', ' ', 'g'));
    v_op text := TRIM(regexp_replace(COALESCE(p_op, ''), '\s+', ' ', 'g'));
    v_det_key text;
    v_op_key text;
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

    v_det_key := public._norm_ws(v_det);
    v_op_key := public._norm_ws(v_op);

    PERFORM pg_advisory_xact_lock(hashtext('inv|' || v_det_key || '|' || v_op_key));

    SELECT id, "ID Детайл", "Операция", COALESCE("Количество", 0) AS qty
    INTO v_row
    FROM public.inventory
    WHERE public._norm_ws("ID Детайл") = v_det_key
      AND public._norm_ws("Операция") = v_op_key
    ORDER BY id ASC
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
-- 5. transform_inventory_atomic: заключва и източник, и цел в детерминиран ред
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.transform_inventory_atomic(
    p_source_id bigint,
    p_target_det text,
    p_op text,
    p_qty numeric,
    p_admin_name text DEFAULT 'Администратор'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_target_det text := TRIM(regexp_replace(COALESCE(p_target_det, ''), '\s+', ' ', 'g'));
    v_op text := TRIM(regexp_replace(COALESCE(p_op, ''), '\s+', ' ', 'g'));
    v_op_key text;
    v_src_key text;
    v_tgt_key text;
    v_lock_a text;
    v_lock_b text;
    v_qty numeric := COALESCE(p_qty, 0);
    v_actor text := COALESCE(NULLIF(TRIM(COALESCE(p_admin_name, '')), ''), 'Администратор');
    v_email text := LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')));
    v_src record;
    v_tgt record;
    v_tgt_found boolean := false;
    v_src_det text;
BEGIN
    IF auth.uid() IS NULL OR public.is_admin_viewer() OR NOT public.is_admin() THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Нямате права за трансформация на наличности.');
    END IF;

    IF p_source_id IS NULL OR v_target_det = '' OR v_op = '' OR v_qty <= 0 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Невалидни параметри за трансформация.');
    END IF;

    SELECT "ID Детайл" INTO v_src_det FROM public.inventory WHERE id = p_source_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Изходният запис в склада не е намерен.');
    END IF;

    v_op_key := public._norm_ws(v_op);
    v_src_key := 'inv|' || public._norm_ws(v_src_det) || '|' || v_op_key;
    v_tgt_key := 'inv|' || public._norm_ws(v_target_det) || '|' || v_op_key;

    -- Детерминиран ред за избягване на deadlock
    IF v_src_key <= v_tgt_key THEN
        v_lock_a := v_src_key;
        v_lock_b := v_tgt_key;
    ELSE
        v_lock_a := v_tgt_key;
        v_lock_b := v_src_key;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext(v_lock_a));
    IF v_lock_b <> v_lock_a THEN
        PERFORM pg_advisory_xact_lock(hashtext(v_lock_b));
    END IF;

    SELECT id, "ID Детайл", "Операция", COALESCE("Количество", 0) AS qty
    INTO v_src
    FROM public.inventory
    WHERE id = p_source_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Изходният запис в склада не е намерен.');
    END IF;

    IF v_src.qty < v_qty THEN
        RETURN jsonb_build_object(
            'ok', false,
            'error', 'Наличността на източника беше променена междувременно (Налични: ' || v_src.qty::text || ' бр.)!'
        );
    END IF;

    UPDATE public.inventory SET "Количество" = v_src.qty - v_qty WHERE id = v_src.id;

    SELECT id, "ID Детайл", "Операция", COALESCE("Количество", 0) AS qty
    INTO v_tgt
    FROM public.inventory
    WHERE public._norm_ws("ID Детайл") = public._norm_ws(v_target_det)
      AND public._norm_ws("Операция") = v_op_key
    ORDER BY id ASC
    LIMIT 1
    FOR UPDATE;
    v_tgt_found := FOUND;

    IF v_tgt_found THEN
        UPDATE public.inventory SET "Количество" = v_tgt.qty + v_qty WHERE id = v_tgt.id;
    ELSE
        INSERT INTO public.inventory ("ID Детайл", "Операция", "Количество")
        VALUES (v_target_det, v_op, v_qty);
    END IF;

    INSERT INTO public.otcheti ("ID Детайл", "Операция", "Количество", "Статус", "Оператор", "ID План", "Дата")
    VALUES
        (v_target_det, v_op, v_qty, 'Отчетено', 'СИСТЕМА (Корекция - Трансформация) — ' || v_actor, 'TRANSFORM FROM ' || v_src."ID Детайл", now()),
        (v_src."ID Детайл", v_op, -v_qty, 'Отчетено', 'СИСТЕМА (Корекция - Трансформация) — ' || v_actor, 'TRANSFORM TO ' || v_target_det, now());

    INSERT INTO public.audit_logs (table_name, action_type, old_data, new_data, changed_by, changed_by_email, changed_at)
    VALUES (
        'inventory', 'MANUAL_ADJUSTMENT',
        jsonb_build_object('ID Детайл', v_src."ID Детайл", 'Операция', v_op, 'Количество', v_qty),
        jsonb_build_object('ID Детайл', v_target_det, 'Операция', v_op, 'Количество', v_qty, 'Бележка', 'Трансформация: ' || v_src."ID Детайл" || ' ➔ ' || v_target_det),
        v_actor, v_email, now()
    );

    RETURN jsonb_build_object('ok', true, 'source_new_qty', v_src.qty - v_qty);
END;
$$;
REVOKE ALL ON FUNCTION public.transform_inventory_atomic(bigint, text, text, numeric, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.transform_inventory_atomic(bigint, text, text, numeric, text) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 6. accept_material_order_atomic: lock 'sklad|' || _norm_ws, update по ctid,
--    без тихо нулиране на "Доставено", изисква v_qty > 0 и обновява "Количество"
-- -------------------------------------------------------------------------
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
    v_sk_ctid tid;
    v_sk_id_det text;
    v_sk_dost text;
    v_sk_ost double precision;
    v_item text;
    v_item_key text;
    v_qty numeric := 0;
    v_dost_clean text;
    v_curr_dost numeric := 0;
    v_curr_ost numeric := 0;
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

    v_item := TRIM(regexp_replace(COALESCE(v_order."Материал", ''), '\s+', ' ', 'g'));
    v_item_key := public._norm_ws(v_item);
    v_qty := COALESCE(p_qty, v_order."Количество", 0);

    IF v_qty <= 0 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Количеството за приемане трябва да е по-голямо от 0.');
    END IF;

    IF v_item_key = '' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Липсва материал в поръчката.');
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('sklad|' || v_item_key));

    SELECT ctid, "ID Детайл", "Доставено", "Остатък"
    INTO v_sk_ctid, v_sk_id_det, v_sk_dost, v_sk_ost
    FROM public.sklad
    WHERE public._norm_ws("ID Детайл") = v_item_key
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Материалът "' || v_item || '" не е намерен в Склад Материали (sklad).');
    END IF;

    v_dost_clean := REPLACE(TRIM(COALESCE(v_sk_dost, '')), ',', '.');
    IF v_dost_clean = '' THEN
        v_curr_dost := 0;
    ELSIF v_dost_clean ~ '^-?[0-9]+(\.[0-9]+)?$' THEN
        v_curr_dost := v_dost_clean::numeric;
    ELSE
        RETURN jsonb_build_object('ok', false, 'error', 'Невалидна стойност в колона "Доставено" ("' || v_sk_dost || '") за "' || v_sk_id_det || '".');
    END IF;

    v_curr_ost := COALESCE(v_sk_ost, 0)::numeric;

    UPDATE public.sklad
    SET "Доставено" = (v_curr_dost + v_qty)::text,
        "Остатък" = (v_curr_ost + v_qty)::double precision
    WHERE ctid = v_sk_ctid;

    UPDATE public.porachki_materiali
    SET "Статус" = 'Прието',
        "Дата на приемане" = COALESCE(p_accept_date, CURRENT_DATE),
        "Количество" = v_qty
    WHERE id = p_order_id;

    INSERT INTO public.audit_logs (table_name, action_type, old_data, new_data, changed_by, changed_by_email, changed_at)
    VALUES (
        'sklad', 'DELIVERY_RECEIVE',
        jsonb_build_object('ID Детайл', v_sk_id_det, 'Доставено', v_curr_dost, 'Остатък', v_curr_ost),
        jsonb_build_object('ID Детайл', v_sk_id_det, 'Заприходено', v_qty, 'Поръчка_ID', p_order_id, 'Приел', v_actor),
        v_actor, v_email, now()
    );

    RETURN jsonb_build_object('ok', true, 'skipped', false, 'material', v_sk_id_det, 'qty', v_qty, 'new_stock', v_curr_ost + v_qty);
END;
$$;
REVOKE ALL ON FUNCTION public.accept_material_order_atomic(bigint, date, numeric, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.accept_material_order_atomic(bigint, date, numeric, text) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 7. auto_complete_finished_plans: изключва ръчни корекции, TRIM + _norm_ws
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
    v_det_key text;
    v_target_clean text;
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
        v_det_key := public._norm_ws(v_plan."ID Детайл");
        v_target_clean := REPLACE(TRIM(COALESCE(v_plan."Целево количество"::text, '0')), ',', '.');
        IF v_target_clean ~ '^-?[0-9]+(\.[0-9]+)?$' THEN
            v_target := v_target_clean::numeric;
        ELSE
            v_target := 0;
        END IF;

        IF v_target <= 0 OR v_det_key = '' THEN
            CONTINUE;
        END IF;

        SELECT EXISTS (
            SELECT 1
            FROM public.marshruti m
            WHERE public._norm_ws(m."Код на детайла") = v_det_key
              AND TRIM(COALESCE(m."Име на операция", '')) <> ''
        ) INTO v_has_route;

        IF NOT v_has_route THEN
            CONTINUE;
        END IF;

        SELECT COUNT(*)
        INTO v_unmet_ops
        FROM (
            SELECT DISTINCT public._norm_ws(m."Име на операция") AS op_name
            FROM public.marshruti m
            WHERE public._norm_ws(m."Код на детайла") = v_det_key
              AND TRIM(COALESCE(m."Име на операция", '')) <> ''
        ) req
        LEFT JOIN (
            SELECT
                public._norm_ws(o."Операция") AS op_name,
                SUM(
                    CASE
                        WHEN REPLACE(TRIM(COALESCE(o."Количество"::text, '0')), ',', '.') ~ '^-?[0-9]+(\.[0-9]+)?$'
                        THEN REPLACE(TRIM(o."Количество"::text), ',', '.')::numeric
                        ELSE 0
                    END
                ) AS done_qty
            FROM public.otcheti o
            WHERE (
                v_plan.id::text = ANY(regexp_split_to_array(TRIM(COALESCE(o."ID План", '')), '\s*,\s*'))
                OR (
                    o."ID План" IS NULL
                    AND public._norm_ws(o."ID Детайл") = v_det_key
                    AND COALESCE(o."Оператор", '') NOT LIKE 'СИСТЕМА (Корекция%'
                )
            )
              AND LOWER(TRIM(COALESCE(o."Статус", ''))) IN ('отчетено', 'изпратено')
            GROUP BY public._norm_ws(o."Операция")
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
-- 8. mark_plan_packed: FOR UPDATE, IS DISTINCT FROM 'Завършен', TRIM и
--    филтър по съвпадащ "ID Детайл" за комбинирани кашони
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
    v_det_key     text;
    v_target_qty  numeric;
    v_packed_qty  numeric := 0;
BEGIN
    IF p_plan_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'code', 'INVALID_ID');
    END IF;

    SELECT id, "ID Детайл", "Вътрешно име", "Целево количество", "Статус"
    INTO v_plan
    FROM public.plan
    WHERE id = p_plan_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
    END IF;

    IF v_plan."Статус" IS DISTINCT FROM 'Завършен' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NOT_COMPLETED', 'status', v_plan."Статус");
    END IF;

    v_target_qty := COALESCE(v_plan."Целево количество", 0);
    IF v_target_qty <= 0 THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NO_TARGET');
    END IF;

    v_det_key := public._norm_ws(v_plan."ID Детайл");
    IF v_det_key = '' THEN
        SELECT public._norm_ws(n."ID Детайл")
        INTO v_det_key
        FROM public."Номенклатура" n
        WHERE public._norm_ws(n."Вътрешно име") = public._norm_ws(v_plan."Вътрешно име")
           OR public._norm_ws(n."ID Детайл") = public._norm_ws(v_plan."Вътрешно име")
        LIMIT 1;
        v_det_key := COALESCE(v_det_key, public._norm_ws(v_plan."Вътрешно име"));
    END IF;

    SELECT COALESCE(SUM(COALESCE("Количество", 0)), 0)
    INTO v_packed_qty
    FROM public.otcheti
    WHERE "Статус" = 'Отчетено'
      AND "Операция" ILIKE 'Опаковане - Кашон №%'
      AND p_plan_id::text = ANY(regexp_split_to_array(TRIM(COALESCE("ID План", '')), '\s*,\s*'))
      AND (
          v_det_key = ''
          OR public._norm_ws("ID Детайл") = v_det_key
          OR public._norm_ws("ID Детайл") = public._norm_ws(v_plan."Вътрешно име")
      );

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
-- 9. get_worker_live_card: запазва "ID План" (от v7), валидира месец (1..12)
--    и смята колективните почивни дни само по активни служители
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
        public._norm_ws(COALESCE(p."Име", v_email)),
        TRIM(COALESCE(p."Длъжност", ''))
    INTO v_name, v_name_norm, v_position
    FROM public.personal p
    WHERE LOWER(TRIM(COALESCE(p."Имейл", ''))) = v_email
    LIMIT 1;

    v_target_year := COALESCE(p_year, EXTRACT(YEAR FROM (p_month_start + interval '2 days') AT TIME ZONE 'Europe/Sofia')::integer);
    v_target_month := COALESCE(p_month_num, EXTRACT(MONTH FROM (p_month_start + interval '2 days') AT TIME ZONE 'Europe/Sofia')::integer);
    IF v_target_month < 1 OR v_target_month > 12 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Невалиден месец (очаква се 1..12).');
    END IF;
    v_today_iso := to_char(now() AT TIME ZONE 'Europe/Sofia', 'YYYY-MM-DD');
    v_month_start_date := make_date(v_target_year, v_target_month, 1);
    v_month_end_date := (v_month_start_date + interval '1 month - 1 day')::date;

    WITH active_emails AS (
        SELECT LOWER(TRIM(COALESCE(p."Имейл", ''))) AS em
        FROM public.personal p
        WHERE LOWER(TRIM(COALESCE(p."Статус", ''))) = 'активен'
          AND TRIM(COALESCE(p."Имейл", '')) <> ''
    ),
    daily_counts AS (
        SELECT
            to_char(c."Време" AT TIME ZONE 'Europe/Sofia', 'YYYY-MM-DD') AS iso_date,
            COUNT(DISTINCT LOWER(TRIM(COALESCE(c."Имейл", '')))) AS worker_cnt
        FROM public.chekiraniya c
        INNER JOIN active_emails ae ON ae.em = LOWER(TRIM(COALESCE(c."Имейл", '')))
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
        WITH active_emails AS (
            SELECT LOWER(TRIM(COALESCE(p."Имейл", ''))) AS em
            FROM public.personal p
            WHERE LOWER(TRIM(COALESCE(p."Статус", ''))) = 'активен'
              AND TRIM(COALESCE(p."Имейл", '')) <> ''
        ),
        daily_counts AS (
            SELECT
                to_char(c."Време" AT TIME ZONE 'Europe/Sofia', 'YYYY-MM-DD') AS iso_date,
                COUNT(DISTINCT LOWER(TRIM(COALESCE(c."Имейл", '')))) AS worker_cnt
            FROM public.chekiraniya c
            INNER JOIN active_emails ae ON ae.em = LOWER(TRIM(COALESCE(c."Имейл", '')))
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
          public._norm_ws(o."Оператор") = v_email
          OR (v_name_norm <> '' AND public._norm_ws(o."Оператор") = v_name_norm)
      );

    SELECT COALESCE(jsonb_agg(to_jsonb(w)), '[]'::jsonb)
    INTO v_worker_3s
    FROM public.audit_3s_workers w
    WHERE COALESCE(w.is_active, true) = true
      AND (
          public._norm_ws(w.worker_name) = v_email
          OR (v_name_norm <> '' AND public._norm_ws(w.worker_name) = v_name_norm)
      );

    SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.created_at DESC), '[]'::jsonb)
    INTO v_my_ind_audits
    FROM public.audit_3s_logs a
    WHERE COALESCE(a.audit_date, (a.created_at AT TIME ZONE 'Europe/Sofia')::date) BETWEEN v_month_start_date AND v_month_end_date
      AND COALESCE(a.target_type, '') <> 'area'
      AND (
          public._norm_ws(a.target_name) = v_email
          OR (v_name_norm <> '' AND public._norm_ws(a.target_name) = v_name_norm)
      );

    SELECT COALESCE(ARRAY_AGG(DISTINCT s), ARRAY[]::text[])
    INTO v_sectors
    FROM (
        SELECT public._norm_ws(w.sector) AS s
        FROM public.audit_3s_workers w
        WHERE COALESCE(w.is_active, true) = true
          AND (
              public._norm_ws(w.worker_name) = v_email
              OR (v_name_norm <> '' AND public._norm_ws(w.worker_name) = v_name_norm)
          )
        UNION
        SELECT public._norm_ws(a.sector) AS s
        FROM public.audit_3s_logs a
        WHERE COALESCE(a.audit_date, (a.created_at AT TIME ZONE 'Europe/Sofia')::date) BETWEEN v_month_start_date AND v_month_end_date
          AND COALESCE(a.target_type, '') <> 'area'
          AND (
              public._norm_ws(a.target_name) = v_email
              OR (v_name_norm <> '' AND public._norm_ws(a.target_name) = v_name_norm)
          )
    ) sub
    WHERE s <> '';

    IF array_length(v_sectors, 1) IS NOT NULL THEN
        SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.created_at DESC), '[]'::jsonb)
        INTO v_my_area_audits
        FROM public.audit_3s_logs a
        WHERE COALESCE(a.audit_date, (a.created_at AT TIME ZONE 'Europe/Sofia')::date) BETWEEN v_month_start_date AND v_month_end_date
          AND a.target_type = 'area'
          AND public._norm_ws(a.sector) = ANY(v_sectors);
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
