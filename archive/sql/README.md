# Архив на стари и еднократни SQL скриптове

> **⚠️ НЕ изпълнявайте скриптовете в тази папка върху активна база данни!**
> Повечето от тях са исторически миграции, еднократни проверки или стари поправки, част от които съдържат `RAISE EXCEPTION` защита срещу повторно пускане.

## Активни SQL файлове (в главната папка на проекта)
- `schema.sql` — базова снимка на схемата (OneSignal ключът е премахнат).
- `setup_security_hardening_v2.sql` — основна актуална защита (RLS, RPC, bcrypt).
- `setup_audit_fixes_v3.sql` — актуална v3 миграция (`viewer` + финансов ПИН, bcrypt cost 10, `get_worker_live_card`).

## Съдържание на архива
- `setup_deprecated/` — стари `setup_*.sql`, `create_*.sql`, `recreate_*.sql`, `enable_security_rls.sql`, `database_migration.sql`, `old_migration*.sql`.
- `fixes_and_triggers/` — исторически `fix_*.sql`, `add_*.sql`, `update_*.sql`, `drop_*.sql`, тригери и еднократни корекции.
- `checks/` — еднократни диагностични заявки (`check*.sql`, `q*.sql`, `r*.sql`, `t*.sql`, `ms23_*.sql`, `sql_part*.sql`, `query_recent.sql`).
- `dumps/` — стари дъмпове с данни (`data.sql`, `data1.sql`, `data2.sql`, `data3.sql`).

*Преместени чрез `git mv`, за да се запази пълната история в Git.*
