DO $$ BEGIN RAISE EXCEPTION 'DEPRECATED: setup_critical_security_hardening.sql е остарял и би отворил admin_roles USING (true)! Ползвайте setup_security_hardening_v2.sql + setup_audit_fixes_v3.sql.'; END $$;

-- =========================================================================
-- 🛡️ КРИТИЧНО ЗАТЯГАНЕ НА RLS И VIEWER ЗАЩИТАТА (ADMIN & STORAGE)
-- =========================================================================
-- Изпълнете този скрипт в Supabase Dashboard -> SQL Editor -> Run.
-- Скриптът е безопасен за многократно пускане (идемпотентен) и:
-- 1. Спира anon достъпа до административните таблици, които вече изискват
--    вход (accounting, planner_bobini, plan_snapshots, plan_archives,
--    porachki_materiali, inventory_checks), като оставя пълен достъп за
--    логнати админи и достъп САМО ЗА ЧЕТЕНЕ за роля Viewer.
-- 2. Спира anon записите/триенето в task_priorities (терминалите само четат).
-- 3. Потвърждава, че Viewer има SELECT върху всички таблици (вкл. заплати
--    и бонус правила), но няма INSERT / UPDATE / DELETE никъде в public и storage.
-- 4. Подсигурява частната кофа 'dosieta' (без anon достъп) и публичната
--    'workshop-photos' (за 3S и поддръжка).
-- =========================================================================

-- -------------------------------------------------------------------------
-- 1. Уверяваме се, че is_admin_viewer() съществува
-- -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_roles (
    email text PRIMARY KEY,
    role text NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin', 'viewer')),
    notes text,
    created_at timestamp with time zone DEFAULT now()
);

ALTER TABLE public.admin_roles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow authenticated read admin_roles" ON public.admin_roles;
CREATE POLICY "Allow authenticated read admin_roles"
ON public.admin_roles FOR SELECT TO authenticated
USING (true);

REVOKE ALL ON public.admin_roles FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.admin_roles FROM authenticated;
GRANT SELECT ON public.admin_roles TO authenticated;

CREATE OR REPLACE FUNCTION public.is_admin_viewer()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.admin_roles ar
        WHERE LOWER(TRIM(ar.email)) = LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')))
          AND ar.role = 'viewer'
    )
    OR LOWER(TRIM(COALESCE(auth.jwt() -> 'app_metadata' ->> 'role', ''))) = 'viewer';
$$;

REVOKE ALL ON FUNCTION public.is_admin_viewer() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin_viewer() TO authenticated;

-- -------------------------------------------------------------------------
-- 2. Заключване на чисто административни таблици (без anon достъп)
-- -------------------------------------------------------------------------
DO $$
DECLARE
    t text;
    pol record;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'acc_nomenklatura',
        'acc_data',
        'acc_plan',
        'acc_materials',
        'acc_invoices_archive',
        'planner_bobini',
        'plan_snapshots',
        'plan_archives',
        'porachki_materiali',
        'inventory_checks'
    ]
    LOOP
        IF EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = t
        ) THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);

            -- Премахваме всички стари отворени/anon политики на тези таблици
            FOR pol IN
                SELECT policyname FROM pg_policies
                WHERE schemaname = 'public' AND tablename = t
            LOOP
                EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, t);
            END LOOP;

            EXECUTE format('REVOKE ALL ON public.%I FROM anon, public', t);
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);

            EXECUTE format(
                'CREATE POLICY "Auth select only" ON public.%I FOR SELECT TO authenticated USING (true)',
                t
            );
            EXECUTE format(
                'CREATE POLICY "Admin insert only" ON public.%I FOR INSERT TO authenticated WITH CHECK (NOT public.is_admin_viewer())',
                t
            );
            EXECUTE format(
                'CREATE POLICY "Admin update only" ON public.%I FOR UPDATE TO authenticated USING (NOT public.is_admin_viewer()) WITH CHECK (NOT public.is_admin_viewer())',
                t
            );
            EXECUTE format(
                'CREATE POLICY "Admin delete only" ON public.%I FOR DELETE TO authenticated USING (NOT public.is_admin_viewer())',
                t
            );
        END IF;
    END LOOP;
END;
$$;

-- -------------------------------------------------------------------------
-- 3. task_priorities: терминалите (anon) само ЧЕТАТ; промени само за админ
-- -------------------------------------------------------------------------
DO $$
DECLARE
    pol record;
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'task_priorities'
    ) THEN
        ALTER TABLE public.task_priorities ENABLE ROW LEVEL SECURITY;
        FOR pol IN
            SELECT policyname FROM pg_policies
            WHERE schemaname = 'public' AND tablename = 'task_priorities'
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.task_priorities', pol.policyname);
        END LOOP;

        REVOKE ALL ON public.task_priorities FROM anon, public;
        GRANT SELECT ON public.task_priorities TO anon;
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.task_priorities TO authenticated;

        CREATE POLICY "Task priorities select all"
        ON public.task_priorities FOR SELECT TO anon, authenticated
        USING (true);

        CREATE POLICY "Task priorities admin insert"
        ON public.task_priorities FOR INSERT TO authenticated
        WITH CHECK (NOT public.is_admin_viewer());

        CREATE POLICY "Task priorities admin update"
        ON public.task_priorities FOR UPDATE TO authenticated
        USING (NOT public.is_admin_viewer())
        WITH CHECK (NOT public.is_admin_viewer());

        CREATE POLICY "Task priorities admin delete"
        ON public.task_priorities FOR DELETE TO authenticated
        USING (NOT public.is_admin_viewer());
    END IF;
END;
$$;

-- -------------------------------------------------------------------------
-- 4. Пълна Viewer защита (само за четене) върху ВСИЧКИ таблици в public
--    и отключено четене (SELECT) за Viewer на ведомости/бонус правила
-- -------------------------------------------------------------------------
DO $$
DECLARE
    tbl record;
BEGIN
    FOR tbl IN
        SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')
          AND c.relname NOT IN ('admin_roles', 'admin_secrets', 'worker_pin_attempts')
    LOOP
        IF NOT tbl.rls_enabled THEN
            EXECUTE format('DROP POLICY IF EXISTS "Allow default access" ON public.%I', tbl.table_name);
            EXECUTE format(
                'CREATE POLICY "Allow default access" ON public.%I FOR ALL TO anon, authenticated USING (true) WITH CHECK (true)',
                tbl.table_name
            );
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl.table_name);
        END IF;

        EXECUTE format('DROP POLICY IF EXISTS "Restrict viewer insert" ON public.%I', tbl.table_name);
        EXECUTE format(
            'CREATE POLICY "Restrict viewer insert" ON public.%I AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (NOT public.is_admin_viewer())',
            tbl.table_name
        );

        EXECUTE format('DROP POLICY IF EXISTS "Restrict viewer update" ON public.%I', tbl.table_name);
        EXECUTE format(
            'CREATE POLICY "Restrict viewer update" ON public.%I AS RESTRICTIVE FOR UPDATE TO authenticated USING (NOT public.is_admin_viewer()) WITH CHECK (NOT public.is_admin_viewer())',
            tbl.table_name
        );

        EXECUTE format('DROP POLICY IF EXISTS "Restrict viewer delete" ON public.%I', tbl.table_name);
        EXECUTE format(
            'CREATE POLICY "Restrict viewer delete" ON public.%I AS RESTRICTIVE FOR DELETE TO authenticated USING (NOT public.is_admin_viewer())',
            tbl.table_name
        );
    END LOOP;

    -- Viewer има достъп за четене до всичко (при въведен Финансов ПИН в UI)
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'salary_monthly_logs') THEN
        DROP POLICY IF EXISTS "Restrict viewer select" ON public.salary_monthly_logs;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'salary_bonus_rules') THEN
        DROP POLICY IF EXISTS "Restrict viewer select" ON public.salary_bonus_rules;
    END IF;
END;
$$;

-- -------------------------------------------------------------------------
-- 5. Подсигуряване на Storage ('dosieta' частна без anon; 'workshop-photos' за 3S)
-- -------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public)
VALUES ('dosieta', 'dosieta', false)
ON CONFLICT (id) DO UPDATE SET public = false;

INSERT INTO storage.buckets (id, name, public)
VALUES ('workshop-photos', 'workshop-photos', true)
ON CONFLICT (id) DO UPDATE SET public = true;

DO $$
BEGIN
    DROP POLICY IF EXISTS "Allow all on dosieta" ON storage.objects;
    DROP POLICY IF EXISTS "Allow anon all on dosieta" ON storage.objects;
    DROP POLICY IF EXISTS "Allow public all on dosieta" ON storage.objects;
    DROP POLICY IF EXISTS "Allow authenticated all on dosieta" ON storage.objects;
    DROP POLICY IF EXISTS "Dosieta select for all" ON storage.objects;
    DROP POLICY IF EXISTS "Dosieta anon insert photos only" ON storage.objects;
    DROP POLICY IF EXISTS "Dosieta auth select" ON storage.objects;
    DROP POLICY IF EXISTS "Dosieta auth insert" ON storage.objects;
    DROP POLICY IF EXISTS "Dosieta auth update" ON storage.objects;
    DROP POLICY IF EXISTS "Dosieta auth delete" ON storage.objects;

    CREATE POLICY "Dosieta auth select"
    ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'dosieta');

    CREATE POLICY "Dosieta auth insert"
    ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'dosieta' AND NOT public.is_admin_viewer());

    CREATE POLICY "Dosieta auth update"
    ON storage.objects FOR UPDATE TO authenticated
    USING (bucket_id = 'dosieta' AND NOT public.is_admin_viewer())
    WITH CHECK (bucket_id = 'dosieta' AND NOT public.is_admin_viewer());

    CREATE POLICY "Dosieta auth delete"
    ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'dosieta' AND NOT public.is_admin_viewer());

    DROP POLICY IF EXISTS "Restrict viewer storage insert" ON storage.objects;
    CREATE POLICY "Restrict viewer storage insert"
    ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
    WITH CHECK (NOT public.is_admin_viewer());

    DROP POLICY IF EXISTS "Restrict viewer storage update" ON storage.objects;
    CREATE POLICY "Restrict viewer storage update"
    ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
    USING (NOT public.is_admin_viewer())
    WITH CHECK (NOT public.is_admin_viewer());

    DROP POLICY IF EXISTS "Restrict viewer storage delete" ON storage.objects;
    CREATE POLICY "Restrict viewer storage delete"
    ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
    USING (NOT public.is_admin_viewer());

    DROP POLICY IF EXISTS "Workshop photos select" ON storage.objects;
    CREATE POLICY "Workshop photos select"
    ON storage.objects FOR SELECT TO anon, authenticated
    USING (bucket_id = 'workshop-photos');

    DROP POLICY IF EXISTS "Workshop photos insert" ON storage.objects;
    CREATE POLICY "Workshop photos insert"
    ON storage.objects FOR INSERT TO anon, authenticated
    WITH CHECK (
        bucket_id = 'workshop-photos'
        AND (name LIKE 'audit_3s/%' OR name LIKE 'maintenance/%')
    );

    DROP POLICY IF EXISTS "Workshop photos auth delete" ON storage.objects;
    CREATE POLICY "Workshop photos auth delete"
    ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'workshop-photos' AND NOT public.is_admin_viewer());
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Storage policies setup warning: %', SQLERRM;
END;
$$;

-- -------------------------------------------------------------------------
-- 6. Хеширане на ключовете в get_worker_dossier_notif_keys (без теч на бележки/суми)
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

    RETURN (
        SELECT COALESCE(jsonb_agg(
            'sal:' || substr(encode(sha256(convert_to(v_email || '|' || k, 'UTF8')), 'hex'), 1, 32)
        ), '[]'::jsonb)
        FROM unnest(v_keys) AS k
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_worker_dossier_notif_keys(text, text, integer) FROM public;
GRANT EXECUTE ON FUNCTION public.get_worker_dossier_notif_keys(text, text, integer) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';

