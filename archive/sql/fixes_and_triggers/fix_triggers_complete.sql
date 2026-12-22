-- ==============================================================================
-- ПЪЛЕН ПАКЕТ ЗА ПОПРАВКА НА ТРИГЕРИТЕ ВЪРХУ PUBLIC.OTCHETI (INSERT / UPDATE / DELETE)
-- 1. Запазва автоматичното връщане на спасени материали в sklad (без дублиране от клиента)
-- 2. Поправя изтриването на системни редове ("Експедиция", "СИСТЕМА (Експедиция)", "СИСТЕМА (Спасен)" полуфабрикати) и probi_components
-- 3. Добавя липсващия AFTER UPDATE тригер при редакция на отчети в Админ панела
-- 4. Защитава SECURITY DEFINER функциите (search_path + REVOKE на вътрешните помощни функции),
--    добавя regex защита на числовите конверсии, pg_advisory_xact_lock срещу race conditions,
--    симетрично салдо без GREATEST(0, ...) изрязване и коректно рутиране на Номенклатура/probi_components
-- ==============================================================================

CREATE OR REPLACE FUNCTION public._resolve_otchet_op_info(
    p_detail text,
    p_op text,
    p_is_proba boolean,
    p_proba_id bigint,
    OUT current_op_num numeric,
    OUT prev_op text,
    OUT is_last_op boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    custom_routes_json jsonb := NULL;
BEGIN
    current_op_num := NULL;
    prev_op := NULL;
    is_last_op := false;

    IF p_is_proba AND p_proba_id IS NOT NULL THEN
        SELECT pc.custom_routes INTO custom_routes_json
        FROM public.probi_components pc
        WHERE pc.proba_id = p_proba_id
          AND LOWER(TRIM(pc.part_code)) = p_detail
          AND pc.is_new = true
          AND pc.custom_routes IS NOT NULL
          AND jsonb_typeof(pc.custom_routes) = 'array'
          AND jsonb_array_length(pc.custom_routes) > 0
        LIMIT 1;
    END IF;

    IF custom_routes_json IS NOT NULL THEN
        WITH parsed_routes AS (
            SELECT
                CASE
                    WHEN TRIM(COALESCE(r->>'op_num', r->>'№ Операция', '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
                    THEN CAST(TRIM(COALESCE(r->>'op_num', r->>'№ Операция', '')) AS numeric)
                    ELSE NULL
                END AS op_num,
                LOWER(TRIM(COALESCE(r->>'op_name', r->>'Име на операция', ''))) AS op_name
            FROM jsonb_array_elements(custom_routes_json) AS r
        )
        SELECT MAX(op_num) INTO current_op_num
        FROM parsed_routes
        WHERE op_name = p_op;

        IF current_op_num IS NOT NULL THEN
            WITH parsed_routes AS (
                SELECT
                    CASE
                        WHEN TRIM(COALESCE(r->>'op_num', r->>'№ Операция', '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
                        THEN CAST(TRIM(COALESCE(r->>'op_num', r->>'№ Операция', '')) AS numeric)
                        ELSE NULL
                    END AS op_num,
                    LOWER(TRIM(COALESCE(r->>'op_name', r->>'Име на операция', ''))) AS op_name
                FROM jsonb_array_elements(custom_routes_json) AS r
            )
            SELECT op_name INTO prev_op
            FROM parsed_routes
            WHERE op_num IS NOT NULL
              AND op_name != ''
              AND op_num < current_op_num
            ORDER BY op_num DESC
            LIMIT 1;

            WITH parsed_routes AS (
                SELECT
                    CASE
                        WHEN TRIM(COALESCE(r->>'op_num', r->>'№ Операция', '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
                        THEN CAST(TRIM(COALESCE(r->>'op_num', r->>'№ Операция', '')) AS numeric)
                        ELSE NULL
                    END AS op_num
                FROM jsonb_array_elements(custom_routes_json) AS r
            )
            SELECT NOT EXISTS (
                SELECT 1 FROM parsed_routes
                WHERE op_num IS NOT NULL AND op_num > current_op_num
            ) INTO is_last_op;
        ELSE
            prev_op := NULL;
            is_last_op := false;
        END IF;

        RETURN;
    END IF;

    -- Стандартни маршрути от public.marshruti (със защита за нечислови номера на операции)
    WITH parsed_marshruti AS (
        SELECT
            CASE
                WHEN TRIM(COALESCE("№ Операция"::text, '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
                THEN CAST(TRIM("№ Операция"::text) AS numeric)
                ELSE NULL
            END AS op_num,
            LOWER(TRIM(COALESCE("Име на операция", ''))) AS op_name
        FROM public.marshruti
        WHERE LOWER(TRIM(COALESCE("Код на детайла", ''))) = p_detail
    )
    SELECT MAX(op_num) INTO current_op_num
    FROM parsed_marshruti
    WHERE op_name = p_op;

    IF current_op_num IS NOT NULL THEN
        WITH parsed_marshruti AS (
            SELECT
                CASE
                    WHEN TRIM(COALESCE("№ Операция"::text, '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
                    THEN CAST(TRIM("№ Операция"::text) AS numeric)
                    ELSE NULL
                END AS op_num,
                LOWER(TRIM(COALESCE("Име на операция", ''))) AS op_name
            FROM public.marshruti
            WHERE LOWER(TRIM(COALESCE("Код на детайла", ''))) = p_detail
        )
        SELECT op_name INTO prev_op
        FROM parsed_marshruti
        WHERE op_num IS NOT NULL
          AND op_name != ''
          AND op_num < current_op_num
        ORDER BY op_num DESC
        LIMIT 1;

        WITH parsed_marshruti AS (
            SELECT
                CASE
                    WHEN TRIM(COALESCE("№ Операция"::text, '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
                    THEN CAST(TRIM("№ Операция"::text) AS numeric)
                    ELSE NULL
                END AS op_num
            FROM public.marshruti
            WHERE LOWER(TRIM(COALESCE("Код на детайла", ''))) = p_detail
        )
        SELECT NOT EXISTS (
            SELECT 1 FROM parsed_marshruti
            WHERE op_num IS NOT NULL AND op_num > current_op_num
        ) INTO is_last_op;
    ELSE
        prev_op := NULL;
        is_last_op := false;
    END IF;
END;
$$;


CREATE OR REPLACE FUNCTION public._adjust_sklad_stock(
    p_part_id text,
    p_delta_used numeric
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_key text := LOWER(TRIM(COALESCE(p_part_id, '')));
BEGIN
    IF v_key = '' OR COALESCE(p_delta_used, 0) = 0 THEN
        RETURN;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('sklad|' || v_key));

    UPDATE public.sklad
    SET "Изразходено" = CAST(
            (CASE
                WHEN REPLACE(TRIM(COALESCE("Изразходено"::text, '')), ',', '.') ~ '^-?[0-9]+(\.[0-9]+)?$'
                THEN CAST(REPLACE(TRIM("Изразходено"::text), ',', '.') AS numeric)
                ELSE 0
            END) + p_delta_used AS text
        ),
        "Остатък" = COALESCE("Остатък", 0) - p_delta_used
    WHERE LOWER(TRIM("ID Детайл")) = v_key;
END;
$$;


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
    v_part_key text := LOWER(TRIM(COALESCE(p_raw_part, '')));
    v_op_key text := LOWER(TRIM(COALESCE(p_op, '')));
    v_raw_part text := COALESCE(NULLIF(TRIM(p_raw_part), ''), v_part_key);
    v_raw_op text := COALESCE(NULLIF(TRIM(p_op), ''), v_op_key);
BEGIN
    IF v_part_key = '' OR v_op_key = '' OR COALESCE(p_delta, 0) = 0 THEN
        RETURN;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('inv|' || v_part_key || '|' || v_op_key));

    UPDATE public.inventory
    SET "Количество" = (
        CASE
            WHEN REPLACE(TRIM(COALESCE("Количество"::text, '')), ',', '.') ~ '^-?[0-9]+(\.[0-9]+)?$'
            THEN CAST(REPLACE(TRIM("Количество"::text), ',', '.') AS numeric)
            ELSE 0
        END
    ) + p_delta
    WHERE LOWER(TRIM("ID Детайл")) = v_part_key
      AND LOWER(TRIM("Операция")) = v_op_key;

    IF NOT FOUND AND p_insert_if_missing THEN
        INSERT INTO public.inventory ("ID Детайл", "Операция", "Количество")
        VALUES (v_raw_part, v_raw_op, p_delta);
    END IF;
END;
$$;


CREATE OR REPLACE FUNCTION public._adjust_probi_inventory_stock(
    p_proba_id bigint,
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
    v_part_key text := LOWER(TRIM(COALESCE(p_raw_part, '')));
    v_op_key text := LOWER(TRIM(COALESCE(p_op, '')));
    v_raw_part text := COALESCE(NULLIF(TRIM(p_raw_part), ''), v_part_key);
    v_raw_op text := COALESCE(NULLIF(TRIM(p_op), ''), v_op_key);
BEGIN
    IF p_proba_id IS NULL OR v_part_key = '' OR v_op_key = '' OR COALESCE(p_delta, 0) = 0 THEN
        RETURN;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('probi_inv|' || p_proba_id::text || '|' || v_part_key || '|' || v_op_key));

    UPDATE public.probi_inventory
    SET quantity = COALESCE(quantity, 0) + p_delta,
        updated_at = now()
    WHERE proba_id = p_proba_id
      AND LOWER(TRIM(part_code)) = v_part_key
      AND LOWER(TRIM(operation)) = v_op_key;

    IF NOT FOUND AND p_insert_if_missing THEN
        INSERT INTO public.probi_inventory (proba_id, part_code, operation, quantity)
        VALUES (p_proba_id, v_raw_part, v_raw_op, p_delta);
    END IF;
END;
$$;


CREATE OR REPLACE FUNCTION public._get_otchet_child_components(
    p_detail text,
    p_current_op_num numeric,
    p_prev_op text,
    p_is_proba boolean,
    p_proba_id bigint
)
RETURNS TABLE (
    child_id text,
    req_qty numeric,
    child_type text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH bom_parsed AS (
        SELECT
            LOWER(TRIM(COALESCE(b."ID Компонент", ''))) AS child_id,
            COALESCE(b."Количество", 1) AS req_qty,
            CASE
                WHEN REPLACE(TRIM(COALESCE(b."Влага се на Оп. №"::text, '')), ',', '.') ~ '^-?[0-9]+(\.[0-9]+)?$'
                THEN CAST(REPLACE(TRIM(b."Влага се на Оп. №"::text), ',', '.') AS numeric)
                ELSE NULL
            END AS bom_op_num,
            COALESCE(
                NULLIF(LOWER(TRIM(n."Тип")), ''),
                CASE
                    WHEN EXISTS (
                        SELECT 1 FROM public.sklad sk
                        WHERE LOWER(TRIM(sk."ID Детайл")) = LOWER(TRIM(COALESCE(b."ID Компонент", '')))
                    ) THEN 'материал'
                    ELSE ''
                END
            ) AS child_type
        FROM public.bom b
        LEFT JOIN LATERAL (
            SELECT n0."Тип"
            FROM public."Номенклатура" n0
            WHERE LOWER(TRIM(n0."ID Детайл")) = LOWER(TRIM(COALESCE(b."ID Компонент", '')))
            LIMIT 1
        ) n ON true
        WHERE LOWER(TRIM(COALESCE(b."ID Родител", ''))) = p_detail
          AND TRIM(COALESCE(b."ID Компонент", '')) != ''
    ),
    bom_children AS (
        SELECT bp.child_id, bp.req_qty, bp.child_type
        FROM bom_parsed bp
        WHERE (p_current_op_num IS NOT NULL AND bp.bom_op_num = p_current_op_num)
           OR (COALESCE(bp.bom_op_num, 0) = 0 AND p_prev_op IS NULL)
    ),
    nom_children AS (
        SELECT
            LOWER(TRIM(n."ID Родител")) AS child_id,
            CASE
                WHEN REPLACE(TRIM(COALESCE(n."Разходна норма"::text, '')), ',', '.') ~ '^[0-9]+(\.[0-9]+)?$'
                THEN CAST(REPLACE(TRIM(n."Разходна норма"::text), ',', '.') AS numeric)
                ELSE 1
            END AS req_qty,
            COALESCE(
                NULLIF(LOWER(TRIM(parent_nom."Тип")), ''),
                CASE
                    WHEN EXISTS (
                        SELECT 1 FROM public.sklad sk
                        WHERE LOWER(TRIM(sk."ID Детайл")) = LOWER(TRIM(n."ID Родител"))
                    ) THEN 'материал'
                    ELSE ''
                END
            ) AS child_type
        FROM public."Номенклатура" n
        LEFT JOIN LATERAL (
            SELECT pn."Тип"
            FROM public."Номенклатура" pn
            WHERE LOWER(TRIM(pn."ID Детайл")) = LOWER(TRIM(n."ID Родител"))
            LIMIT 1
        ) parent_nom ON true
        WHERE LOWER(TRIM(COALESCE(n."ID Детайл", ''))) = p_detail
          AND n."ID Родител" IS NOT NULL
          AND TRIM(n."ID Родител") != ''
          AND p_prev_op IS NULL
          AND NOT EXISTS (
              SELECT 1 FROM bom_children bc WHERE bc.child_id = LOWER(TRIM(n."ID Родител"))
          )
    ),
    proba_children AS (
        SELECT
            LOWER(TRIM(pc.part_code)) AS child_id,
            COALESCE(pc.qty_per_unit, 1) AS req_qty,
            CASE
                WHEN pc.is_new THEN ''
                ELSE COALESCE(
                    NULLIF(LOWER(TRIM(cn."Тип")), ''),
                    CASE
                        WHEN EXISTS (
                            SELECT 1 FROM public.sklad sk
                            WHERE LOWER(TRIM(sk."ID Детайл")) = LOWER(TRIM(pc.part_code))
                        ) THEN 'материал'
                        ELSE ''
                    END
                )
            END AS child_type
        FROM public.probi_components pc
        LEFT JOIN LATERAL (
            SELECT cn0."Тип"
            FROM public."Номенклатура" cn0
            WHERE LOWER(TRIM(cn0."ID Детайл")) = LOWER(TRIM(pc.part_code))
            LIMIT 1
        ) cn ON true
        WHERE p_is_proba
          AND p_proba_id IS NOT NULL
          AND p_prev_op IS NULL
          AND pc.proba_id = p_proba_id
          AND LOWER(TRIM(COALESCE(pc.parent_part_code, ''))) = p_detail
          AND TRIM(COALESCE(pc.part_code, '')) != ''
          AND NOT EXISTS (
              SELECT 1 FROM bom_parsed bp WHERE bp.child_id = LOWER(TRIM(pc.part_code))
          )
          AND NOT EXISTS (
              SELECT 1 FROM nom_children nc WHERE nc.child_id = LOWER(TRIM(pc.part_code))
          )
    ),
    proba_material AS (
        SELECT
            LOWER(TRIM(pc.material_code)) AS child_id,
            COALESCE(pc.material_norm, 1) AS req_qty,
            'материал'::text AS child_type
        FROM public.probi_components pc
        WHERE p_is_proba
          AND p_proba_id IS NOT NULL
          AND p_prev_op IS NULL
          AND pc.proba_id = p_proba_id
          AND LOWER(TRIM(COALESCE(pc.part_code, ''))) = p_detail
          AND pc.material_code IS NOT NULL
          AND TRIM(pc.material_code) != ''
          AND NOT EXISTS (
              SELECT 1 FROM bom_parsed bp WHERE bp.child_id = LOWER(TRIM(pc.material_code))
          )
          AND NOT EXISTS (
              SELECT 1 FROM nom_children
          )
          AND NOT EXISTS (
              SELECT 1 FROM proba_children prc WHERE prc.child_id = LOWER(TRIM(pc.material_code))
          )
        ORDER BY pc.id
        LIMIT 1
    )
    SELECT bc.child_id, bc.req_qty, bc.child_type FROM bom_children bc
    UNION ALL
    SELECT nc.child_id, nc.req_qty, nc.child_type FROM nom_children nc
    UNION ALL
    SELECT prc.child_id, prc.req_qty, prc.child_type FROM proba_children prc
    UNION ALL
    SELECT pm.child_id, pm.req_qty, pm.child_type FROM proba_material pm;
$$;


CREATE OR REPLACE FUNCTION public._apply_otchet_inventory_effect(p_row public.otcheti)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    new_detail text := LOWER(TRIM(COALESCE(p_row."ID Детайл", '')));
    new_op text := LOWER(TRIM(COALESCE(p_row."Операция", '')));
    new_qty numeric := COALESCE(p_row."Количество", 0);
    new_operator text := COALESCE(p_row."Оператор", '');
    new_status text := LOWER(TRIM(COALESCE(p_row."Статус", '')));
    prev_op text;
    child_record RECORD;
    is_last_op boolean := false;
    current_op_num numeric;
    is_proba boolean := (TRIM(COALESCE(p_row."ID План", '')) ~* '^PROBA_[0-9]+$');
    p_id bigint := CASE
        WHEN TRIM(COALESCE(p_row."ID План", '')) ~* '^PROBA_[0-9]+$'
        THEN CAST(SUBSTRING(TRIM(p_row."ID План") FROM 7) AS bigint)
        ELSE NULL
    END;
    is_material boolean := false;
BEGIN
    IF new_qty = 0 THEN RETURN; END IF;
    IF new_operator ILIKE '%СИСТЕМА (Корекция%' THEN RETURN; END IF;
    IF new_operator ILIKE '%СИСТЕМА (Бракуван Компонент)%' THEN RETURN; END IF;
    IF new_op ILIKE 'Опаковане%' THEN RETURN; END IF;

    -- Проверка дали детайлът е материал (от Номенклатура или склад)
    SELECT EXISTS (
        SELECT 1 FROM public."Номенклатура"
        WHERE LOWER(TRIM("ID Детайл")) = new_detail AND LOWER(TRIM("Тип")) ILIKE '%материал%'
    ) OR EXISTS (
        SELECT 1 FROM public.sklad
        WHERE LOWER(TRIM("ID Детайл")) = new_detail
    ) INTO is_material;

    -- АКО Е СПАСЕН МАТЕРИАЛ: Връщаме го в Склад Материали (sklad) и НЕ го слагаме в inventory
    IF new_operator ILIKE '%СИСТЕМА (Спасен)%' AND is_material THEN
        PERFORM pg_advisory_xact_lock(hashtext('inv|' || new_detail || '|saved_material'));
        PERFORM public._adjust_sklad_stock(new_detail, -new_qty);

        DELETE FROM public.inventory
        WHERE LOWER(TRIM("ID Детайл")) = new_detail AND LOWER(TRIM("Операция")) IN ('готов продукт', 'готово', 'склад материали');

        RETURN;
    END IF;

    IF new_op ILIKE 'Експедиция%' THEN
        IF NOT is_proba AND new_status IN ('отчетено', 'изпратено') THEN
            PERFORM public._adjust_inventory_stock(p_row."ID Детайл", 'готов продукт', -new_qty, true);
        END IF;
        RETURN;
    END IF;

    -- Намираме номера на текущата, предходната и дали е последна операция (marshruti или custom_routes за нови проби)
    SELECT op_info.current_op_num, op_info.prev_op, op_info.is_last_op
    INTO current_op_num, prev_op, is_last_op
    FROM public._resolve_otchet_op_info(new_detail, new_op, is_proba, p_id) AS op_info;

    IF new_operator NOT ILIKE '%СИСТЕМА%' THEN
        -- СТЪПКА 1: Вадим от предходна операция по маршрут (ако има такава)
        IF prev_op IS NOT NULL THEN
            IF is_proba THEN
                PERFORM public._adjust_probi_inventory_stock(p_id, p_row."ID Детайл", prev_op, -new_qty, true);
            ELSE
                PERFORM public._adjust_inventory_stock(p_row."ID Детайл", prev_op, -new_qty, true);
            END IF;
        END IF;

        -- СТЪПКА 1.5: Вадим децата от БОМ, Номенклатура и probi_components (без двойно изписване)
        FOR child_record IN
            SELECT c.child_id, c.req_qty, c.child_type
            FROM public._get_otchet_child_components(new_detail, current_op_num, prev_op, is_proba, p_id) AS c
        LOOP
            IF child_record.child_type ILIKE '%материал%' THEN
                PERFORM public._adjust_sklad_stock(child_record.child_id, new_qty * child_record.req_qty);
            ELSE
                IF is_proba THEN
                    PERFORM public._adjust_probi_inventory_stock(p_id, child_record.child_id, 'готов продукт', -(new_qty * child_record.req_qty), true);
                ELSE
                    PERFORM public._adjust_inventory_stock(child_record.child_id, 'готов продукт', -(new_qty * child_record.req_qty), true);
                END IF;
            END IF;
        END LOOP;
    END IF;

    -- СТЪПКА 2: Добавяме в текущата операция
    IF new_status = 'отчетено' THEN
        DECLARE
            target_op text := CASE
                WHEN is_last_op OR (new_operator ILIKE '%СИСТЕМА (Спасен)%' AND NOT is_material AND (new_op ILIKE '%склад материали%' OR new_op = 'готов продукт'))
                THEN 'готов продукт'
                ELSE new_op
            END;
        BEGIN
            IF is_proba THEN
                PERFORM public._adjust_probi_inventory_stock(p_id, p_row."ID Детайл", target_op, new_qty, true);
            ELSE
                PERFORM public._adjust_inventory_stock(p_row."ID Детайл", target_op, new_qty, true);
            END IF;
        END;
    END IF;
END;
$$;


CREATE OR REPLACE FUNCTION public._revert_otchet_inventory_effect(p_row public.otcheti)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    old_detail text := LOWER(TRIM(COALESCE(p_row."ID Детайл", '')));
    old_op text := LOWER(TRIM(COALESCE(p_row."Операция", '')));
    old_qty numeric := COALESCE(p_row."Количество", 0);
    old_operator text := COALESCE(p_row."Оператор", '');
    old_status text := LOWER(TRIM(COALESCE(p_row."Статус", '')));
    prev_op text;
    child_record RECORD;
    is_last_op boolean := false;
    current_op_num numeric;
    is_proba boolean := (TRIM(COALESCE(p_row."ID План", '')) ~* '^PROBA_[0-9]+$');
    p_id bigint := CASE
        WHEN TRIM(COALESCE(p_row."ID План", '')) ~* '^PROBA_[0-9]+$'
        THEN CAST(SUBSTRING(TRIM(p_row."ID План") FROM 7) AS bigint)
        ELSE NULL
    END;
    is_material boolean := false;
BEGIN
    IF old_qty = 0 THEN RETURN; END IF;
    IF old_operator ILIKE '%СИСТЕМА (Корекция%' THEN RETURN; END IF;
    IF old_operator ILIKE '%СИСТЕМА (Бракуван Компонент)%' THEN RETURN; END IF;
    IF old_op ILIKE 'Опаковане%' THEN RETURN; END IF;

    SELECT EXISTS (
        SELECT 1 FROM public."Номенклатура"
        WHERE LOWER(TRIM("ID Детайл")) = old_detail AND LOWER(TRIM("Тип")) ILIKE '%материал%'
    ) OR EXISTS (
        SELECT 1 FROM public.sklad
        WHERE LOWER(TRIM("ID Детайл")) = old_detail
    ) INTO is_material;

    -- Ако се изтрие отчет за спасен материал, връщаме изписването в sklad
    IF old_operator ILIKE '%СИСТЕМА (Спасен)%' AND is_material THEN
        PERFORM public._adjust_sklad_stock(old_detail, old_qty);
        RETURN;
    END IF;

    -- Експедиция от massLogisticsAction (Статус 'Изпратено', Операция 'Експедиция', Оператор 'Система (Логистика) ...'):
    -- проверяваме ПРЕДИ всякакво прескачане за 'СИСТЕМА'!
    IF old_op ILIKE 'Експедиция%' THEN
        IF NOT is_proba AND old_status IN ('отчетено', 'изпратено') THEN
            PERFORM public._adjust_inventory_stock(p_row."ID Детайл", 'готов продукт', old_qty, true);
        END IF;
        RETURN;
    END IF;

    SELECT op_info.current_op_num, op_info.prev_op, op_info.is_last_op
    INTO current_op_num, prev_op, is_last_op
    FROM public._resolve_otchet_op_info(old_detail, old_op, is_proba, p_id) AS op_info;

    -- Вадим обратно от текущата операция (работи и за СИСТЕМА (Експедиция) с отрицателно old_qty и СИСТЕМА (Спасен) полуфабрикат)
    IF old_status = 'отчетено' THEN
        DECLARE
            target_op text := CASE
                WHEN is_last_op OR (old_operator ILIKE '%СИСТЕМА (Спасен)%' AND NOT is_material AND (old_op ILIKE '%склад материали%' OR old_op = 'готов продукт'))
                THEN 'готов продукт'
                ELSE old_op
            END;
        BEGIN
            IF is_proba THEN
                PERFORM public._adjust_probi_inventory_stock(p_id, p_row."ID Детайл", target_op, -old_qty, true);
            ELSE
                PERFORM public._adjust_inventory_stock(p_row."ID Детайл", target_op, -old_qty, true);
            END IF;
        END;
    END IF;

    IF old_operator NOT ILIKE '%СИСТЕМА%' THEN
        -- Връщаме в предходната операция
        IF prev_op IS NOT NULL THEN
            IF is_proba THEN
                PERFORM public._adjust_probi_inventory_stock(p_id, p_row."ID Детайл", prev_op, old_qty, true);
            ELSE
                PERFORM public._adjust_inventory_stock(p_row."ID Детайл", prev_op, old_qty, true);
            END IF;
        END IF;

        -- Връщаме децата от БОМ, Номенклатура и probi_components
        FOR child_record IN
            SELECT c.child_id, c.req_qty, c.child_type
            FROM public._get_otchet_child_components(old_detail, current_op_num, prev_op, is_proba, p_id) AS c
        LOOP
            IF child_record.child_type ILIKE '%материал%' THEN
                PERFORM public._adjust_sklad_stock(child_record.child_id, -(old_qty * child_record.req_qty));
            ELSE
                IF is_proba THEN
                    PERFORM public._adjust_probi_inventory_stock(p_id, child_record.child_id, 'готов продукт', old_qty * child_record.req_qty, true);
                ELSE
                    PERFORM public._adjust_inventory_stock(child_record.child_id, 'готов продукт', old_qty * child_record.req_qty, true);
                END IF;
            END IF;
        END LOOP;
    END IF;
END;
$$;


CREATE OR REPLACE FUNCTION public.process_inventory_on_otchet()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    PERFORM public._apply_otchet_inventory_effect(NEW);
    RETURN NEW;
END;
$$;


CREATE OR REPLACE FUNCTION public.process_inventory_on_delete_otchet()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    PERFORM public._revert_otchet_inventory_effect(OLD);
    RETURN OLD;
END;
$$;


CREATE OR REPLACE FUNCTION public.process_inventory_on_update_otchet()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF (
        OLD."ID Детайл" IS DISTINCT FROM NEW."ID Детайл"
        OR OLD."Операция" IS DISTINCT FROM NEW."Операция"
        OR OLD."Количество" IS DISTINCT FROM NEW."Количество"
        OR OLD."Статус" IS DISTINCT FROM NEW."Статус"
        OR OLD."Оператор" IS DISTINCT FROM NEW."Оператор"
        OR OLD."ID План" IS DISTINCT FROM NEW."ID План"
    ) THEN
        PERFORM public._revert_otchet_inventory_effect(OLD);
        PERFORM public._apply_otchet_inventory_effect(NEW);
    END IF;
    RETURN NEW;
END;
$$;


-- Заключване на директния достъп до вътрешните помощни функции (изпълняват се само от тригерите)
REVOKE ALL ON FUNCTION public._resolve_otchet_op_info(text, text, boolean, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._adjust_sklad_stock(text, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._adjust_inventory_stock(text, text, numeric, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._adjust_probi_inventory_stock(bigint, text, text, numeric, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._get_otchet_child_components(text, numeric, text, boolean, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._apply_otchet_inventory_effect(public.otcheti) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._revert_otchet_inventory_effect(public.otcheti) FROM PUBLIC, anon, authenticated;


-- Свързване на тригерите (премахване на всякакви стари или дублирани имена)
DROP TRIGGER IF EXISTS trg_otcheti_insert ON public.otcheti;
DROP TRIGGER IF EXISTS trg_otcheti_delete ON public.otcheti;
DROP TRIGGER IF EXISTS trg_otcheti_update ON public.otcheti;
DROP TRIGGER IF EXISTS trg_inventory_on_otchet ON public.otcheti;
DROP TRIGGER IF EXISTS trg_inventory_on_delete_otchet ON public.otcheti;
DROP TRIGGER IF EXISTS trg_inventory_on_update_otchet ON public.otcheti;
DROP TRIGGER IF EXISTS trg_otcheti_inventory_insert ON public.otcheti;
DROP TRIGGER IF EXISTS trg_otcheti_inventory_delete ON public.otcheti;
DROP TRIGGER IF EXISTS trg_otcheti_inventory_update ON public.otcheti;

CREATE TRIGGER trg_otcheti_inventory_insert
AFTER INSERT ON public.otcheti
FOR EACH ROW EXECUTE FUNCTION public.process_inventory_on_otchet();

CREATE TRIGGER trg_otcheti_inventory_delete
AFTER DELETE ON public.otcheti
FOR EACH ROW EXECUTE FUNCTION public.process_inventory_on_delete_otchet();

CREATE TRIGGER trg_otcheti_inventory_update
AFTER UPDATE ON public.otcheti
FOR EACH ROW EXECUTE FUNCTION public.process_inventory_on_update_otchet();

NOTIFY pgrst, 'reload schema';

