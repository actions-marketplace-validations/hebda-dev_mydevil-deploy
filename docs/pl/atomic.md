# Deploy atomowy (prawie zero-downtime)

MyDevil nie ma wbudowanego trybu konserwacji, a zwykły rsync podmienia pliki po kolei. Z `strategy: atomic`
nowe wydanie jest przygotowywane obok działającego i podmieniane dopiero, gdy jest kompletne:

1. rsync wysyła pliki do `<target>.next/`. Niezmienione pliki są kopiowane na serwerze z działającego
   katalogu (`--copy-dest`), więc przez sieć idą tylko zmiany.
2. Wszystko, co pasuje do `exclude` (np. `uploads/`, `node_modules/`, `.env`), jest kopiowane z działającego wydania
   do nowego, więc wykluczone ścieżki należą do serwera dokładnie jak w trybie domyślnym. Ścieżki z `preserve` też są
   kopiowane, a ich wersja z serwera zastępuje wersję z uploadu.
3. `prepare_command` uruchamia się **wewnątrz `<target>.next/`**, zanim cokolwiek trafi na produkcję —
   np. `npm ci` nie zmienia już `node_modules` pod działającą aplikacją. Jeśli komenda się nie powiedzie,
   działająca strona pozostaje nietknięta.
4. Dwie operacje `mv` podmieniają katalogi: `<target>` → `<target>.prev`, `<target>.next` → `<target>`.
   Strona jest niedostępna tylko pomiędzy nimi (milisekundy). Jeśli druga operacja się nie powiedzie,
   poprzednie wydanie wraca na miejsce.
5. `after_activate_command` uruchamia się w działającym katalogu (np. `php artisan queue:restart`).
   Przy ustawionym `domain` aplikacje Node.js, Python i Ruby są restartowane, a `health_url` odpytuje stronę z runnera, żeby zimnego startu nie
   odczuł pierwszy odwiedzający. Działa to też jak test dymny: odpowiedź musi pasować do `health_expect`
   (domyślnie 2xx/3xx); 5xx jest ponawiane, dopóki aplikacja startuje, a każda inna niezgodność (np. 404 po
   zepsutym deployu) od razu kończy się błędem.

```yaml
      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: s1.mydevil.net
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          target: domains/example.com/public_nodejs
          strategy: atomic
          exclude: |
            .github/
            node_modules/
          preserve: |
            .env
          prepare_command: /usr/local/bin/npm24 ci --omit=dev   # uruchamiane w public_nodejs.next; npm z wersji Node.js strony
          domain: example.com
          health_url: https://example.com/
```

**Zanim to włączysz:**

- **Pliki istniejące tylko na serwerze, które nie są wykluczone, znikają.** Wszystko, co pasuje do `exclude`, jest
  przenoszone; każdy inny plik spoza uploadu znika przy podmianie (zostaje w `.prev` do następnego deployu).
  Najpierw zrób `dry_run`: pokazuje dokładnie, które pliki zostałyby usunięte.
- **Przenoszone dane są kopiowane, nie linkowane**, więc kroki budowania w `.next` nigdy nie zmienią działającego
  wydania. Duże lub często zapisywane katalogi (uploady użytkowników, bazy SQLite) lepiej więc trzymać poza katalogiem
  wydania, np. w `domains/example.com/storage`: są kopiowane przy każdym deployu, a pliki zapisane w nich w trakcie
  deployu trafiają do `.prev` zamiast do nowego wydania.
- **Wzorce `exclude` są ograniczone** w trybie atomowym do liter, cyfr i `. _ @ + - * ? / [ ]`, bo są używane
  w komendzie na serwerze.
- **Żadnych ścieżek bezwzględnych do `.next`.** `prepare_command` działa w `<target>.next`; wszystko, co
  zapisuje bieżącą ścieżkę bezwzględną w generowanych plikach (np. cache konfiguracji frameworków), po
  podmianie wskazywałoby na nieistniejący katalog. Generuj takie cache w trakcie działania aplikacji albo ze ścieżkami względnymi.
- **Miejsce na dysku:** w każdej chwili istnieją najwyżej dwie kopie strony. Wydanie sprzed dwóch deployów jest
  usuwane przed wysyłką, więc w trakcie deployu na serwerze są działająca wersja + `.next`, a po nim działająca + `.prev`.
- **Rollback** do poprzedniego wydania (natychmiastowy, bez uploadu):

  ```bash
  ssh LOGIN@s1.mydevil.net 'cd domains/example.com && mv public_html public_html.failed && mv public_html.prev public_html'
  ```

  Albo ponowny deploy starszego tagu (patrz przykład z release'ami powyżej).
- **Dla aplikacji Node.js, Python i Ruby ustaw `domain`.** Na serwerze MyDevil (sprawdzone w grudniu 2026) strony PHP
  i statyczne serwują nowe wydanie od razu po podmianie, ale aplikacja działa na starym kodzie, dopóki nie zostanie
  zrestartowana; z `domain` restart dzieje się automatycznie.
- **Target musi być samym katalogiem WWW** (np. `domains/example.com/public_html`) albo leżeć poza katalogami WWW.
  Target zagnieżdżony w `public_*` jest odrzucany, bo `.next` i `.prev` byłyby dostępne publicznie.
- **Komendy już działają w nowym wydaniu.** Jeśli przełączasz istniejący workflow na `strategy: atomic`, usuń z
  `prepare_command` i `migrate_command` każde `cd` do działającego katalogu. Inaczej zmieniałyby działającą
  stronę zamiast nowego wydania; akcja odrzuca komendy, które wskazują działający katalog.
- `atomic` oznacza dokładną kopię (jak `delete: true`) i ma to samo zabezpieczenie przed zbyt płytkimi ścieżkami.

## Pierwszy deploy, blokada i znacznik wydania

`strategy: atomic` jest domyślne. Każde wydanie dostaje znacznik `.mydevil-deploy/release.json` (id, czas, wersja
narzędzia, strategia, commit). Katalogu, którego nazwa zaczyna się od kropki, serwer WWW MyDevil nie udostępnia.

- **Pierwszy deploy do katalogu bez znacznika** zatrzymuje się, jeśli katalog ma pliki, i je wymienia: pliki, których
  nie ma w źródle ani w `exclude`, zniknęłyby po drugim deployu. Dopisz do `exclude` to, co serwer ma zachować (np.
  `wp-content/uploads/`), albo raz ustaw `adopt: true`: katalog zostanie najpierw skopiowany do
  `<target>.pre-mydevil-deploy`, którego narzędzie nigdy nie usuwa. Pusty albo nieistniejący katalog niczego nie wymaga.
- **Tylko jeden deploy naraz.** `preflight` tworzy `<target>.lock` (obok katalogu docelowego, nigdy w nim). Drugi deploy
  zatrzymuje się z informacją, kto i od kiedy trzyma blokadę. Blokada znika na końcu, po błędzie i po anulowaniu
  joba. Jeśli przerwany deploy ją zostawił, usuń ją przez `mydevil-deploy unlock --force` (zob. [CLI](cli.md)).
