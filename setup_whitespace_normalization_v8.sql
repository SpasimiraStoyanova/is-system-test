-- =========================================================================
-- 🧹 НОРМАЛИЗИРАНЕ НА МНОЖЕСТВЕНИ ИНТЕРВАЛИ В СКЛАД, НОМЕНКЛАТУРА, BOM И ТРИГЕРИТЕ (v8)
-- =========================================================================
-- Изпълнете в Supabase Dashboard -> SQL Editor -> Run (след v6 / v7).
-- Напълно безопасен за многократно изпълнение.
--
-- Какво прави:
--  1. Създава helper функция public._norm_ws(text), която нормализира
--     множествени интервали/табулации до 1 интервал + TRIM + LOWER.
--  2. Обновява тригерните функции _adjust_sklad_stock, _adjust_inventory_stock
--     и _get_otchet_child_components да сравняват ключове чрез _norm_ws(...),
--     за да не се появяват никога повече материали като 'готов продукт' в
--     inventory заради различен брой интервали (напр. Тинол 634 А 31   Ф 1 мм.).
--  3. Уеднаквява множествените интервали до 1 интервал в sklad, Номенклатура,
--     bom и marshruti ("Код на детайла", "Име на операция", "Машина")
--     (с автоматична защита срещу дублиране на ключове).
--  4. Попълва 2 липсващи машини в marshruti (id=1735 '575-60007' Измерване и
--     id=1387 'DC25-4FS(18)#' Зареждане -> 'Монтаж 2').
-- =========================================================================

-- -------------------------------------------------------------------------
-- 1. Helper: нормализиране на whitespace за сравнения
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._norm_ws(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
    SELECT LOWER(TRIM(regexp_replace(COALESCE(p_text, ''), '\s+', ' ', 'g')));
$$;

-- -------------------------------------------------------------------------
-- 2. Обновяване на тригерните helper функции да ползват _norm_ws(...)
-- -------------------------------------------------------------------------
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
    v_key text := public._norm_ws(p_part_id);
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
    WHERE public._norm_ws("ID Детайл") = v_key;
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
    v_part_key text := public._norm_ws(p_raw_part);
    v_op_key text := public._norm_ws(p_op);
    v_raw_part text := COALESCE(NULLIF(TRIM(regexp_replace(COALESCE(p_raw_part, ''), '\s+', ' ', 'g')), ''), v_part_key);
    v_raw_op text := COALESCE(NULLIF(TRIM(regexp_replace(COALESCE(p_op, ''), '\s+', ' ', 'g')), ''), v_op_key);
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
    WHERE public._norm_ws("ID Детайл") = v_part_key
      AND public._norm_ws("Операция") = v_op_key;

    IF NOT FOUND AND p_insert_if_missing THEN
        INSERT INTO public.inventory ("ID Детайл", "Операция", "Количество")
        VALUES (v_raw_part, v_raw_op, p_delta);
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
    WITH params AS (
        SELECT public._norm_ws(p_detail) AS detail_key
    ),
    bom_parsed AS (
        SELECT
            public._norm_ws(b."ID Компонент") AS child_id,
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
                        WHERE public._norm_ws(sk."ID Детайл") = public._norm_ws(b."ID Компонент")
                    ) THEN 'материал'
                    ELSE ''
                END
            ) AS child_type
        FROM public.bom b
        CROSS JOIN params p
        LEFT JOIN LATERAL (
            SELECT n0."Тип"
            FROM public."Номенклатура" n0
            WHERE public._norm_ws(n0."ID Детайл") = public._norm_ws(b."ID Компонент")
            LIMIT 1
        ) n ON true
        WHERE public._norm_ws(b."ID Родител") = p.detail_key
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
            public._norm_ws(n."ID Родител") AS child_id,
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
                        WHERE public._norm_ws(sk."ID Детайл") = public._norm_ws(n."ID Родител")
                    ) THEN 'материал'
                    ELSE ''
                END
            ) AS child_type
        FROM public."Номенклатура" n
        CROSS JOIN params p
        LEFT JOIN LATERAL (
            SELECT pn."Тип"
            FROM public."Номенклатура" pn
            WHERE public._norm_ws(pn."ID Детайл") = public._norm_ws(n."ID Родител")
            LIMIT 1
        ) parent_nom ON true
        WHERE public._norm_ws(n."ID Детайл") = p.detail_key
          AND n."ID Родител" IS NOT NULL
          AND TRIM(n."ID Родител") != ''
          AND p_prev_op IS NULL
          AND NOT EXISTS (
              SELECT 1 FROM bom_children bc WHERE bc.child_id = public._norm_ws(n."ID Родител")
          )
    ),
    proba_children AS (
        SELECT
            public._norm_ws(pc.part_code) AS child_id,
            COALESCE(pc.qty_per_unit, 1) AS req_qty,
            CASE
                WHEN pc.is_new THEN ''
                ELSE COALESCE(
                    NULLIF(LOWER(TRIM(cn."Тип")), ''),
                    CASE
                        WHEN EXISTS (
                            SELECT 1 FROM public.sklad sk
                            WHERE public._norm_ws(sk."ID Детайл") = public._norm_ws(pc.part_code)
                        ) THEN 'материал'
                        ELSE ''
                    END
                )
            END AS child_type
        FROM public.probi_components pc
        CROSS JOIN params p
        LEFT JOIN LATERAL (
            SELECT cn0."Тип"
            FROM public."Номенклатура" cn0
            WHERE public._norm_ws(cn0."ID Детайл") = public._norm_ws(pc.part_code)
            LIMIT 1
        ) cn ON true
        WHERE p_is_proba
          AND p_proba_id IS NOT NULL
          AND p_prev_op IS NULL
          AND pc.proba_id = p_proba_id
          AND public._norm_ws(pc.parent_part_code) = p.detail_key
          AND TRIM(COALESCE(pc.part_code, '')) != ''
          AND NOT EXISTS (
              SELECT 1 FROM bom_parsed bp WHERE bp.child_id = public._norm_ws(pc.part_code)
          )
          AND NOT EXISTS (
              SELECT 1 FROM nom_children nc WHERE nc.child_id = public._norm_ws(pc.part_code)
          )
    ),
    proba_material AS (
        SELECT
            public._norm_ws(pc.material_code) AS child_id,
            COALESCE(pc.material_norm, 1) AS req_qty,
            'материал'::text AS child_type
        FROM public.probi_components pc
        CROSS JOIN params p
        WHERE p_is_proba
          AND p_proba_id IS NOT NULL
          AND p_prev_op IS NULL
          AND pc.proba_id = p_proba_id
          AND public._norm_ws(pc.part_code) = p.detail_key
          AND pc.material_code IS NOT NULL
          AND TRIM(pc.material_code) != ''
          AND NOT EXISTS (
              SELECT 1 FROM bom_parsed bp WHERE bp.child_id = public._norm_ws(pc.material_code)
          )
          AND NOT EXISTS (
              SELECT 1 FROM nom_children
          )
          AND NOT EXISTS (
              SELECT 1 FROM proba_children prc WHERE prc.child_id = public._norm_ws(pc.material_code)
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

REVOKE ALL ON FUNCTION public._norm_ws(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._adjust_sklad_stock(text, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._adjust_inventory_stock(text, text, numeric, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._get_otchet_child_components(text, numeric, text, boolean, bigint) FROM PUBLIC, anon, authenticated;

-- -------------------------------------------------------------------------
-- 3. Безопасно уеднаквяване на множествени интервали (2+ -> 1) в данните
-- -------------------------------------------------------------------------
DO $$
DECLARE
    v_sk_upd integer := 0;
    v_nom_upd integer := 0;
    v_bom_upd integer := 0;
    v_mar_ws_upd integer := 0;
    v_mar_code_upd integer := 0;
    v_mar_mach_upd integer := 0;
BEGIN
    -- sklad."ID Детайл" (пропускаме ако вече съществува запис с нормализираното име)
    UPDATE public.sklad s
    SET "ID Детайл" = TRIM(regexp_replace(s."ID Детайл", '\s+', ' ', 'g'))
    WHERE s."ID Детайл" IS NOT NULL
      AND s."ID Детайл" <> TRIM(regexp_replace(s."ID Детайл", '\s+', ' ', 'g'))
      AND NOT EXISTS (
          SELECT 1 FROM public.sklad s2
          WHERE LOWER(s2."ID Детайл") = LOWER(TRIM(regexp_replace(s."ID Детайл", '\s+', ' ', 'g')))
      );
    GET DIAGNOSTICS v_sk_upd = ROW_COUNT;

    -- Номенклатура."ID Детайл" и "ID Родител"
    UPDATE public."Номенклатура" n
    SET "ID Детайл" = TRIM(regexp_replace(n."ID Детайл", '\s+', ' ', 'g'))
    WHERE n."ID Детайл" IS NOT NULL
      AND n."ID Детайл" <> TRIM(regexp_replace(n."ID Детайл", '\s+', ' ', 'g'))
      AND NOT EXISTS (
          SELECT 1 FROM public."Номенклатура" n2
          WHERE n2.id <> n.id
            AND LOWER(n2."ID Детайл") = LOWER(TRIM(regexp_replace(n."ID Детайл", '\s+', ' ', 'g')))
      );
    GET DIAGNOSTICS v_nom_upd = ROW_COUNT;

    UPDATE public."Номенклатура"
    SET "ID Родител" = TRIM(regexp_replace("ID Родител", '\s+', ' ', 'g'))
    WHERE "ID Родител" IS NOT NULL
      AND "ID Родител" <> TRIM(regexp_replace("ID Родител", '\s+', ' ', 'g'));

    -- bom."ID Родител" и "ID Компонент"
    UPDATE public.bom
    SET "ID Родител" = TRIM(regexp_replace("ID Родител", '\s+', ' ', 'g')),
        "ID Компонент" = TRIM(regexp_replace("ID Компонент", '\s+', ' ', 'g'))
    WHERE ("ID Родител" IS NOT NULL AND "ID Родител" <> TRIM(regexp_replace("ID Родител", '\s+', ' ', 'g')))
       OR ("ID Компонент" IS NOT NULL AND "ID Компонент" <> TRIM(regexp_replace("ID Компонент", '\s+', ' ', 'g')));
    GET DIAGNOSTICS v_bom_upd = ROW_COUNT;

    -- marshruti."Име на операция" и "Машина" (TRIM + единични интервали)
    UPDATE public.marshruti m
    SET "Име на операция" = CASE
            WHEN m."Име на операция" IS NOT NULL
            THEN TRIM(regexp_replace(m."Име на операция", '\s+', ' ', 'g'))
            ELSE m."Име на операция"
        END,
        "Машина" = CASE
            WHEN m."Машина" IS NOT NULL
            THEN TRIM(regexp_replace(m."Машина", '\s+', ' ', 'g'))
            ELSE m."Машина"
        END
    WHERE (m."Име на операция" IS NOT NULL AND m."Име на операция" <> TRIM(regexp_replace(m."Име на операция", '\s+', ' ', 'g')))
       OR (m."Машина" IS NOT NULL AND m."Машина" <> TRIM(regexp_replace(m."Машина", '\s+', ' ', 'g')));
    GET DIAGNOSTICS v_mar_ws_upd = ROW_COUNT;

    -- marshruti."Код на детайла" (пропускаме ако вече има ред със същия нормализиран код и операция)
    UPDATE public.marshruti m
    SET "Код на детайла" = TRIM(regexp_replace(m."Код на детайла", '\s+', ' ', 'g'))
    WHERE m."Код на детайла" IS NOT NULL
      AND m."Код на детайла" <> TRIM(regexp_replace(m."Код на детайла", '\s+', ' ', 'g'))
      AND NOT EXISTS (
          SELECT 1 FROM public.marshruti m2
          WHERE m2.id <> m.id
            AND LOWER(m2."Код на детайла") = LOWER(TRIM(regexp_replace(m."Код на детайла", '\s+', ' ', 'g')))
            AND COALESCE(m2."№ Операция", -1) = COALESCE(m."№ Операция", -1)
      );
    GET DIAGNOSTICS v_mar_code_upd = ROW_COUNT;

    -- Попълване на 2 липсващи машини (потвърдено от всички аналогични 575-6* и DC25-4FS* маршрути)
    UPDATE public.marshruti
    SET "Машина" = 'Монтаж 2'
    WHERE (
            (id = 1735 AND "Код на детайла" = '575-60007' AND "№ Операция" = 20)
         OR (id = 1387 AND "Код на детайла" = 'DC25-4FS(18)#' AND "№ Операция" = 10)
          )
      AND TRIM(COALESCE("Машина", '')) = '';
    GET DIAGNOSTICS v_mar_mach_upd = ROW_COUNT;

    RAISE NOTICE 'Нормализирани интервали: sklad=%, Номенклатура=%, bom=%, marshruti(op/mach)=%, marshruti(code)=%, попълнени машини=%',
        v_sk_upd, v_nom_upd, v_bom_upd, v_mar_ws_upd, v_mar_code_upd, v_mar_mach_upd;
END $$;

NOTIFY pgrst, 'reload schema';
