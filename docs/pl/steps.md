# Kroki wdrożenia

Każde wdrożenie wykonuje te same kroki w tej samej kolejności. Krok albo się wykonuje, albo jest pomijany z
podanym powodem, a log pokazuje jedno i drugie: na GitHubie każdy wykonany krok to zwijana grupa, CLI wypisuje
linię nagłówka.

| # | Krok | Co dziś robi | Pomijany, gdy |
|---|---|---|---|
| 1 | `preflight` | na razie nic (tu będą sprawdzenia przed jakąkolwiek zmianą na serwerze) | na razie zawsze |
| 2 | `upload` | rsync do katalogu docelowego albo do `<target>.next` w [trybie atomowym](atomic.md) | nigdy |
| 3 | `shared` | tryb atomowy: kopiuje wykluczone ścieżki i ścieżki `preserve` z działającego wydania do nowego | `strategy: sync` |
| 4 | `prepare` | uruchamia `prepare_command` (tryb atomowy: w nowym wydaniu, zanim zostanie włączone) | `prepare_command` nie jest ustawione |
| 5 | `migrate` | [kopia bazy](migrations.md), jeśli ustawiono `db_backup`, potem `migrate_command` | `migrate_command` nie jest ustawione |
| 6 | `activate` | tryb atomowy: włącza nowe wydanie dwiema zmianami nazwy | `strategy: sync` (pliki działają od razu po wysłaniu) |
| 7 | `after_activate` | uruchamia `after_activate_command` (tryb atomowy: w działającym katalogu, po podmianie) | `after_activate_command` nie jest ustawione |
| 8 | `restart` | `devil www restart <restart_domain>` | `restart_domain` nie jest ustawione |
| 9 | `health` | odpytuje `health_url` i sprawdza odpowiedź według `health_expect` (5xx i błędy sieci są ponawiane, każda inna niezgodność od razu kończy się błędem) | `health_url` nie jest ustawione |
| 10 | `cleanup` | podaje wynik | nigdy |

Nieudany krok kończy wdrożenie: jego grupa zamyka się z [kodem błędu](errors.md), a kolejne kroki się nie
wykonują. W trybie atomowym błąd przed `activate` nie dotyka działającej strony.

Przy `dry_run` wykonuje się tylko `upload`, jako podgląd; pozostałe kroki są pomijane.

Przykład wyjścia CLI:

```text
    preflight: skipped (no checks yet)
==> upload (2/10)
Deploy: dist/ -> s1.mydevil.net:domains/example.com/public_html/
…
    upload: done in 2.4 s
    shared: skipped (only in atomic mode)
```
