DO $$ BEGIN RAISE EXCEPTION 'DEPRECATED: setup_point3_rls_rpc_hardening.sql е остарял и би презаписал v2 версиите на auto_complete_finished_plans и mark_plan_packed! Ползвайте setup_security_hardening_v2.sql + setup_audit_fixes_v3.sql.'; END $$;

-- =========================================================================
-- 🛡️ ТОЧКА 3: СЪРВЪРНО ЗАТЯГАНЕ НА RLS И RPC (Point 3 Hardening)
-- =========================================================================
-- Изпълнете този скрипт в Supabase Dashboard -> SQL Editor -> Run
--
-- Какво прави:
-- 1. equipment_protocols: спира директния anon INSERT/UPDATE/DELETE и
--    добавя атомарен SECURITY DEFINER RPC sign_equipment_protocol(), който
--    проверява собственика + личния ПИН (чрез verify_worker_pin) на сървъра.
-- 2. audit_3s_*: спира anon INSERT/UPDATE/DELETE върху настройките
--    (auditors, templates, areas, workers) и UPDATE/DELETE върху audit_3s_logs
--    (anon само чете настройки и записва нови 3S одити).
-- 3. location_ping_requests: спира anon INSERT/DELETE и ограничава
--    anon UPDATE само за отговор PENDING -> SUCCESS.
-- 4. spot_audits: спира anon DELETE, ограничава anon INSERT само до
--    автоматични auto_deficit_check проверки и anon UPDATE само от PENDING
--    към MATCH / DISCREPANCY / TRANSIT_CONFIRMED.
-- 5. plan: спира директния anon INSERT/UPDATE/DELETE и добавя сигурни RPC
--    auto_complete_finished_plans() (за TV мониторите) и mark_plan_packed()
--    (за Терминал Опаковане след проверка на опакованите отчети).
-- 6. НЕ ограничава SELECT достъпа на Viewer ролята (само забранява записи).
-- =========================================================================

-- -------------------------------------------------------------------------
-- 1. equipment_protocols: само SELECT за anon + RPC sign_equipment_protocol
-- -------------------------------------------------------------------------
DO $$
DECLARE
    pol record;
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'equipment_protocols') THEN
        ALTER TABLE public.equipment_protocols ENABLE ROW LEVEL SECURITY;
        FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'equipment_protocols' LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.equipment_protocols', pol.policyname);
        END LOOP;

        REVOKE ALL ON public.equipment_protocols FROM anon, public;
        GRANT SELECT ON public.equipment_protocols TO anon;
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.equipment_protocols TO authenticated;

        CREATE POLICY "equipment_protocols_select_all"
        ON public.equipment_protocols FOR SELECT TO anon, authenticated
        USING (true);

        CREATE POLICY "equipment_protocols_admin_insert"
        ON public.equipment_protocols FOR INSERT TO authenticated
        WITH CHECK (NOT public.is_admin_viewer());

        CREATE POLICY "equipment_protocols_admin_update"
        ON public.equipment_protocols FOR UPDATE TO authenticated
        USING (NOT public.is_admin_viewer())
        WITH CHECK (NOT public.is_admin_viewer());

        CREATE POLICY "equipment_protocols_admin_delete"
        ON public.equipment_protocols FOR DELETE TO authenticated
        USING (NOT public.is_admin_viewer());
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.sign_equipment_protocol(
    p_protocol_id bigint,
    p_worker_email text,
    p_pin text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_proto        record;
    v_clean_email  text := LOWER(TRIM(COALESCE(p_worker_email, '')));
    v_pin_check    jsonb;
    v_updated_id   bigint;
BEGIN
    IF p_protocol_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'error', 'Невалиден номер на протокол.');
    END IF;

    SELECT id, worker_email, status
    INTO v_proto
    FROM public.equipment_protocols
    WHERE id = p_protocol_id
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'error', 'Протоколът не е намерен.');
    END IF;

    IF TRIM(COALESCE(v_proto.status, '')) <> 'Чака подпис' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'ALREADY_SIGNED', 'error', 'Протоколът вече е подписан или променен.');
    END IF;

    IF v_clean_email = '' OR LOWER(TRIM(COALESCE(v_proto.worker_email, ''))) <> v_clean_email THEN
        RETURN jsonb_build_object('ok', false, 'code', 'EMAIL_MISMATCH', 'error', 'Протоколът не принадлежи на посочения служител.');
    END IF;

    v_pin_check := public.verify_worker_pin(v_proto.worker_email, p_pin, NULL);
    IF COALESCE((v_pin_check->>'ok')::boolean, false) IS NOT TRUE THEN
        RETURN v_pin_check;
    END IF;

    UPDATE public.equipment_protocols
    SET status = 'Приет',
        signed_at = now(),
        signed_by_pin = true
    WHERE id = p_protocol_id
      AND TRIM(COALESCE(status, '')) = 'Чака подпис'
    RETURNING id INTO v_updated_id;

    IF v_updated_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'code', 'ALREADY_SIGNED', 'error', 'Протоколът вече е подписан.');
    END IF;

    RETURN jsonb_build_object('ok', true, 'code', 'OK', 'id', v_updated_id);
END;
$$;

REVOKE ALL ON FUNCTION public.sign_equipment_protocol(bigint, text, text) FROM public;
GRANT EXECUTE ON FUNCTION public.sign_equipment_protocol(bigint, text, text) TO anon, authenticated, service_role;

-- -------------------------------------------------------------------------
-- 2. audit_3s_* таблици
-- -------------------------------------------------------------------------
DO $$
DECLARE
    t text;
    pol record;
    cfg_tables text[] := ARRAY['audit_3s_auditors', 'audit_3s_templates', 'audit_3s_areas', 'audit_3s_workers'];
BEGIN
    FOREACH t IN ARRAY cfg_tables LOOP
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = t) THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
            FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t LOOP
                EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, t);
            END LOOP;

            EXECUTE format('REVOKE ALL ON public.%I FROM anon, public', t);
            EXECUTE format('GRANT SELECT ON public.%I TO anon', t);
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);

            EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO anon, authenticated USING (true)', t || '_select_all', t);
            EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (NOT public.is_admin_viewer())', t || '_admin_insert', t);
            EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (NOT public.is_admin_viewer()) WITH CHECK (NOT public.is_admin_viewer())', t || '_admin_update', t);
            EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (NOT public.is_admin_viewer())', t || '_admin_delete', t);
        END IF;
    END LOOP;

    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'audit_3s_logs') THEN
        ALTER TABLE public.audit_3s_logs ENABLE ROW LEVEL SECURITY;
        FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'audit_3s_logs' LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.audit_3s_logs', pol.policyname);
        END LOOP;

        REVOKE ALL ON public.audit_3s_logs FROM anon, public;
        GRANT SELECT, INSERT ON public.audit_3s_logs TO anon;
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.audit_3s_logs TO authenticated;

        CREATE POLICY "audit_3s_logs_select_all"
        ON public.audit_3s_logs FOR SELECT TO anon, authenticated
        USING (true);

        CREATE POLICY "audit_3s_logs_anon_insert"
        ON public.audit_3s_logs FOR INSERT TO anon
        WITH CHECK (true);

        CREATE POLICY "audit_3s_logs_admin_insert"
        ON public.audit_3s_logs FOR INSERT TO authenticated
        WITH CHECK (NOT public.is_admin_viewer());

        CREATE POLICY "audit_3s_logs_admin_update"
        ON public.audit_3s_logs FOR UPDATE TO authenticated
        USING (NOT public.is_admin_viewer())
        WITH CHECK (NOT public.is_admin_viewer());

        CREATE POLICY "audit_3s_logs_admin_delete"
        ON public.audit_3s_logs FOR DELETE TO authenticated
        USING (NOT public.is_admin_viewer());
    END IF;
END $$;

-- -------------------------------------------------------------------------
-- 3. location_ping_requests: anon само чете и отговаря PENDING -> SUCCESS
-- -------------------------------------------------------------------------
DO $$
DECLARE
    pol record;
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'location_ping_requests') THEN
        ALTER TABLE public.location_ping_requests ENABLE ROW LEVEL SECURITY;
        FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'location_ping_requests' LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.location_ping_requests', pol.policyname);
        END LOOP;

        REVOKE ALL ON public.location_ping_requests FROM anon, public;
        GRANT SELECT, UPDATE ON public.location_ping_requests TO anon;
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.location_ping_requests TO authenticated;

        CREATE POLICY "loc_ping_select_all"
        ON public.location_ping_requests FOR SELECT TO anon, authenticated
        USING (true);

        CREATE POLICY "loc_ping_admin_insert"
        ON public.location_ping_requests FOR INSERT TO authenticated
        WITH CHECK (NOT public.is_admin_viewer());

        CREATE POLICY "loc_ping_anon_respond"
        ON public.location_ping_requests FOR UPDATE TO anon
        USING (status = 'PENDING')
        WITH CHECK (status = 'SUCCESS');

        CREATE POLICY "loc_ping_admin_update"
        ON public.location_ping_requests FOR UPDATE TO authenticated
        USING (NOT public.is_admin_viewer())
        WITH CHECK (NOT public.is_admin_viewer());

        CREATE POLICY "loc_ping_admin_delete"
        ON public.location_ping_requests FOR DELETE TO authenticated
        USING (NOT public.is_admin_viewer());
    END IF;
END $$;

-- -------------------------------------------------------------------------
-- 4. spot_audits: без anon DELETE; ограничен anon INSERT/UPDATE
-- -------------------------------------------------------------------------
DO $$
DECLARE
    pol record;
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'spot_audits') THEN
        ALTER TABLE public.spot_audits ENABLE ROW LEVEL SECURITY;
        FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'spot_audits' LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.spot_audits', pol.policyname);
        END LOOP;

        REVOKE ALL ON public.spot_audits FROM anon, public;
        GRANT SELECT, INSERT, UPDATE ON public.spot_audits TO anon;
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.spot_audits TO authenticated;

        CREATE POLICY "spot_audits_select_all"
        ON public.spot_audits FOR SELECT TO anon, authenticated
        USING (true);

        CREATE POLICY "spot_audits_anon_auto_insert"
        ON public.spot_audits FOR INSERT TO anon
        WITH CHECK (
            status = 'PENDING'
            AND COALESCE(notes, '') LIKE '%"type":"auto_deficit_check"%'
        );

        CREATE POLICY "spot_audits_admin_insert"
        ON public.spot_audits FOR INSERT TO authenticated
        WITH CHECK (NOT public.is_admin_viewer());

        CREATE POLICY "spot_audits_anon_answer"
        ON public.spot_audits FOR UPDATE TO anon
        USING (status = 'PENDING')
        WITH CHECK (status IN ('MATCH', 'DISCREPANCY', 'TRANSIT_CONFIRMED'));

        CREATE POLICY "spot_audits_admin_update"
        ON public.spot_audits FOR UPDATE TO authenticated
        USING (NOT public.is_admin_viewer())
        WITH CHECK (NOT public.is_admin_viewer());

        CREATE POLICY "spot_audits_admin_delete"
        ON public.spot_audits FOR DELETE TO authenticated
        USING (NOT public.is_admin_viewer());
    END IF;
END $$;

-- -------------------------------------------------------------------------
-- 5. plan: спиране на директен anon INSERT/UPDATE/DELETE + сигурни RPCs
-- -------------------------------------------------------------------------
DO $$
DECLARE
    pol record;
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'plan') THEN
        ALTER TABLE public.plan ENABLE ROW LEVEL SECURITY;
        FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'plan' LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.plan', pol.policyname);
        END LOOP;

        REVOKE ALL ON public.plan FROM anon, public;
        GRANT SELECT ON public.plan TO anon;
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.plan TO authenticated;

        CREATE POLICY "plan_select_all"
        ON public.plan FOR SELECT TO anon, authenticated
        USING (true);

        CREATE POLICY "plan_admin_insert"
        ON public.plan FOR INSERT TO authenticated
        WITH CHECK (NOT public.is_admin_viewer());

        CREATE POLICY "plan_admin_update"
        ON public.plan FOR UPDATE TO authenticated
        USING (NOT public.is_admin_viewer())
        WITH CHECK (NOT public.is_admin_viewer());

        CREATE POLICY "plan_admin_delete"
        ON public.plan FOR DELETE TO authenticated
        USING (NOT public.is_admin_viewer());
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.auto_complete_finished_plans(
    p_plan_ids bigint[]
)
RETURNS bigint[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_updated bigint[];
BEGIN
    IF p_plan_ids IS NULL OR array_length(p_plan_ids, 1) IS NULL THEN
        RETURN ARRAY[]::bigint[];
    END IF;

    WITH upd AS (
        UPDATE public.plan
        SET "Статус" = 'Завършен'
        WHERE id = ANY(p_plan_ids)
          AND "Статус" = 'Активен'
        RETURNING id
    )
    SELECT COALESCE(array_agg(id), ARRAY[]::bigint[])
    INTO v_updated
    FROM upd;

    RETURN COALESCE(v_updated, ARRAY[]::bigint[]);
END;
$$;

REVOKE ALL ON FUNCTION public.auto_complete_finished_plans(bigint[]) FROM public;
GRANT EXECUTE ON FUNCTION public.auto_complete_finished_plans(bigint[]) TO anon, authenticated, service_role;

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
    v_target_qty  numeric;
    v_packed_qty  numeric := 0;
BEGIN
    IF p_plan_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'code', 'INVALID_ID');
    END IF;

    SELECT id, "Целево количество", "Статус"
    INTO v_plan
    FROM public.plan
    WHERE id = p_plan_id
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
    END IF;

    IF v_plan."Статус" <> 'Активен' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NOT_ACTIVE', 'status', v_plan."Статус");
    END IF;

    v_target_qty := COALESCE(v_plan."Целево количество", 0);
    IF v_target_qty <= 0 THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NO_TARGET');
    END IF;

    SELECT COALESCE(SUM(COALESCE("Количество", 0)), 0)
    INTO v_packed_qty
    FROM public.otcheti
    WHERE "Статус" = 'Отчетено'
      AND "Операция" ILIKE 'Опаковане - Кашон №%'
      AND p_plan_id::text = ANY(regexp_split_to_array(COALESCE("ID План", ''), '\s*,\s*'));

    IF v_packed_qty >= v_target_qty THEN
        UPDATE public.plan
        SET "Статус" = '📦 Опакован'
        WHERE id = p_plan_id
          AND "Статус" = 'Активен';
        RETURN jsonb_build_object('ok', true, 'code', 'PACKED', 'packed_qty', v_packed_qty, 'target_qty', v_target_qty);
    END IF;

    RETURN jsonb_build_object('ok', false, 'code', 'NOT_ENOUGH_PACKED', 'packed_qty', v_packed_qty, 'target_qty', v_target_qty);
END;
$$;

REVOKE ALL ON FUNCTION public.mark_plan_packed(bigint) FROM public;
GRANT EXECUTE ON FUNCTION public.mark_plan_packed(bigint) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
