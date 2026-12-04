-- ==============================================================================
-- ПЪЛЕН ПАКЕТ ЗА ПОПРАВКА НА ТРИГЕРИТЕ ВЪРХУ PUBLIC.OTCHETI (INSERT / UPDATE / DELETE)
-- 1. Запазва автоматичното връщане на спасени материали в sklad (без дублиране от клиента)
-- 2. Поправя изтриването на системни редове ("Експедиция", "СИСТЕМА (Експедиция)", "СИСТЕМА (Спасен)" полуфабрикати) и probi_components
-- 3. Добавя липсващия AFTER UPDATE тригер при редакция на отчети в Админ панела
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
            WHERE op_name != ''
              AND op_num < current_op_num
            ORDER BY op_num DESC NULLS LAST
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
                WHERE op_num > current_op_num
            ) INTO is_last_op;
        ELSE
            prev_op := NULL;
            is_last_op := false;
        END IF;

        RETURN;
    END IF;

    -- Стандартни маршрути от public.marshruti
    SELECT CAST(NULLIF(CAST("№ Операция" AS text), '') AS numeric) INTO current_op_num
    FROM public.marshruti
    WHERE LOWER(TRIM("Код на детайла")) = p_detail AND LOWER(TRIM("Име на операция")) = p_op
    ORDER BY CAST(NULLIF(CAST("№ Операция" AS text), '') AS numeric) DESC
    LIMIT 1;

    IF current_op_num IS NOT NULL THEN
        SELECT LOWER(TRIM("Име на операция")) INTO prev_op
        FROM public.marshruti
        WHERE LOWER(TRIM("Код на детайла")) = p_detail
          AND CAST(NULLIF(CAST("№ Операция" AS text), '') AS numeric) < current_op_num
        ORDER BY CAST(NULLIF(CAST("№ Операция" AS text), '') AS numeric) DESC
        LIMIT 1;

        SELECT NOT EXISTS (
            SELECT 1 FROM public.marshruti
            WHERE LOWER(TRIM("Код на детайла")) = p_detail
              AND CAST(NULLIF(CAST("№ Операция" AS text), '') AS numeric) > current_op_num
        ) INTO is_last_op;
    ELSE
        prev_op := NULL;
        is_last_op := false;
    END IF;
END;
$$;


CREATE OR REPLACE FUNCTION public._apply_otchet_inventory_effect(p_row public.otcheti)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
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
    is_proba boolean := (COALESCE(p_row."ID План", '') ILIKE 'PROBA_%');
    p_id bigint := CASE
        WHEN is_proba AND SUBSTRING(p_row."ID План" FROM 7) ~ '^[0-9]+$'
        THEN CAST(SUBSTRING(p_row."ID План" FROM 7) AS bigint)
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
        UPDATE public.sklad
        SET "Изразходено" = CAST(GREATEST(0, CAST(COALESCE(NULLIF(CAST("Изразходено" AS text), ''), '0') AS numeric) - new_qty) AS text),
            "Остатък" = COALESCE("Остатък", 0) + new_qty
        WHERE LOWER(TRIM("ID Детайл")) = new_detail;

        DELETE FROM public.inventory
        WHERE LOWER(TRIM("ID Детайл")) = new_detail AND LOWER(TRIM("Операция")) IN ('готов продукт', 'готово', 'склад материали');

        RETURN;
    END IF;

    IF new_op ILIKE 'Експедиция%' THEN
        IF NOT is_proba AND new_status IN ('отчетено', 'изпратено') THEN
            UPDATE public.inventory
            SET "Количество" = GREATEST(0, COALESCE("Количество"::text, '0')::numeric - new_qty)
            WHERE LOWER(TRIM("ID Детайл")) = new_detail AND LOWER(TRIM("Операция")) = 'готов продукт';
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
                UPDATE public.probi_inventory
                SET quantity = quantity - new_qty, updated_at = now()
                WHERE proba_id = p_id AND LOWER(TRIM(part_code)) = new_detail AND LOWER(TRIM(operation)) = prev_op;

                IF NOT FOUND THEN
                    INSERT INTO public.probi_inventory (proba_id, part_code, operation, quantity)
                    VALUES (p_id, p_row."ID Детайл", prev_op, -new_qty);
                END IF;
            ELSE
                UPDATE public.inventory
                SET "Количество" = COALESCE("Количество"::text, '0')::numeric - new_qty
                WHERE LOWER(TRIM("ID Детайл")) = new_detail AND LOWER(TRIM("Операция")) = prev_op;

                IF NOT FOUND THEN
                    INSERT INTO public.inventory ("ID Детайл", "Операция", "Количество")
                    VALUES (p_row."ID Детайл", prev_op, -new_qty);
                END IF;
            END IF;
        END IF;

        -- СТЪПКА 1.5: Вадим децата от БОМ (или Номенклатура) за тази операция (или за 1-ва операция)
        FOR child_record IN
            WITH bom_children AS (
                SELECT LOWER(TRIM(b."ID Компонент")) AS child_id,
                       COALESCE(b."Количество", 1) AS req_qty,
                       COALESCE(LOWER(TRIM(n."Тип")), '') AS child_type
                FROM public.bom b
                LEFT JOIN public."Номенклатура" n ON LOWER(TRIM(n."ID Детайл")) = LOWER(TRIM(b."ID Компонент"))
                WHERE LOWER(TRIM(b."ID Родител")) = new_detail
                  AND (
                      (current_op_num IS NOT NULL AND CAST(NULLIF(CAST(b."Влага се на Оп. №" AS text), '') AS numeric) = current_op_num)
                      OR
                      (COALESCE(CAST(NULLIF(CAST(b."Влага се на Оп. №" AS text), '') AS numeric), 0) = 0 AND prev_op IS NULL)
                  )
            ),
            nom_children AS (
                SELECT LOWER(TRIM("ID Родител")) AS child_id,
                       COALESCE(CAST(NULLIF(CAST("Разходна норма" AS text), '') AS numeric), 1) AS req_qty,
                       'материал' AS child_type
                FROM public."Номенклатура"
                WHERE LOWER(TRIM("ID Детайл")) = new_detail
                  AND "ID Родител" IS NOT NULL AND TRIM("ID Родител") != ''
                  AND prev_op IS NULL
            )
            SELECT * FROM bom_children
            UNION ALL
            SELECT * FROM nom_children WHERE child_id NOT IN (SELECT child_id FROM bom_children)
        LOOP
            IF child_record.child_type ILIKE '%материал%' THEN
                UPDATE public.sklad
                SET "Изразходено" = CAST(CAST(COALESCE(NULLIF(CAST("Изразходено" AS text), ''), '0') AS numeric) + (new_qty * child_record.req_qty) AS text),
                    "Остатък" = GREATEST(0, COALESCE("Остатък", 0) - (new_qty * child_record.req_qty))
                WHERE LOWER(TRIM("ID Детайл")) = child_record.child_id;
            ELSE
                IF is_proba THEN
                    UPDATE public.probi_inventory
                    SET quantity = quantity - (new_qty * child_record.req_qty), updated_at = now()
                    WHERE proba_id = p_id AND LOWER(TRIM(part_code)) = child_record.child_id AND LOWER(TRIM(operation)) = 'готов продукт';

                    IF NOT FOUND THEN
                        INSERT INTO public.probi_inventory (proba_id, part_code, operation, quantity)
                        VALUES (p_id, child_record.child_id, 'готов продукт', -(new_qty * child_record.req_qty));
                    END IF;
                ELSE
                    UPDATE public.inventory
                    SET "Количество" = COALESCE("Количество"::text, '0')::numeric - (new_qty * child_record.req_qty)
                    WHERE LOWER(TRIM("ID Детайл")) = child_record.child_id AND LOWER(TRIM("Операция")) = 'готов продукт';

                    IF NOT FOUND THEN
                        INSERT INTO public.inventory ("ID Детайл", "Операция", "Количество")
                        VALUES (child_record.child_id, 'готов продукт', -(new_qty * child_record.req_qty));
                    END IF;
                END IF;
            END IF;
        END LOOP;

        -- Специална обработка за Проби (нови пробни компоненти от probi_components)
        IF is_proba THEN
            DECLARE
                p_mat text;
                p_norm numeric;
            BEGIN
                IF prev_op IS NULL THEN
                    SELECT LOWER(TRIM(material_code)), COALESCE(material_norm, 1) INTO p_mat, p_norm
                    FROM public.probi_components
                    WHERE proba_id = p_id AND LOWER(TRIM(part_code)) = new_detail AND material_code IS NOT NULL AND TRIM(material_code) != ''
                    LIMIT 1;

                    IF p_mat IS NOT NULL AND p_mat != '' THEN
                        UPDATE public.sklad
                        SET "Изразходено" = CAST(CAST(COALESCE(NULLIF(CAST("Изразходено" AS text), ''), '0') AS numeric) + (new_qty * p_norm) AS text),
                            "Остатък" = GREATEST(0, COALESCE("Остатък", 0) - (new_qty * p_norm))
                        WHERE LOWER(TRIM("ID Детайл")) = p_mat;
                    END IF;
                END IF;
            END;

            FOR child_record IN
                SELECT LOWER(TRIM(part_code)) AS child_id,
                       COALESCE(qty_per_unit, 1) AS req_qty
                FROM public.probi_components
                WHERE proba_id = p_id AND LOWER(TRIM(parent_part_code)) = new_detail AND prev_op IS NULL
            LOOP
                UPDATE public.probi_inventory
                SET quantity = quantity - (new_qty * child_record.req_qty), updated_at = now()
                WHERE proba_id = p_id AND LOWER(TRIM(part_code)) = child_record.child_id AND LOWER(TRIM(operation)) = 'готов продукт';

                IF NOT FOUND THEN
                    INSERT INTO public.probi_inventory (proba_id, part_code, operation, quantity)
                    VALUES (p_id, child_record.child_id, 'готов продукт', -(new_qty * child_record.req_qty));
                END IF;
            END LOOP;
        END IF;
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
                UPDATE public.probi_inventory
                SET quantity = quantity + new_qty, updated_at = now()
                WHERE proba_id = p_id AND LOWER(TRIM(part_code)) = new_detail AND LOWER(TRIM(operation)) = target_op;

                IF NOT FOUND THEN
                    INSERT INTO public.probi_inventory (proba_id, part_code, operation, quantity)
                    VALUES (p_id, p_row."ID Детайл", target_op, new_qty);
                END IF;
            ELSE
                UPDATE public.inventory
                SET "Количество" = COALESCE("Количество"::text, '0')::numeric + new_qty
                WHERE LOWER(TRIM("ID Детайл")) = new_detail AND LOWER(TRIM("Операция")) = target_op;

                IF NOT FOUND THEN
                    INSERT INTO public.inventory ("ID Детайл", "Операция", "Количество")
                    VALUES (p_row."ID Детайл", target_op, new_qty);
                END IF;
            END IF;
        END;
    END IF;
END;
$$;


CREATE OR REPLACE FUNCTION public._revert_otchet_inventory_effect(p_row public.otcheti)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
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
    is_proba boolean := (COALESCE(p_row."ID План", '') ILIKE 'PROBA_%');
    p_id bigint := CASE
        WHEN is_proba AND SUBSTRING(p_row."ID План" FROM 7) ~ '^[0-9]+$'
        THEN CAST(SUBSTRING(p_row."ID План" FROM 7) AS bigint)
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
        UPDATE public.sklad
        SET "Изразходено" = CAST(CAST(COALESCE(NULLIF(CAST("Изразходено" AS text), ''), '0') AS numeric) + old_qty AS text),
            "Остатък" = GREATEST(0, COALESCE("Остатък", 0) - old_qty)
        WHERE LOWER(TRIM("ID Детайл")) = old_detail;
        RETURN;
    END IF;

    -- Експедиция от massLogisticsAction (Статус 'Изпратено', Операция 'Експедиция', Оператор 'Система (Логистика) ...'):
    -- проверяваме ПРЕДИ всякакво прескачане за 'СИСТЕМА'!
    IF old_op ILIKE 'Експедиция%' THEN
        IF NOT is_proba AND old_status IN ('отчетено', 'изпратено') THEN
            UPDATE public.inventory
            SET "Количество" = COALESCE("Количество"::text, '0')::numeric + old_qty
            WHERE LOWER(TRIM("ID Детайл")) = old_detail AND LOWER(TRIM("Операция")) = 'готов продукт';

            IF NOT FOUND THEN
                INSERT INTO public.inventory ("ID Детайл", "Операция", "Количество")
                VALUES (p_row."ID Детайл", 'готов продукт', old_qty);
            END IF;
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
                UPDATE public.probi_inventory
                SET quantity = quantity - old_qty, updated_at = now()
                WHERE proba_id = p_id AND LOWER(TRIM(part_code)) = old_detail AND LOWER(TRIM(operation)) = target_op;
            ELSE
                UPDATE public.inventory
                SET "Количество" = COALESCE("Количество"::text, '0')::numeric - old_qty
                WHERE LOWER(TRIM("ID Детайл")) = old_detail AND LOWER(TRIM("Операция")) = target_op;
            END IF;
        END;
    END IF;

    IF old_operator NOT ILIKE '%СИСТЕМА%' THEN
        -- Връщаме в предходната операция
        IF prev_op IS NOT NULL THEN
            IF is_proba THEN
                UPDATE public.probi_inventory
                SET quantity = quantity + old_qty, updated_at = now()
                WHERE proba_id = p_id AND LOWER(TRIM(part_code)) = old_detail AND LOWER(TRIM(operation)) = prev_op;

                IF NOT FOUND THEN
                    INSERT INTO public.probi_inventory (proba_id, part_code, operation, quantity)
                    VALUES (p_id, p_row."ID Детайл", prev_op, old_qty);
                END IF;
            ELSE
                UPDATE public.inventory
                SET "Количество" = COALESCE("Количество"::text, '0')::numeric + old_qty
                WHERE LOWER(TRIM("ID Детайл")) = old_detail AND LOWER(TRIM("Операция")) = prev_op;

                IF NOT FOUND THEN
                    INSERT INTO public.inventory ("ID Детайл", "Операция", "Количество")
                    VALUES (p_row."ID Детайл", prev_op, old_qty);
                END IF;
            END IF;
        END IF;

        -- Връщаме децата от БОМ / Номенклатура
        FOR child_record IN
            WITH bom_children AS (
                SELECT LOWER(TRIM(b."ID Компонент")) AS child_id,
                       COALESCE(b."Количество", 1) AS req_qty,
                       COALESCE(LOWER(TRIM(n."Тип")), '') AS child_type
                FROM public.bom b
                LEFT JOIN public."Номенклатура" n ON LOWER(TRIM(n."ID Детайл")) = LOWER(TRIM(b."ID Компонент"))
                WHERE LOWER(TRIM(b."ID Родител")) = old_detail
                  AND (
                      (current_op_num IS NOT NULL AND CAST(NULLIF(CAST(b."Влага се на Оп. №" AS text), '') AS numeric) = current_op_num)
                      OR
                      (COALESCE(CAST(NULLIF(CAST(b."Влага се на Оп. №" AS text), '') AS numeric), 0) = 0 AND prev_op IS NULL)
                  )
            ),
            nom_children AS (
                SELECT LOWER(TRIM("ID Родител")) AS child_id,
                       COALESCE(CAST(NULLIF(CAST("Разходна норма" AS text), '') AS numeric), 1) AS req_qty,
                       'материал' AS child_type
                FROM public."Номенклатура"
                WHERE LOWER(TRIM("ID Детайл")) = old_detail
                  AND "ID Родител" IS NOT NULL AND TRIM("ID Родител") != ''
                  AND prev_op IS NULL
            )
            SELECT * FROM bom_children
            UNION ALL
            SELECT * FROM nom_children WHERE child_id NOT IN (SELECT child_id FROM bom_children)
        LOOP
            IF child_record.child_type ILIKE '%материал%' THEN
                UPDATE public.sklad
                SET "Изразходено" = CAST(GREATEST(0, CAST(COALESCE(NULLIF(CAST("Изразходено" AS text), ''), '0') AS numeric) - (old_qty * child_record.req_qty)) AS text),
                    "Остатък" = COALESCE("Остатък", 0) + (old_qty * child_record.req_qty)
                WHERE LOWER(TRIM("ID Детайл")) = child_record.child_id;
            ELSE
                IF is_proba THEN
                    UPDATE public.probi_inventory
                    SET quantity = quantity + (old_qty * child_record.req_qty), updated_at = now()
                    WHERE proba_id = p_id AND LOWER(TRIM(part_code)) = child_record.child_id AND LOWER(TRIM(operation)) = 'готов продукт';
                ELSE
                    UPDATE public.inventory
                    SET "Количество" = COALESCE("Количество"::text, '0')::numeric + (old_qty * child_record.req_qty)
                    WHERE LOWER(TRIM("ID Детайл")) = child_record.child_id AND LOWER(TRIM("Операция")) = 'готов продукт';
                END IF;
            END IF;
        END LOOP;

        -- Връщаме probi_components при изтриване на отчет по проба
        IF is_proba THEN
            DECLARE
                p_mat text;
                p_norm numeric;
            BEGIN
                IF prev_op IS NULL THEN
                    SELECT LOWER(TRIM(material_code)), COALESCE(material_norm, 1) INTO p_mat, p_norm
                    FROM public.probi_components
                    WHERE proba_id = p_id AND LOWER(TRIM(part_code)) = old_detail AND material_code IS NOT NULL AND TRIM(material_code) != ''
                    LIMIT 1;

                    IF p_mat IS NOT NULL AND p_mat != '' THEN
                        UPDATE public.sklad
                        SET "Изразходено" = CAST(GREATEST(0, CAST(COALESCE(NULLIF(CAST("Изразходено" AS text), ''), '0') AS numeric) - (old_qty * p_norm)) AS text),
                            "Остатък" = COALESCE("Остатък", 0) + (old_qty * p_norm)
                        WHERE LOWER(TRIM("ID Детайл")) = p_mat;
                    END IF;
                END IF;
            END;

            FOR child_record IN
                SELECT LOWER(TRIM(part_code)) AS child_id,
                       COALESCE(qty_per_unit, 1) AS req_qty
                FROM public.probi_components
                WHERE proba_id = p_id AND LOWER(TRIM(parent_part_code)) = old_detail AND prev_op IS NULL
            LOOP
                UPDATE public.probi_inventory
                SET quantity = quantity + (old_qty * child_record.req_qty), updated_at = now()
                WHERE proba_id = p_id AND LOWER(TRIM(part_code)) = child_record.child_id AND LOWER(TRIM(operation)) = 'готов продукт';
            END LOOP;
        END IF;
    END IF;
END;
$$;


CREATE OR REPLACE FUNCTION public.process_inventory_on_otchet()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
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


-- Свързване на тригерите
DROP TRIGGER IF EXISTS trg_otcheti_insert ON public.otcheti;
DROP TRIGGER IF EXISTS trg_otcheti_delete ON public.otcheti;
DROP TRIGGER IF EXISTS trg_otcheti_update ON public.otcheti;
DROP TRIGGER IF EXISTS trg_inventory_on_delete_otchet ON public.otcheti;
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

