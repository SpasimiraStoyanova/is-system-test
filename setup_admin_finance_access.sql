-- =========================================================================
-- ФИНАНСОВИ ПРАВА В АДМИН ПАНЕЛА (НИВА, БОНУСИ, ВЕДОМОСТ) - ТЕСТ СРЕДА
-- =========================================================================
-- Само имейлите с can_view_finance = true имат право (след въвеждане на ПИН)
-- да виждат Ниво, Базов бонус (€), Ведомостта (Заплати & Бонуси),
-- таба Бонуси & Заплата в Лично Досие и финансовите логове в Audit.
-- Всички останали админи (и viewer акаунти) не виждат тези данни никъде.
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.admin_roles (
    email text PRIMARY KEY,
    role text NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin', 'viewer')),
    notes text,
    created_at timestamp with time zone DEFAULT now()
);

ALTER TABLE public.admin_roles
ADD COLUMN IF NOT EXISTS can_view_finance BOOLEAN NOT NULL DEFAULT false;

-- Премахваме финансовия достъп за всички останали акаунти
UPDATE public.admin_roles
SET can_view_finance = false
WHERE LOWER(TRIM(email)) NOT IN ('sstoyanova.amci@gmail.com', 'ivaylo.avr@gmail.com');

-- Даваме финансови права за съществуващи редове на Спасимира и Ивайло
UPDATE public.admin_roles
SET can_view_finance = true
WHERE LOWER(TRIM(email)) IN ('sstoyanova.amci@gmail.com', 'ivaylo.avr@gmail.com');

-- Добавяме ги като 'admin' с can_view_finance = true, ако все още нямат запис в admin_roles
INSERT INTO public.admin_roles (email, role, can_view_finance, notes)
SELECT v.email, 'admin', true, v.notes
FROM (VALUES
    ('sstoyanova.amci@gmail.com', 'Пълен админ + финансови права (нива, бонуси, ведомост)'),
    ('ivaylo.avr@gmail.com', 'Пълен админ + финансови права (нива, бонуси, ведомост)')
) AS v(email, notes)
WHERE NOT EXISTS (
    SELECT 1 FROM public.admin_roles ar
    WHERE LOWER(TRIM(ar.email)) = LOWER(v.email)
);

-- Проверка на резултата
SELECT email, role, can_view_finance, notes
FROM public.admin_roles
ORDER BY can_view_finance DESC, email ASC;
