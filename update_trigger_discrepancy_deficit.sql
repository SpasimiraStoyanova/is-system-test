-- ==============================================================================
-- ОСТАРЯЛ СКРИПТ (DEPRECATED) — ЗАМЕНЕН ОТ fix_triggers_complete.sql
-- ==============================================================================
-- Този файл вече НЕ презаписва `process_inventory_on_otchet()` или
-- `process_inventory_on_delete_otchet()`, за да не изтрива поправките за
-- `custom_routes`, `_resolve_otchet_op_info`, `СИСТЕМА (Спасен)`, `AFTER UPDATE`
-- тригера и `pg_advisory_xact_lock` от `fix_triggers_complete.sql`.
-- При изпълнение почиства само стари дублирани имена на тригери върху `otcheti`.
-- ==============================================================================

DROP TRIGGER IF EXISTS trg_otcheti_insert ON public.otcheti;
DROP TRIGGER IF EXISTS trg_otcheti_delete ON public.otcheti;
DROP TRIGGER IF EXISTS trg_otcheti_update ON public.otcheti;
DROP TRIGGER IF EXISTS trg_inventory_on_delete_otchet ON public.otcheti;

DO $$
BEGIN
    RAISE NOTICE 'update_trigger_discrepancy_deficit.sql е остарял (deprecated). Използвайте fix_triggers_complete.sql.';
END $$;

NOTIFY pgrst, 'reload schema';
