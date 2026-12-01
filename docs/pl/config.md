# Plik konfiguracyjny

Jeden plik, `mydevil-deploy.json`, trzyma ustawienia projektu. CLI czyta go przez `--config` (`-c`), a `init` go
tworzy; czyta go też [akcja](#w-github-actions). Kluczami są [nazwy parametrów](inputs.md) w `snake_case`, a listy mogą być tablicami.

```json
{
  "$schema": "https://mydevil-deploy.hebda.dev/schema/v1.json",
  "host": "s1.mydevil.net",
  "username": "login",
  "known_hosts": "s1.mydevil.net ssh-ed25519 AAAA…",
  "source": "dist",
  "exclude": [".github/", "node_modules/"],
  "environments": {
    "production": { "domain": "example.com" },
    "staging": { "domain": "staging.example.com", "keep_releases": "1" }
  }
}
```

```bash
npx --yes mydevil-deploy@1.0.0 -c mydevil-deploy.json --env staging --dry-run
```

## Co może się w nim znaleźć

- **Każdy parametr oprócz klucza prywatnego.** `ssh_private_key` jest odrzucany, bo plik ma trafić do
  repozytorium. Odrzucane są też parametry tylko dla akcji (`command`, `rollback_to`): CLI ma na nie polecenia.
- **`known_hosts` może w nim być.** Klucz hosta jest publiczny, a trzymany w repozytorium przypina serwer dla
  każdego deployu. `--known-hosts` i `MYDEVIL_KNOWN_HOSTS` mają pierwszeństwo.
- **`$schema`** wskazuje edytorom [JSON Schema](https://mydevil-deploy.hebda.dev/schema/v1.json): edytor podpowiada
  wtedy klucze i opisuje każdy z nich. Schemat jest też w paczce npm (`schema/v1.json`).
- **Nieznany klucz to błąd**, z najbliższą nazwą jako podpowiedzią (`helth_url` → czy chodziło o `health_url`?),
  więc literówka nie wyłączy po cichu żadnego ustawienia.

## Środowiska

`environments` to nazwane zestawy ustawień, które nadpisują poziom główny: strona testowa na subdomenie, drugi
serwer, konto testowe. Wybierasz je przez `--env <nazwa>`. Plik z jednym środowiskiem używa go bez `--env`. Przy
kilku `--env` jest wymagane: domyślne środowisko mogłoby wdrożyć na niewłaściwą stronę. Nazwy składają się z
małych liter, cyfr, `-` i `_`.

## Która wartość wygrywa

Od najsilniejszej do najsłabszej:

1. opcja w wierszu poleceń albo parametr ustawiony w workflow;
2. wybrane środowisko;
3. poziom główny pliku;
4. wartość wbudowana.

`config print --show-origin` pokazuje wynik i źródło każdej wartości:

```bash
npx --yes mydevil-deploy@1.0.0 config print -c mydevil-deploy.json --env staging --show-origin
```

```text
# environment: staging
host          s1.mydevil.net                  file
domain        staging.example.com             env:staging
keep_releases 1                               env:staging
port          22                              default
…
```

Bez `--show-origin` wypisuje połączone ustawienia jako JSON. `config validate` sprawdza wszystko, co da się
sprawdzić bez połączenia (przy problemie kończy się kodem 1 i [kodem błędu](errors.md)). Oba przyjmują `--json`.

## W GitHub Actions

Akcja czyta `mydevil-deploy.json` z workspace, jeśli istnieje (parametr `config` wskazuje inny plik, który wtedy
musi istnieć), a `env` wybiera środowisko. W workflow musi zostać tylko klucz:

```yaml
      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          env: production
```

Parametr ustawiony w workflow wygrywa z plikiem. Parametr pominięty albo ustawiony na pusty tekst nigdy nie
przykrywa wartości z pliku. Log podaje plik, pierwsze 12 znaków jego SHA-256 i środowisko, więc da się potem
sprawdzić, z której wersji ustawień korzystał deploy.

## Traktuj go jak kod

Plik decyduje o tym, jakie polecenia wykonają się na serwerze, tak samo jak workflow. Przeglądaj jego zmiany
w ten sam sposób: chroń go przez `CODEOWNERS` i ochronę gałęzi, tak jak `.github/workflows/`.
