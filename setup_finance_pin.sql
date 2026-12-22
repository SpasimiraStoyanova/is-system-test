DO $$ BEGIN RAISE EXCEPTION 'DEPRECATED: setup_finance_pin.sql е остарял и би премахнал brute-force защитата и проверките за финансов ПИН! Ползвайте setup_security_hardening_v2.sql + setup_audit_fixes_v3.sql.'; END $$;

-- =========================================================================
-- КРИПТИРАН ФИНАНСОВ ПИН / ПАРОЛА В SUPABASE (БЕЗ ПАРОЛИ В КОДА) - ТЕСТ СРЕДА
-- =========================================================================
-- 1. Пази само bcrypt хеш на паролата в заключена таблица public.admin_secrets
--    (без SELECT/INSERT/UPDATE права за anon и authenticated).
-- 2. Проверката verify_finance_pin(p_pin) връща само true / false.
-- 3. Смяната change_finance_pin(p_old_pin, p_new_pin) е разрешена САМО за
--    sstoyanova.amci@gmail.com и ivaylo.avr@gmail.com след проверка на старата парола.
-- =========================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
SET search_path TO public, extensions;

CREATE TABLE IF NOT EXISTS public.admin_secrets (
    secret_key text PRIMARY KEY,
    secret_hash text NOT NULL,
    updated_by text,
    updated_at timestamp with time zone DEFAULT now()
);

ALTER TABLE public.admin_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_secrets FROM anon, authenticated, public;

-- Начален ПИН: заменете '<СЛОЖЕТЕ_СИЛНА_ФИНАНСОВА_ПАРОЛА>' преди първо изпълнение (не пазете реална парола в git!).
-- Записва се само като bcrypt хеш и само ако все още няма зададен запис.
-- INSERT INTO public.admin_secrets (secret_key, secret_hash, updated_by)
-- SELECT
--     'finance_pin',
--     crypt('<СЛОЖЕТЕ_СИЛНА_ФИНАНСОВА_ПАРОЛА>', gen_salt('bf')),
--     'initial_setup'
-- WHERE NOT EXISTS (
--     SELECT 1 FROM public.admin_secrets WHERE secret_key = 'finance_pin'
-- );

-- RPC 1: Проверка на финансовата парола (за логнати потребители в Админ панела)
CREATE OR REPLACE FUNCTION public.verify_finance_pin(p_pin text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_hash text;
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN false;
    END IF;

    SELECT secret_hash INTO v_hash
    FROM public.admin_secrets
    WHERE secret_key = 'finance_pin'
    LIMIT 1;

    IF v_hash IS NULL OR p_pin IS NULL OR length(p_pin) = 0 THEN
        RETURN false;
    END IF;

    RETURN (crypt(p_pin, v_hash) = v_hash);
END;
$$;

REVOKE ALL ON FUNCTION public.verify_finance_pin(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.verify_finance_pin(text) TO authenticated;

-- RPC 2: Смяна на финансовата парола (само Спасимира и Ивайло)
CREATE OR REPLACE FUNCTION public.change_finance_pin(p_old_pin text, p_new_pin text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_email text;
    v_hash text;
    v_clean_new text;
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Не сте влезли в системата.');
    END IF;

    v_email := LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')));
    IF v_email NOT IN ('sstoyanova.amci@gmail.com', 'ivaylo.avr@gmail.com') THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Нямате права да променяте финансовата парола.');
    END IF;

    SELECT secret_hash INTO v_hash
    FROM public.admin_secrets
    WHERE secret_key = 'finance_pin'
    LIMIT 1;

    IF v_hash IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Финансовата парола не е инициализирана.');
    END IF;

    IF p_old_pin IS NULL OR crypt(p_old_pin, v_hash) <> v_hash THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Грешна текуща парола / ПИН.');
    END IF;

    v_clean_new := TRIM(COALESCE(p_new_pin, ''));
    IF length(v_clean_new) < 4 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Новата парола трябва да е поне 4 символа.');
    END IF;

    UPDATE public.admin_secrets
    SET secret_hash = crypt(v_clean_new, gen_salt('bf')),
        updated_by = v_email,
        updated_at = now()
    WHERE secret_key = 'finance_pin';

    RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.change_finance_pin(text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.change_finance_pin(text, text) TO authenticated;

-- Проверка на статуса (без да показва самата парола)
SELECT secret_key, updated_by, updated_at
FROM public.admin_secrets;
