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
| **2** | 4 транзакционни Postgres RPC (склад, трансформация, поръчки, експедиция) | ✅ Готово (качено `9099c83`) | `setup_atomic_warehouse_rpcs_v4.sql` + вързани `admin-core.js`, `admin-transform.js`, `admin-bulk.js` |
| **3** | Единна сървърна граница за права (`is_admin()`, `send-push`, `anon`) | ✅ Готово (качено `7c96db3`) | `setup_auth_boundary_v5.sql`, fail-closed `admin-core.js`, `admin-subpage-auth.js`, `send-push`, + 8-те помощни HTML страници |
| **6** | Чисти формули без DOM (`shared/salary-formula.js`, `shared/bom-graph.js`) | ✅ Готово (качено `a794ba4`) | Единствен източник на истина за бонус формулата + цикъл-защитен BOM обход |
| **4** | Разделяне на `admin-core.js` и `terminal-tasks.js` | ✅ Готово (чака push) | Извлечени 4 фокусирани модула verbatim (`-2,679` реда от 2-та монолита) |

---

## Действия, които изискват намеса от теб (Supabase / GitHub)

- [x] Изпълни `setup_audit_fixes_v3.sql` в *Supabase Dashboard → SQL Editor*
- [x] Изпълни `setup_atomic_warehouse_rpcs_v4.sql` в *Supabase Dashboard → SQL Editor* *(след v3!)*
- [x] Изпълни `setup_auth_boundary_v5.sql` в *Supabase Dashboard → SQL Editor*
- [x] Изпълни `setup_bugfixes_v6.sql` в *Supabase Dashboard → SQL Editor* *(след v2–v5!)*
- [ ] Изпълни `setup_salary_auto_wrong_reports_v7.sql` в *Supabase Dashboard → SQL Editor* *(за `ID План` в терминалната дигитална карта)*
- [x] Изпълни `setup_whitespace_normalization_v8.sql` в *Supabase Dashboard → SQL Editor* *(нормализиране на множествени интервали в sklad/Номенклатура/bom/marshruti, 2 липсващи машини `Монтаж 2` и тригерите)*
- [x] Изпълни `setup_fixes_v9.sql` в *Supabase Dashboard → SQL Editor* *(постоянно заключване на финансов ПИН + отключване от админ, единни `_norm_ws` advisory locks, `accept_material_order_atomic`, `auto_complete_finished_plans`, `mark_plan_packed`, `get_worker_live_card`)*
- [ ] Предеплойни Edge Function `send-push` *(обновен allowedHosts + ilike escaping)*
- [ ] Добави `SUPABASE_SERVICE_ROLE_KEY` в GitHub Secrets *(за `.github/workflows/weekly_report.yml`)*
- [x] Деплойни Edge Functions: `dossier-files` и `send-push`
- [x] Смени паролата на базата данни в Supabase Dashboard и я обнови в `.env`
- [x] Изтрит непроследеният `restore_sklad.sql`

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
  - Качено в GitHub `main`: комит `9099c83` (v3 и v4 изпълнени в Supabase от потребителя).
- **[Готово — Етап 4 / Кандидат 3]** Единна fail-closed граница за права:
  - Създаден **`setup_auth_boundary_v5.sql`**: `has_worker_pin()` само за `is_admin()`, `get_worker_pin_lock_statuses()` само за `is_admin() OR is_admin_viewer()`, разширено маскиране в `_sanitize_audit_row()` (`iban`, `телефон`/`phone`, `адрес`/`address`, `salary_monthly_logs.details_json`/`manual_notes`), изчистени остарелите `audit_logs` политики и строг INSERT allowlist.
  - Fail-closed `resolveAdminUser()` в `supabase/functions/send-push/index.ts`.
  - Fail-closed `detectAdminViewerRole()` (`admin/admin-core.js`, `?v=91`) и `detectViewerRole()` (`admin/admin-subpage-auth.js`).
  - Включено извикване на `ensureAdminSubpageAuth(client)` и на 8-те помощни HTML страници (`zero_warehouse.html`, `import_data.html`, `import_desc.html`, `check_minuses.html`, `check_minuses_only.html`, `analyze.html`, `analyze_bug.html`, `analyze_node.html`).
  - Актуализиран `manual.html`.
  - Качено в GitHub `main`: комит `7c96db3`.
- **[Готово — Етап 5 / Кандидат 6]** Чисти бизнес формули без DOM/DB:
  - Създаден `shared/salary-formula.js` (`window.MesSalaryFormula`: `BONUS_CONSTANTS`, `calc3sPoints`, `calcDisciplinePoints`, `calcAttendanceCoeff`, `calcQualityScorePct`).
  - Създаден `shared/bom-graph.js` (`window.MesBomGraph`: `hasDescendantMatching`, `collectDescendants` със защита от цикли).
  - Свързани в `admin.html` + `admin/admin-salaries.js` (`?v=24`), `terminal.html` + `terminal/terminal-dossier.js` (`?v=28`), `monitor-montaj.html` + `monitor-montaj.js` (`?v=22`).
  - Поправен рискът от stack overflow при циклични BOM връзки в `monitor-montaj.js`.
  - *Бизнес правилата и UI не са променяни (няма нужда от редакция в `manual.html`).*
  - Качено в GitHub `main`: комит `a794ba4` (`v5` изпълнен в Supabase от потребителя).
- **[Готово — Етап 6 / Кандидат 4]** Безопасно verbatim разделяне на монолитите (без промяна на логиката, exact line count conservation + проверен баланс на `{}`):
  - `admin/admin-core.js`: 5,621 → **4,037 реда** (-1,584 реда / -28%). Извлечени:
    - `admin/admin-mrp-audit.js` — 1,093 реда (MRP дефицит анализ, Одит лог, Картон на материал, Reload терминали)
    - `admin/admin-location-ping.js` — 491 реда (Дискретна проверка на локация + история)
  - `terminal/terminal-tasks.js`: 4,708 → **3,613 реда** (-1,095 реда / -23%). Извлечени:
    - `terminal/terminal-andon.js` — 692 реда (Andon сигнали, бариери, директно изравняване)
    - `terminal/terminal-unblock-alerts.js` — 403 реда (Известия при отпушване на блокирана задача + realtime watcher)
  - Вързани в `admin.html` (`admin-core.js?v=92`, `admin-mrp-audit.js?v=1`, `admin-location-ping.js?v=1`) и `terminal.html` (`terminal-tasks.js?v=4.96`, `terminal-andon.js?v=1`, `terminal-unblock-alerts.js?v=1`).
  - *Функционалността и UI не са променяни (няма нужда от редакция в `manual.html`).*
