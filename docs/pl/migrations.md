# Migracje bazy danych

`migrate_command` uruchamia na serwerze narzędzie do migracji Twojego projektu, więc działa z każdym
frameworkiem i każdą bazą dostępną w MyDevil (MySQL, PostgreSQL, MongoDB, …). Sama akcja nigdy nie łączy się
z bazą i nigdy nie widzi jej hasła.

| Narzędzie | `migrate_command` |
|------|-------------------|
| Prisma | `npx prisma migrate deploy` |
| Knex | `npx knex migrate:latest` |
| Laravel | `php artisan migrate --force` |
| Symfony / Doctrine | `php bin/console doctrine:migrations:migrate --no-interaction` |
| Django | `python manage.py migrate --noinput` |
| Alembic | `alembic upgrade head` |
| migrate-mongo | `npx migrate-mongo up` |

Na MyDevil wywołuj `npx` z wersji Node.js Twojej strony, np. `/usr/local/bin/npx24 prisma migrate deploy`
([dlaczego](getting-started.md#używaj-npm-z-wersji-nodejs-twojej-strony)).

Komenda działa bez terminala i bez wejścia: narzędzie, które prosi o potwierdzenie, zakończy się błędem zamiast
się zawiesić, więc używaj trybu nieinteraktywnego (jak wyżej). Dane dostępowe do bazy zwykle pochodzą z pliku
`.env` aplikacji na serwerze — w trybie atomowym dodaj go do `preserve`.

## Kopia zapasowa przed migracjami

MyDevil codziennie robi kopie plików, ale kopię bazy danych można dostać tylko przez kontakt z supportem.
Z `db_backup` akcja zrzuca bazę **tuż przed** `migrate_command`; jeśli zrzut się nie uda, migracje się nie uruchomią.

```yaml
      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: s1.mydevil.net
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          target: domains/example.com/public_nodejs
          strategy: atomic
          preserve: |
            .env
          prepare_command: /usr/local/bin/npm24 ci --omit=dev
          migrate_command: /usr/local/bin/npx24 prisma migrate deploy
          db_backup: mysql
          db_host: mysql1.mydevil.net
          db_name: m1111_app
          db_user: m1111
          domain: example.com
          health_url: https://example.com/
```

Jednorazowa konfiguracja na serwerze — hasło zostaje tam i nigdy nie przechodzi przez GitHuba:

- **MySQL** — `~/.my.cnf` (`chmod 600 ~/.my.cnf`):

  ```ini
  [client]
  user=m1111
  password=TWOJE_HASLO_DO_BAZY
  ```

- **PostgreSQL** — `~/.pgpass` (`chmod 600 ~/.pgpass`; inaczej PostgreSQL zignoruje plik):

  ```
  pgsql1.mydevil.net:5432:p1111_app:p1111_app:TWOJE_HASLO_DO_BAZY
  ```

Kopie trafiają do `~/mydevil-deploy-backups/<db_name>-<czas UTC>.sql.gz` (MySQL, `mysqldump --single-transaction
--routines --triggers --no-tablespaces`) lub `.dump` (PostgreSQL, `pg_dump --format=custom`). Katalog nie może
leżeć w katalogu WWW, pliki mają uprawnienia `600`, a zostaje tylko `db_backup_keep` najnowszych zrzutów każdej
bazy. Ścieżka jest dostępna jako output `db_backup_file`. Kopia kończy się błędem, jeśli `~/.my.cnf` lub
`~/.pgpass` mogą odczytać albo zmienić inni użytkownicy. Zrzuty MySQL nie zawierają instrukcji GTID
(`--set-gtid-purged=OFF`), więc można je przywrócić na zwykłym koncie hostingowym.

> **Dane osobowe:** zrzuty są przechowywane bez szyfrowania na tym samym koncie co baza, a codzienne kopie
> katalogu domowego wykonywane przez MyDevil trzymają je przez 14 dni — dłużej, niż sugeruje `db_backup_keep`.
> Jeśli baza zawiera dane osobowe, uwzględnij te kopie w procedurach retencji i usuwania danych (np. RODO)
> albo przenoś zrzuty do zaszyfrowanego magazynu.

Przywracanie (na serwerze, z katalogu domowego):

```bash
gunzip -c mydevil-deploy-backups/m1111_app-20261129-153000123Z.sql.gz | mysql --host=mysql1.mydevil.net --user=m1111 m1111_app
```

```bash
pg_restore --host=pgsql1.mydevil.net --username=p1111_app --no-password --clean --if-exists --dbname=p1111_app mydevil-deploy-backups/p1111_app-20261129-153000123Z.dump
```

Jeśli migracja się nie powiedzie, komunikat błędu zawiera dokładną komendę przywracania dla tego uruchomienia.

Przywracanie odtwarza tabele zapisane w kopii, z danymi z chwili jej wykonania. Nie usuwa tego, co powstało
później: tabela dodana przez nieudaną migrację zostaje (obie komendy kończą się bez błędu), więc usuń ją
ręcznie, jeśli kolejna próba migracji miałaby ją utworzyć od nowa. Wiersze zapisane przez działającą stronę
po wykonaniu kopii znikną z odtworzonych tabel.

## Kolejność i zasady bezpieczeństwa

- **Tryb atomowy (zalecany):** migracje działają wewnątrz nowego wydania, *przed* podmianą. Jeśli się nie
  powiodą, nowe wydanie nie jest aktywowane, a poprzednie zostaje na produkcji. Schemat może być jednak
  częściowo zmieniony — MySQL nie wycofuje DDL (`ALTER TABLE`, …) — i do tego służy kopia zapasowa.
- **Tryb domyślny:** migracje działają po synchronizacji plików, więc nowy kod przez chwilę działa na starym
  schemacie. Przy migracjach używaj `strategy: atomic`.
- **Pisz migracje zgodne wstecz** (expand → deploy → contract): najpierw dodawaj kolumny i tabele, stare usuwaj
  w kolejnym wydaniu. W trakcie podmiany — i po rollbacku kodu do wcześniejszego wydania — poprzednia wersja kodu działa na
  nowym schemacie. Rollback kodu nie cofa zmian w bazie.
- **Nigdy nie uruchamiaj dwóch deployów naraz:** zostaw grupę `concurrency` z przykładowych workflow.
- **Nie anuluj uruchomienia w trakcie migracji.** Anulowanie zamyka połączenie, ale zdalna komenda może działać dalej.
- **MongoDB:** `migrate_command` działa, ale wbudowana kopia zapasowa obsługuje tylko MySQL i PostgreSQL.
