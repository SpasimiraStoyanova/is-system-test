DO $$ BEGIN RAISE EXCEPTION 'DEPRECATED: setup_worker_pin_bcrypt_hardening.sql е остарял и би върнал plaintext fallback! Ползвайте setup_security_hardening_v2.sql + setup_audit_fixes_v3.sql.'; END $$;

-- =========================================================================
-- 🔐 КРИПТИРАНЕ НА РАБОТНИЧЕСКИТЕ ПИН КОДОВЕ (bcrypt / pgcrypto)
-- =========================================================================
-- Изпълнете този скрипт в Supabase Dashboard -> SQL Editor -> Run
--
-- Какво прави:
-- 1. Активира pgcrypto.
-- 2. Добавя BEFORE INSERT / UPDATE тригер върху public.personal, който
--    автоматично хешира колона password с bcrypt (gen_salt('bf', 10)),
--    без да позволява запис на обикновен текст (plaintext) в базата.
-- 3. Еднократно мигрира всички съществуващи plaintext пароли в personal
--    към bcrypt хешове (без да засяга вече хешираните $2a$/$2b$/$2y$ редове).
-- 4. Обновява RPC verify_worker_pin(p_email, p_pin, p_name), така че да
--    проверява bcrypt хешове (с fallback за евентуални немигрирани записи).
-- 5. НЕ ограничава SELECT достъпа на Viewer ролята.
-- =========================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -------------------------------------------------------------------------
-- 1. Тригерна функция: автоматично bcrypt-хеширане на personal.password
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hash_personal_password()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_clean text;
BEGIN
    IF NEW.password IS NULL THEN
        RETURN NEW;
    END IF;

    v_clean := TRIM(NEW.password);
    IF v_clean = '' THEN
        NEW.password := NULL;
        RETURN NEW;
    END IF;

    -- Не хешираме повторно валиден bcrypt хеш ($2a$, $2b$, $2y$)
    IF v_clean ~ '^\$2[aby]\$[0-9]{2}\$.{53}$' THEN
        NEW.password := v_clean;
        RETURN NEW;
    END IF;

    NEW.password := crypt(v_clean, gen_salt('bf', 10));
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_hash_personal_password ON public.personal;
CREATE TRIGGER trg_hash_personal_password
BEFORE INSERT OR UPDATE OF password ON public.personal
FOR EACH ROW
EXECUTE FUNCTION public.hash_personal_password();

-- -------------------------------------------------------------------------
-- 2. Еднократна миграция на съществуващи plaintext ПИН кодове към bcrypt
-- -------------------------------------------------------------------------
UPDATE public.personal
SET password = TRIM(password)
WHERE TRIM(COALESCE(password, '')) <> ''
  AND password !~ '^\$2[aby]\$[0-9]{2}\$.{53}$';

-- -------------------------------------------------------------------------
-- 3. Обновяване на verify_worker_pin да поддържа bcrypt + 3 опита блокиране
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_worker_pin(
    p_email text,
    p_pin text,
    p_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_clean_email    text := LOWER(TRIM(COALESCE(p_email, '')));
    v_clean_name     text := LOWER(TRIM(COALESCE(p_name, '')));
    v_clean_pin      text := TRIM(COALESCE(p_pin, ''));
    v_row            record;
    v_attempt_key    text;
    v_failed_count   integer := 0;
    v_is_locked      boolean := false;
    v_locked_until   timestamp with time zone := NULL;
    v_max_attempts   constant integer := 3;
    v_stored_pwd     text;
    v_pin_matches    boolean := false;
BEGIN
    IF v_clean_email <> '' THEN
        SELECT id, "Имейл", "Име", "Длъжност", "Статус", password
        INTO v_row
        FROM public.personal
        WHERE LOWER(TRIM(COALESCE("Имейл", ''))) = v_clean_email
        LIMIT 1;
    ELSIF v_clean_name <> '' THEN
        SELECT id, "Имейл", "Име", "Длъжност", "Статус", password
        INTO v_row
        FROM public.personal
        WHERE LOWER(TRIM(COALESCE("Име", ''))) = v_clean_name
        LIMIT 1;
    ELSE
        RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'error', 'Не е подаден имейл или име.');
    END IF;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'error', 'Не е намерен профил в списъка на персонала.');
    END IF;

    IF COALESCE(v_row."Статус", '') = 'Блокиран' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'BLOCKED', 'error', 'Достъпът на вашия профил е временно блокиран.');
    END IF;

    v_stored_pwd := TRIM(COALESCE(v_row.password, ''));
    IF v_stored_pwd = '' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'NO_PIN', 'error', 'За вашия профил все още не е зададен ПИН / парола. Моля, обърнете се към администратор.');
    END IF;

    v_attempt_key := COALESCE(NULLIF(LOWER(TRIM(COALESCE(v_row."Имейл", ''))), ''), 'id:' || v_row.id::text);
    PERFORM pg_advisory_xact_lock(hashtext('worker_pin_attempt|' || v_attempt_key));

    SELECT a.failed_count, COALESCE(a.is_locked, false), a.locked_until
    INTO v_failed_count, v_is_locked, v_locked_until
    FROM public.worker_pin_attempts a
    WHERE a.worker_key = v_attempt_key;

    IF v_is_locked OR COALESCE(v_failed_count, 0) >= v_max_attempts THEN
        RETURN jsonb_build_object(
            'ok', false,
            'code', 'PIN_LOCKED',
            'attempts_left', 0,
            'error', 'Достъпът до досието е блокиран след 3 грешни ПИН опита. Обърнете се към администратор, за да ви отключи.'
        );
    END IF;

    IF v_clean_pin <> '' THEN
        IF v_stored_pwd ~ '^\$2[aby]\$[0-9]{2}\$.{53}$' THEN
            v_pin_matches := (crypt(v_clean_pin, v_stored_pwd) = v_stored_pwd);
        ELSE
            v_pin_matches := (v_clean_pin = v_stored_pwd);
        END IF;
    END IF;

    IF NOT v_pin_matches THEN
        v_failed_count := COALESCE(v_failed_count, 0) + 1;

        IF v_failed_count >= v_max_attempts THEN
            INSERT INTO public.worker_pin_attempts (worker_key, failed_count, is_locked, locked_at, locked_until, last_attempt_at)
            VALUES (v_attempt_key, v_max_attempts, true, now(), NULL, now())
            ON CONFLICT (worker_key) DO UPDATE
            SET failed_count = EXCLUDED.failed_count,
                is_locked = true,
                locked_at = now(),
                locked_until = NULL,
                last_attempt_at = now();

            RETURN jsonb_build_object(
                'ok', false,
                'code', 'PIN_LOCKED',
                'attempts_left', 0,
                'error', 'Въведени са 3 поредни грешни ПИН кода. Достъпът е блокиран — обърнете се към администратор за отключване.'
            );
        ELSE
            INSERT INTO public.worker_pin_attempts (worker_key, failed_count, is_locked, locked_at, locked_until, last_attempt_at)
            VALUES (v_attempt_key, v_failed_count, false, NULL, NULL, now())
            ON CONFLICT (worker_key) DO UPDATE
            SET failed_count = EXCLUDED.failed_count,
                is_locked = false,
                locked_at = NULL,
                locked_until = NULL,
                last_attempt_at = now();

            RETURN jsonb_build_object(
                'ok', false,
                'code', 'WRONG_PIN',
                'attempts_left', v_max_attempts - v_failed_count,
                'error', format('Въведената парола / ПИН код е грешен. Оставащи опити: %s от %s.', v_max_attempts - v_failed_count, v_max_attempts)
            );
        END IF;
    END IF;

    DELETE FROM public.worker_pin_attempts WHERE worker_key = v_attempt_key;

    RETURN jsonb_build_object(
        'ok', true,
        'code', 'OK',
        'id', v_row.id,
        'email', LOWER(TRIM(COALESCE(v_row."Имейл", ''))),
        'name', COALESCE(NULLIF(TRIM(v_row."Име"), ''), v_row."Имейл"),
        'position', COALESCE(v_row."Длъжност", ''),
        'status', COALESCE(v_row."Статус", '')
    );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_worker_pin(text, text, text) FROM public;
GRANT EXECUTE ON FUNCTION public.verify_worker_pin(text, text, text) TO anon, authenticated, service_role;
