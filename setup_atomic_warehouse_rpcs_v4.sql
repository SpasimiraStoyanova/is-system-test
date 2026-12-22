-- =========================================================================
-- 🏗️ АРХИТЕКТУРЕН ЕТАП 3: АТОМАРНИ ТРАНЗАКЦИОННИ RPC ЗА СКЛАД И ЕКСПЕДИЦИЯ (v4)
-- =========================================================================
-- Изпълнете този скрипт в Supabase Dashboard -> SQL Editor -> Run
-- СЛЕД setup_security_hardening_v2.sql и setup_audit_fixes_v3.sql.
--
-- Какво прави:
--  1. public.adjust_inventory_atomic(...)    — корекция / нулиране в inventory + otcheti + audit_logs в 1 транзакция
--  2. public.transform_inventory_atomic(...) — трансформация детайл→детайл + 2 записа otcheti + audit_logs в 1 транзакция
--  3. public.accept_material_order_atomic(...) — приемане на поръчка + заприходяване в sklad в 1 транзакция
--  4. public.ship_plans_atomic(...)          — експедиция на завършени планове + otcheti + маркиране на Опаковане в 1 транзакция
--
-- Всички функции проверяват: auth.uid() IS NOT NULL AND NOT is_admin_viewer() AND is_admin().
-- При грешка в която и да е стъпка Postgres автоматично връща ЦЯЛАТА транзакция (ROLLBACK).
-- =========================================================================

-- -------------------------------------------------------------------------
-- 1. Атомарна корекция или нулиране (изтриване) на наличност в inventory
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
    v_det text := TRIM(COALESCE(p_det, ''));
    v_op text := TRIM(COALESCE(p_op, ''));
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

    -- Нормализиране на 'готов детайл' -> 'готов продукт'
    IF LOWER(v_op) = 'готов детайл' THEN
        v_op := 'готов продукт';
    END IF;

    -- Сериализираме паралелни заявки за същия (детайл, операция)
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

    -- Режим 'adjust'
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
-- 2. Атомарна трансформация на детайл -> друг детайл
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
    v_target_det text := TRIM(COALESCE(p_target_det, ''));
    v_op text := TRIM(COALESCE(p_op, ''));
    v_qty numeric := COALESCE(p_qty, 0);
    v_actor text := COALESCE(NULLIF(TRIM(COALESCE(p_admin_name, '')), ''), 'Администратор');
    v_email text := LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')));
    v_src record;
    v_tgt record;
    v_tgt_found boolean := false;
    v_tgt_count integer := 0;
BEGIN
    IF auth.uid() IS NULL OR public.is_admin_viewer() OR NOT public.is_admin() THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Нямате права за трансформация на наличности.');
    END IF;

    IF p_source_id IS NULL OR v_target_det = '' OR v_op = '' OR v_qty <= 0 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Невалидни параметри за трансформация.');
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('inv_transform|' || p_source_id::text));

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

    -- 1. Изваждаме от източника
    UPDATE public.inventory SET "Количество" = v_src.qty - v_qty WHERE id = v_src.id;

    -- 2. Проверяваме целта
    SELECT COUNT(*)::integer INTO v_tgt_count
    FROM public.inventory
    WHERE LOWER(TRIM(COALESCE("ID Детайл", ''))) = LOWER(v_target_det)
      AND LOWER(TRIM(COALESCE("Операция", ''))) = LOWER(v_op);

    IF v_tgt_count > 1 THEN
        SELECT id, "ID Детайл", "Операция", COALESCE("Количество", 0) AS qty
        INTO v_tgt
        FROM public.inventory
        WHERE TRIM(COALESCE("ID Детайл", '')) = v_target_det
          AND TRIM(COALESCE("Операция", '')) = v_op
        LIMIT 1
        FOR UPDATE;
        v_tgt_found := FOUND;
        IF NOT v_tgt_found THEN
            RAISE EXCEPTION 'Намерени са няколко двусмислени записа за "%" / "%" в склада.', v_target_det, v_op;
        END IF;
    ELSE
        SELECT id, "ID Детайл", "Операция", COALESCE("Количество", 0) AS qty
        INTO v_tgt
        FROM public.inventory
        WHERE LOWER(TRIM(COALESCE("ID Детайл", ''))) = LOWER(v_target_det)
          AND LOWER(TRIM(COALESCE("Операция", ''))) = LOWER(v_op)
        LIMIT 1
        FOR UPDATE;
        v_tgt_found := FOUND;
    END IF;

    IF v_tgt_found THEN
        UPDATE public.inventory SET "Количество" = v_tgt.qty + v_qty WHERE id = v_tgt.id;
    ELSE
        INSERT INTO public.inventory ("ID Детайл", "Операция", "Количество")
        VALUES (v_target_det, v_op, v_qty);
    END IF;

    -- 3. Двата записа в otcheti (с префикс 'СИСТЕМА (Корекция...' за да не се пуска BOM тригер)
    INSERT INTO public.otcheti ("ID Детайл", "Операция", "Количество", "Статус", "Оператор", "ID План", "Дата")
    VALUES
        (v_target_det, v_op, v_qty, 'Отчетено', 'СИСТЕМА (Корекция - Трансформация) — ' || v_actor, 'TRANSFORM FROM ' || v_src."ID Детайл", now()),
        (v_src."ID Детайл", v_op, -v_qty, 'Отчетено', 'СИСТЕМА (Корекция - Трансформация) — ' || v_actor, 'TRANSFORM TO ' || v_target_det, now());

    -- 4. Одит запис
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
-- 3. Атомарно приемане на поръчка за материал + заприходяване в sklad
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.accept_material_order_atomic(
    p_order_id bigint,
    p_accept_date date DEFAULT CURRENT_DATE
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
    v_qty := COALESCE(v_order."Количество", 0);

    IF v_item <> '' AND v_qty > 0 THEN
        -- Търсим точно съвпадение първо, после case-insensitive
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

        -- sklad."Доставено" е text в схемата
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
    END IF;

    UPDATE public.porachki_materiali
    SET "Статус" = 'Прието',
        "Дата на приемане" = COALESCE(p_accept_date, CURRENT_DATE)
    WHERE id = p_order_id;

    RETURN jsonb_build_object('ok', true, 'skipped', false, 'material', v_item, 'qty', v_qty);
END;
$$;

REVOKE ALL ON FUNCTION public.accept_material_order_atomic(bigint, date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.accept_material_order_atomic(bigint, date) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 4. Атомарна масова експедиция на завършени/опаковани планове за месец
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

    -- Маркираме опакованите кашони за тези планове като 'Изпратено' (в същата транзакция!)
    UPDATE public.otcheti
    SET "Статус" = 'Изпратено'
    WHERE "ID План" = ANY(v_plan_ids)
      AND "Операция" ILIKE '%Опаковане%'
      AND "Статус" = 'Отчетено';

    RETURN jsonb_build_object('ok', true, 'shipped_count', v_shipped_count);
END;
$$;

REVOKE ALL ON FUNCTION public.ship_plans_atomic(text, integer, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.ship_plans_atomic(text, integer, text) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
