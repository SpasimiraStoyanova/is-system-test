# 🏗️ Лог на архитектурната модернизация — IS-SYSTEMS-TEST

> Този файл проследява напредъка по 6-те архитектурни кандидата от `architecture-report.html`.
> Обновява се след всяка завършена стъпка.

**Начало:** 2026-12-22
**Базов комит:** `c42d03f`

---

## Общ статус по кандидати

| # | Кандидат | Статус | Забележки |
|---|---|---|---|
| **5** | Хигиена на SQL и root (`archive/sql/`) | ✅ Готово (качено `0ea069c`) | 117 стари `.sql` преместени чрез `git mv` в `archive/sql/`; в root остават само 3 активни + `restore_sklad.sql` (непроследен) |
| **1** | Общ `shared/` слой (`supabase.js`, `html.js`, `dates.js`) | ✅ Готово (качено `a678b60`) | Създаден `shared/` и вързан към `admin.html`, `terminal.html`, `packing-terminal.html` (обратно съвместимо) |
| **2** | 4 транзакционни Postgres RPC (склад, трансформация, поръчки, експедиция) | ✅ Готово (чака push + SQL) | `setup_atomic_warehouse_rpcs_v4.sql` + вързани `admin-core.js`, `admin-transform.js`, `admin-bulk.js` |
| **3** | Единна сървърна граница за права (`is_admin()`, `send-push`, `anon`) | ⏳ Следващ | Чака потвърждение за старт (Етап 4) |
| **6** | Чисти формули без DOM (`shared/salary-formula.js`, `shared/bom-graph.js`) | ⏸️ Предстои | Премахва дублирането между Админ, Терминал и Монитори |
| **4** | Разделяне на `admin-core.js` и `terminal-tasks.js` | ⏸️ Предстои | На малки, четими модули (< 600–800 реда) |

---

## Действия, които изискват намеса от теб (Supabase / GitHub)

- [ ] Изпълни `setup_audit_fixes_v3.sql` в *Supabase Dashboard → SQL Editor*
- [ ] Изпълни `setup_atomic_warehouse_rpcs_v4.sql` в *Supabase Dashboard → SQL Editor* *(след v3!)*
- [ ] Деплойни Edge Function `dossier-files` (`supabase functions deploy dossier-files`)
- [ ] Смени паролата на базата данни в Supabase Dashboard и я обнови в `.env`
- [ ] Прецени дали да изтриеш непроследения `restore_sklad.sql` (не е качван в GitHub)

---

## Хронология на извършените стъпки

### 2026-12-22
- **[Готово]** Пълен одит на всички модули + комит `c42d03f` (качен в GitHub `main`).
- **[Готово]** Визуален архитектурен доклад и план от 6 кандидата.
- **[Готово]** Създаден този лог файл `ARCHITECTURE_PROGRESS_LOG.md`.
- **[Готово — Етап 1 / Кандидат 5]** Преместени **117 стари/еднократни `.sql` файла** чрез `git mv` (запазена история) в `archive/sql/`:
  - `archive/sql/setup_deprecated/` — 36 файла
  - `archive/sql/fixes_and_triggers/` — 39 файла
  - `archive/sql/checks/` — 38 файла
  - `archive/sql/dumps/` — 4 файла
  - Добавен `archive/sql/README.md`.
  - В главната папка остават само `schema.sql`, `setup_security_hardening_v2.sql`, `setup_audit_fixes_v3.sql` (и непроследеният `restore_sklad.sql`, който не е пипан).
  - Никой HTML/JS/TS файл не зарежда `.sql` файлове; единичните споменавания са само текстови подсказки в съобщения за грешка.
  - Качено в GitHub `main`: комит `0ea069c`.
- **[Готово — Етап 2 / Кандидат 1]** Създаден общ `shared/` слой:
  - `shared/html.js` (`window.MesHtml`: `escapeHtml`, `escapeAttr`, `escapeIlike`, `safeUrl`, `encodeDataArg`).
  - `shared/dates.js` (`window.MesDates`: `WORKSHOP_GEO`, `normalizeUtcIsoString`, `parseUtcDate`, `toSofiaIsoDate`).
  - `shared/supabase.js` (`window.MesSupabase`: единствен `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `createClient()`, `fetchAllRows()`).
  - Свързани и изчистени от дублирани URL/ключове/координати/pagination:
    - `admin.html` (`?v=23`) + `admin/admin-config.js`
    - `terminal.html` (`?v=28`, `?v=27`, `?v=10`) + `packing-terminal.html`
    - `terminal/terminal-core.js`, `terminal/terminal-dossier.js`
    - `terminal/terminal-idle-reminder.js` (защитен локален fallback за `escapeHtml` — премахнат рискът от `ReferenceError` при промяна на реда на зареждане).
  - *Бизнес логиката и UI не са променяни (няма нужда от редакция в `manual.html`).*
  - *Забележка:* standalone страниците (`app.js`, `accounting.js`, `statistics.js`, `traceability.js`, `planner-bobini.js`, `workplace-tasks.js`, `monitor-*.js`, `my-dossier.html` и др.) могат да се мигрират към `shared/` постепенно в последваща стъпка.
  - Качено в GitHub `main`: комит `a678b60`.
- **[Готово — Етап 3 / Кандидат 2]** Създаден **`setup_atomic_warehouse_rpcs_v4.sql`** с 4 атомарни транзакционни Postgres RPC (`SECURITY DEFINER`, `is_admin() AND NOT is_admin_viewer()`, `FOR UPDATE` + `pg_advisory_xact_lock`):
  - `adjust_inventory_atomic(...)` — редакция / нулиране на `inventory` + `otcheti` + `audit_logs` в 1 транзакция.
  - `transform_inventory_atomic(...)` — трансформация + 2 записа `otcheti` + `audit_logs` в 1 транзакция.
  - `accept_material_order_atomic(...)` — приемане на `porachki_materiali` + заприходяване в `sklad` (с коректно парсване на текстовата колона `"Доставено"`).
  - `ship_plans_atomic(...)` — масова експедиция на завършени/опаковани планове + `otcheti` + маркиране на `Опаковане` като `'Изпратено'`.
  - Вързани в `admin/admin-core.js` (`?v=90`), `admin/admin-transform.js` (`?v=7`), `admin/admin-bulk.js` (`?v=5`) — изтрити ~376 реда ръчен JS rollback код.
  - **Бонус поправка:** премахнати 2 дублирани `if (routeRes.error)` блока в `admin-core.js` (в `sklad` таба и `massLogisticsAction`), които биха хвърлили `ReferenceError`.
  - Актуализиран `manual.html`.
