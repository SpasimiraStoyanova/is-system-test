-- ==============================================================================
-- ОСТАРЯЛ СКРИПТ (DEPRECATED) — ЗАМЕНЕН ОТ fix_triggers_complete.sql
-- ==============================================================================
-- Този файл вече НЕ дефинира тригер функции, за да не презаписва активните
-- тригери от `fix_triggers_complete.sql` с остаряла версия.
-- При изпълнение само почиства евентуален дублиран стар DELETE тригер
-- (`trg_inventory_on_delete_otchet`), за да останат активни единствено
-- `trg_otcheti_inventory_insert / _update / _delete` от `fix_triggers_complete.sql`.
-- ==============================================================================

DROP TRIGGER IF EXISTS trg_inventory_on_delete_otchet ON public.otcheti;
DROP TRIGGER IF EXISTS trg_otcheti_insert ON public.otcheti;
DROP TRIGGER IF EXISTS trg_otcheti_delete ON public.otcheti;
DROP TRIGGER IF EXISTS trg_otcheti_update ON public.otcheti;

DO $$
BEGIN
    RAISE NOTICE 'fix_delete_trigger.sql е остарял (deprecated). Използвайте fix_triggers_complete.sql.';
END $$;

NOTIFY pgrst, 'reload schema';
