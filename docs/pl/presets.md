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
`composer.lock`, wybranym PHP, więc `vendor/` nigdy nie jest wysyłany.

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
