# Presety

Preset zawiera ustawienia dla popularnego rodzaju strony, więc w pliku konfiguracyjnym zostaje tylko to, co
twoje:

```json
{
  "$schema": "https://mydevil-deploy.hebda.dev/schema/v1.json",
  "preset": "node@1",
  "host": "s1.mydevil.net",
  "username": "login",
  "known_hosts": "s1.mydevil.net ssh-ed25519 AAAA…",
  "domain": "example.com"
}
```

## Jak działają presety

- **Zawsze z wersją.** `"preset": "node@1"`, nigdy samo `"node"`. Opublikowana wersja nigdy się nie zmienia,
  więc aktualizacja mydevil-deploy nie zmieni twojego deployu. Ulepszenia przychodzą jako nowa wersja
  (`node@2`), którą wybierasz sam.
- **Twoje ustawienia wygrywają.** Preset leży tuż nad wartościami wbudowanymi: plik, jego środowisko oraz
  opcje wiersza poleceń i parametry w workflow mają pierwszeństwo (zob. [Która wartość wygrywa](config.md#która-wartość-wygrywa)).
  `config print --show-origin` oznacza jego wartości jako `preset node@1`.
- **Wersje runtime'ów.** Preset wybiera wersję Node.js, PHP albo Pythona dla swoich poleceń, przez
  [placeholdery](config.md#wersje-runtimeów-i-placeholdery). Własne `runtime` zmienia tę wersję, np.
  `"runtime": { "php": "8.3" }` przy `php@1`.
- **Typ strony jest sprawdzany.** Przy `domain` deploy zatrzymuje się przed wysyłką, jeśli strona w panelu
  MyDevil ma inny typ niż ten, dla którego jest preset ([MDD-410](errors.md#mdd-410)).
- `preset` stoi na najwyższym poziomie pliku i obowiązuje we wszystkich środowiskach.

## `static@1`

Strona budowana w workflow (Vite, Astro, Hugo…) i serwowana jako zwykłe pliki z `public_html`. Zbuduj ją we
wcześniejszym kroku joba; wysyłana jest zawartość `dist/`.

| Ustawienie | Wartość |
|---|---|
| typ strony | `php` |
| `source` | `dist` |

## `php@1`

Strona PHP w `public_html`. Gdy projekt ma `composer.json`, zależności są instalowane na serwerze z
`composer.lock`, wybranym PHP, więc `vendor/` nigdy nie jest wysyłany. W panelu MyDevil ustaw stronie tę samą
wersję PHP co w `runtime.php`: Composer instaluje pakiety dla tej wersji, a jego sprawdzenie platformy zatrzymuje
stronę działającą na innej.

| Ustawienie | Wartość |
|---|---|
| typ strony | `php` |
| `runtime` | `php` `8.4` |
| `exclude` | `.github/`, `vendor/` |
| `prepare_command` | `if test -f composer.json; then {composer} install --no-dev --optimize-autoloader --no-interaction; fi` |

## `node@1`

Aplikacja Node.js (strona typu „Node.js”, w `public_nodejs`). Zależności są instalowane na serwerze przez npm
wybranej wersji Node.js, a po podmianie `devil` restartuje aplikację. W panelu MyDevil wybierz tę samą wersję
Node.js co w `runtime.node`: moduły natywne są budowane dla tej wersji.

| Ustawienie | Wartość |
|---|---|
| typ strony | `nodejs` |
| `runtime` | `node` `24` |
| `exclude` | `.github/`, `node_modules/` |
| `prepare_command` | `{npm} ci --omit=dev` |

Aplikacja potrzebuje `package-lock.json` (dla `npm ci`). Jeśli wymaga budowania (TypeScript, Next.js), zbuduj
ją w workflow i wyślij wynik albo dodaj budowanie do własnego `prepare_command`, np.
`{npm} ci && {npm} run build && {npm} prune --omit=dev`.

## `wordpress-theme@1` i `wordpress-plugin@1`

Jeden motyw albo wtyczka istniejącej strony WordPress, wysyłane do własnego katalogu. Ten katalog leży w web
roocie, więc jest synchronizowany na miejscu (`strategy: sync`), a nie podmieniany jako wydanie. `target` jest
wymagany i musi wskazywać katalog motywu albo wtyczki: domyślny katalog strony byłby całym web rootem.

| Ustawienie | Wartość |
|---|---|
| typ strony | `php` |
| `strategy` | `sync` |
| `exclude` | `.github/`, `node_modules/` |
| `target` | wymagany, np. `domains/example.com/public_html/wp-content/themes/<nazwa>` |

`wordpress-plugin@1` ma te same ustawienia, z `target` w rodzaju
`domains/example.com/public_html/wp-content/plugins/<nazwa>`. Dodaj `delete: true`, żeby usuwać pliki, których
motyw albo wtyczka już nie ma.

## `laravel@1`

Aplikacja Laravel w `public_html`. Wysyłana jest cała aplikacja, a `.htaccess` w jej katalogu głównym (tworzony
na serwerze, jeśli nie ma go w repozytorium) kieruje każde żądanie do `public/`, więc `.env`, `vendor/` i
`storage/` nie są dostępne z sieci. Zależności są instalowane na serwerze wybranym PHP; migracje idą przed
podmianą, cache po niej.

| Ustawienie | Wartość |
|---|---|
| typ strony | `php` |
| `runtime` | `php` `8.4` |
| `exclude` | `.github/`, `vendor/`, `node_modules/`, `.env` |
| `shared` | `storage/`, `.env` |
| `prepare_command` | `{composer} install --no-dev --optimize-autoloader --no-interaction && if test -f .htaccess; then :; else printf '%s\n' 'RewriteEngine On' 'RewriteRule ^(?!public/)(.*)$ public/$1 [L]' > .htaccess; fi` |
| `migrate_command` | `{php} artisan migrate --force` |
| `after_activate_command` | `{php} artisan config:cache && {php} artisan route:cache && {php} artisan view:cache && {php} artisan queue:restart` |

Przed pierwszym deployem:

1. Ustaw w panelu MyDevil wersję PHP strony na `runtime.php` (8.4), tak jak przy `php@1`.
2. Umieść produkcyjny `.env` na serwerze w `domains/example.com/public_html.shared/.env` (prawa `600`).
   Lokalny `.env` nigdy nie jest wysyłany.
3. Pozwól PHP czytać katalog wspólny: `php_openbasedir`, jak w [Ścieżkach wspólnych](atomic.md#ścieżki-wspólne).
   Pierwszy deploy wypisze dokładne polecenie.
4. Zbuduj zasoby front-endu (Vite) w workflow przed deployem; `public/build/` jest wysyłany razem z resztą.

Kopię bazy przed migracjami dodasz przez `db_backup` (zob. [Migracje bazy danych](migrations.md)).

## Jeszcze niezweryfikowane na serwerze

Układ `wordpress@1` jest sprawdzony na serwerze MyDevil: pliki wydania i uploady przez link do katalogu wspólnego
są serwowane, podlinkowany `wp-config.php` nie jest, a PHP czyta katalog wspólny, gdy `php_openbasedir` go
obejmuje (pokazane na `laravel@1`). Całej strony WordPress nie wdrożono jeszcze tym presetem, więc wypróbuj go
najpierw na subdomenie testowej.

## `wordpress@1`

Cała strona WordPress w repozytorium: rdzeń, motywy i wtyczki. `wp-config.php` i `wp-content/uploads/` zostają
na serwerze, wspólne dla wszystkich wydań, a lokalne kopie nigdy nie są wysyłane. Pierwszy deploy do
istniejącej strony (z `adopt`) bierze oba z niej.

| Ustawienie | Wartość |
|---|---|
| typ strony | `php` |
| `exclude` | `.github/`, `wp-config.php`, `wp-content/uploads/`, `wp-content/cache/`, `wp-content/upgrade/` |
| `shared` | `wp-content/uploads/`, `wp-config.php` |

Każdy deploy podmienia kod, więc zmiany zrobione w panelu administracyjnym znikną przy następnym. WordPressa,
motywy i wtyczki instaluj i aktualizuj w repozytorium, a aktualizacje z panelu wyłącz w `wp-config.php`:
`define('DISALLOW_FILE_MODS', true);`. Tak jak przy Laravelu PHP potrzebuje `php_openbasedir` dla katalogu
wspólnego.
