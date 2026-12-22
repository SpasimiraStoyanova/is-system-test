DO $$ BEGIN RAISE EXCEPTION 'DEPRECATED: setup_dosieta_private_and_photos_bucket.sql е остарял и би добавил Storage политики без NOT is_admin_viewer()! Ползвайте setup_security_hardening_v2.sql + setup_audit_fixes_v3.sql.'; END $$;

-- =========================================================================
-- 🔒 СТЪПКА 3: ЧАСТНА КОФА 'dosieta' + ПУБЛИЧНА КОФА 'workshop-photos'
-- =========================================================================
-- Изпълнете този скрипт в Supabase Dashboard -> SQL Editor -> Run
-- СЛЕД като качите Edge Function 'dossier-files'!
--
-- Какво прави:
-- 1. Превключва 'dosieta' на PRIVATE (public = false) и спира ВСИЧКИ
--    anon права върху нея. Служителите влизат само през 'dossier-files'
--    Edge Function с ПИН и получават временни подписани линкове.
--    Логнатите админи (authenticated) продължават да качват/трият и да
--    ползват createSignedUrls() директно.
-- 2. Създава отделна публична кофа 'workshop-photos' за снимките от
--    3S одитите (audit_3s/...) и поддръжката (maintenance/...).
-- =========================================================================

-- 1. Частна кофа 'dosieta'
INSERT INTO storage.buckets (id, name, public)
VALUES ('dosieta', 'dosieta', false)
ON CONFLICT (id) DO UPDATE SET public = false;

-- 2. Публична кофа 'workshop-photos' за 3S и поддръжка
INSERT INTO storage.buckets (id, name, public)
VALUES ('workshop-photos', 'workshop-photos', true)
ON CONFLICT (id) DO UPDATE SET public = true;

DO $$
BEGIN
    -- Изчистване на старите политики за 'dosieta'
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

    -- За 'dosieta': НИКАКЪВ anon достъп. Само логнати (authenticated) админи/viewer.
    CREATE POLICY "Dosieta auth select"
    ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'dosieta');

    CREATE POLICY "Dosieta auth insert"
    ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'dosieta');

    CREATE POLICY "Dosieta auth update"
    ON storage.objects FOR UPDATE TO authenticated
    USING (bucket_id = 'dosieta')
    WITH CHECK (bucket_id = 'dosieta');

    CREATE POLICY "Dosieta auth delete"
    ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'dosieta');

    -- Политики за 'workshop-photos' (само снимки в audit_3s/ и maintenance/)
    DROP POLICY IF EXISTS "Workshop photos select" ON storage.objects;
    DROP POLICY IF EXISTS "Workshop photos insert" ON storage.objects;
    DROP POLICY IF EXISTS "Workshop photos auth delete" ON storage.objects;

    CREATE POLICY "Workshop photos select"
    ON storage.objects FOR SELECT TO anon, authenticated
    USING (bucket_id = 'workshop-photos');

    CREATE POLICY "Workshop photos insert"
    ON storage.objects FOR INSERT TO anon, authenticated
    WITH CHECK (
        bucket_id = 'workshop-photos'
        AND (name LIKE 'audit_3s/%' OR name LIKE 'maintenance/%')
    );

    CREATE POLICY "Workshop photos auth delete"
    ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'workshop-photos');
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Storage policies setup warning: %', SQLERRM;
END;
$$;

NOTIFY pgrst, 'reload schema';

