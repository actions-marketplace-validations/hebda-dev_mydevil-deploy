# Parametry

| Parametr              | Wymagany | Domyślnie            | Opis |
|-----------------------|----------|----------------------|------|
| `host`                | tak      |                      | np. `s1.mydevil.net` |
| `port`                | nie      | `22`                 | |
| `username`            | tak      |                      | login MyDevil |
| `ssh_private_key`     | tak      |                      | klucz prywatny (bez hasła), z `secrets` |
| `known_hosts`         | tak      |                      | wpis(y) known_hosts serwera |
| `source`              | nie      | `.`                  | katalog w workspace; wysyłana jest jego **zawartość** |
| `target`              | tak      |                      | katalog na serwerze, względny do `$HOME` lub absolutny |
| `delete`              | nie      | `false`              | usuń pliki nieobecne w źródle (`--delete-after`) |
| `exclude`             | nie      | `.github/`           | wzorce rsync, po jednym w linii; zastępują domyślne. `.git` jest wykluczany **zawsze**; wzorce zaczynające się od `!`, `+` lub `-` (składnia reguł rsync) są odrzucane |
| `atomic`              | nie      | `false`              | wysyłka do `<target>.next`, potem podmiana katalogów — patrz [Deploy atomowy](atomic.md) |
| `preserve`            | nie      |                      | tryb atomowy: ścieżki, których wersja z serwera zastępuje wersję z uploadu (np. `.env`), po jednej w linii; wykluczone ścieżki są przenoszone automatycznie |
| `warmup_url`          | nie      |                      | URL odpytywany po deployu, żeby wywołać zimny start; musi zwrócić 2xx/3xx (5xx ponawiane, 4xx od razu błąd) |
| `dry_run`             | nie      | `false`              | tylko podgląd zmian |
| `post_deploy_command` | nie      |                      | komenda wykonywana na serwerze po synchronizacji (tryb atomowy: w `<target>.next`, przed podmianą) |
| `migrate_command`     | nie      |                      | komenda migracji uruchamiana na serwerze — patrz [Migracje bazy danych](migrations.md) |
| `db_backup`           | nie      | `none`               | `mysql` lub `postgresql`: zrzut bazy tuż przed `migrate_command` |
| `db_host`             | przy kopii |                    | np. `mysql1.mydevil.net`, `pgsql1.mydevil.net` |
| `db_name`             | przy kopii |                    | nazwa bazy |
| `db_user`             | nie      | `db_name`            | użytkownik bazy |
| `db_backup_dir`       | nie      | `mydevil-deploy-backups` | względem katalogu domowego, nigdy w `public_*` |
| `db_backup_keep`      | nie      | `10`                 | liczba najnowszych kopii każdej bazy do zachowania |
| `restart_domain`      | nie      |                      | `devil www restart <domena>` |

Kolejność: rsync → `post_deploy_command` → `db_backup` → `migrate_command` → `restart_domain` → `warmup_url`
(tryb atomowy: rsync → `preserve` → `post_deploy_command` → `db_backup` → `migrate_command` → podmiana →
`restart_domain` → `warmup_url`). Błąd na dowolnym etapie przerywa deploy.

Output: `db_backup_file` — ścieżka kopii bazy wykonanej przed migracjami (względem katalogu domowego).
Anulowanie workflow zatrzymuje lokalny proces `rsync`/`ssh` i zamyka połączenie: zdalna część rsync kończy się
razem z nim, ale długo działająca komenda zdalna (np. `npm ci`) może trwać, dopóki nie spróbuje czegoś wypisać;
komenda, która nic nie wypisuje, działa do końca. Tymczasowy klucz i tak zostaje usunięty, a w trybie atomowym
nowa wersja nie zostaje aktywowana.

## Ograniczenia

- **Tryb domyślny nie jest atomowy.** Pliki są podmieniane po kolei, więc w trakcie działania rsync strona może
  przez chwilę serwować mieszankę starych i nowych plików. Usuwanie (`delete: true`) następuje dopiero po przesłaniu
  wszystkich plików. Użyj [`atomic: true`](atomic.md), żeby podmieniać kompletne wydanie.
- **Pliki są porównywane po zawartości** (`rsync --checksum`), więc przy każdym deployu obie strony czytają
  wszystkie pliki. Dla typowych stron to szybkie, a przesyłane i logowane są tylko pliki, których treść się zmieniła.
- **Katalog docelowy musi istnieć.** rsync nie tworzy brakujących katalogów nadrzędnych —
  MyDevil tworzy `domains/<domena>/public_*` przy dodaniu domeny w panelu.
- **Tylko runnery Linux/macOS** (zalecany `ubuntu-latest`). Na Windowsie akcja od razu kończy się błędem.
