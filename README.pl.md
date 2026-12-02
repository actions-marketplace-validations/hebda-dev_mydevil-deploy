# MyDevil Deploy — GitHub Action

[English](README.md) | **Polski**

> **Nieoficjalna akcja.** Projekt nie jest tworzony, rekomendowany ani wspierany przez MyDevil.net.
>
> **Linki partnerskie:** linki do MyDevil.net w tej dokumentacji są linkami partnerskimi — jeśli zarejestrujesz się
> przez nie, autor akcji otrzyma prowizję, a Ty otrzymasz 20% zniżki na swoje nowe konto.
>
> **Wersja 0.x.** Do wersji 1.0 nazwy ustawień i wartości domyślne mogą się jeszcze zmienić, ale nigdy po cichu:
> każda taka zmiana jest w [changelogu](CHANGELOG.md) (po angielsku) w sekcji **Breaking**, a ustawienie o zmienionej
> nazwie kończy się błędem z podpowiedzią nowej nazwy.

Akcja GitHub (Node.js) do bezpiecznego deployu kodu z repozytorium na hosting
[MyDevil.net](https://www.mydevil.net/pp/50Z9OOPPVA) przez **rsync + SSH**, z opcjonalnymi komendami
przed i po włączeniu nowych plików oraz restartem aplikacji (`devil www restart`).

**Zero zależności npm.** Akcja używa wyłącznie wbudowanych modułów Node.js oraz
systemowych `ssh` i `rsync` dostępnych na runnerach `ubuntu-*`. Nie ma kroku budowania
ani zbundlowanego `dist/` — kod, który audytujesz w `src/`, to dokładnie kod, który się wykonuje
(~950 linii).

## Funkcje

- **Szybka, precyzyjna synchronizacja:** rsync przez SSH przesyła tylko pliki, których treść się zmieniła.
  Obsługiwane są `delete`, `exclude` i `dry_run` (pokazuje cały plan), `.git` nigdy nie trafia na serwer, a
  [strażnik uploadu](docs/pl/security.md#strażnik-uploadu) nie wpuści do katalogu publicznego plików takich jak
  `.env`, `*.pem` czy `*.sql`.
- **[Deploy atomowy](docs/pl/atomic.md):** każdy deploy to nowe wydanie, przygotowywane w
  `<target>.releases/<id>` i podmieniane dwiema operacjami `mv`. Poprzednie zostają tam (`keep_releases`) do
  natychmiastowego rollbacku, a wykluczone ścieżki, np. `uploads/`, zostają na serwerze tak jak w trybie domyślnym.
- **[Migracje bazy z automatyczną kopią](docs/pl/migrations.md):** działa z każdym narzędziem do migracji
  (Prisma, Knex, Laravel, Django, Alembic, …). MySQL i PostgreSQL są zrzucane tuż przed migracjami,
  a hasła do baz nigdy nie opuszczają serwera.
- **Stworzona dla MyDevil:** `devil www restart` dla aplikacji Node.js, Python i Ruby oraz health check, który
  przy okazji oszczędza pierwszemu odwiedzającemu zimny start.
- **[Deploy z release'ów](docs/pl/releases.md):** przykładowy workflow wdraża po
  opublikowaniu release'u na GitHubie; ponowny deploy starszego tagu to Twój rollback.
- **[Narzędzie wiersza poleceń](docs/pl/cli.md):** ten sam deployment przez `npx`, z własnego komputera albo innego
  systemu CI (GitLab, Bitbucket, …).
- **[Bezpieczeństwo przede wszystkim](docs/pl/security.md):**
  - zero zależności npm,
  - ścisła weryfikacja klucza hosta,
  - brak powłoki na runnerze,
  - klucz jest maskowany w logach i usuwany po deployu,
  - wstrzyknięcie komend workflow przez logi jest zablokowane,
  - każdy parametr jest sprawdzany według listy dozwolonych wartości.
- **[Testy end-to-end](docs/pl/development.md):** testy jednostkowe, lokalne testy end-to-end z prawdziwym rsync oraz testy
  integracyjne na prawdziwym runnerze GitHuba, które automatycznie sprawdzają logi pod kątem wycieków.

## Użycie

Przed pierwszym uruchomieniem utwórz klucz do deployu, zweryfikuj klucz hosta serwera i zapisz oba jako
sekrety środowiska: zobacz [Szybki start](docs/pl/getting-started.md). Potem dodaj workflow:

```yaml
# .github/workflows/deploy.yml
name: deploy

on:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: deploy-production
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    environment:
      name: production
      url: ${{ steps.deploy.outputs.url }}
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false

      # Bez buildu tutaj: kod z pakietów npm nigdy nie może działać w jobie, który ma klucz do deployu.
      # Jeśli potrzebujesz buildu, zrób go w osobnym jobie, jak w „Przykład: deploy przy GitHub Release” niżej.

      - id: deploy
        uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: s1.mydevil.net
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          source: .
          target: domains/example.com/public_nodejs
          exclude: |
            .github/
            node_modules/
            .env
          prepare_command: /usr/local/bin/npm24 ci --omit=dev
          domain: example.com
```

Deploy jest domyślnie [atomowy](docs/pl/atomic.md). Pierwszy deploy na stronę, która ma już pliki, zatrzymuje się i je
wymienia: dopisz do `exclude` to, co serwer ma zachować, albo raz ustaw `adopt: true` (kopia zostaje).
Z `domain` narzędzie przed wysłaniem sprawdza stronę przez `devil www list`, restartuje aplikacje Node.js, Python i
Ruby, a na koniec odpytuje `https://example.com/`. Dla strony statycznej/PHP: `target: domains/example.com/public_html`
(albo bez `target`: `domain` sam go ustali); strony PHP nie są restartowane.
`npm24` oznacza npm tej wersji Node.js, którą wybrałeś dla strony w panelu MyDevil
([dlaczego](docs/pl/getting-started.md#używaj-npm-z-wersji-nodejs-twojej-strony)).

Pełna dokumentacja jest w [`docs/pl/`](docs/pl/index.md) i online pod adresem **<https://mydevil-deploy.hebda.dev/pl/>**.

## Dokumentacja

| Strona | Co zawiera |
|---|---|
| [Szybki start](docs/pl/getting-started.md) | klucz do deployu, klucz hosta, sekrety i pierwszy workflow |
| [Deploy przy GitHub Release](docs/pl/releases.md) | build i deploy w osobnych jobach, tagi wydań, rollback |
| [Deploy atomowy](docs/pl/atomic.md) | wydania prawie bez przestoju w `<target>.releases` |
| [Rollback](docs/pl/rollback.md) | przywrócenie wcześniejszego wydania z CLI albo z workflow |
| [Migracje bazy danych](docs/pl/migrations.md) | migracje z automatyczną kopią MySQL/PostgreSQL |
| [Parametry](docs/pl/inputs.md) | wszystkie inputy i outputy, kolejność kroków, ograniczenia |
| [Narzędzie wiersza poleceń](docs/pl/cli.md) | deploy przez `npx` z własnego komputera albo innego CI, z tą samą walidacją |
| [Plik konfiguracyjny](docs/pl/config.md) | jeden plik JSON ze środowiskami, schematem dla edytorów i źródłem każdej wartości |
| [Model bezpieczeństwa](docs/pl/security.md) | co gwarantuje akcja i jak utwardzić klucz do deployu |
| [Strona dokumentacji](docs/pl/docs-site.md) | jak ta strona jest budowana i wdrażana samą akcją |
| [Rozwój](docs/pl/development.md) | testy, testy integracyjne i sprawdzanie wycieków w logach |

## Wsparcie projektu

Ta akcja jest darmowa i rozwijana w wolnym czasie. Jeśli oszczędza Ci czas, możesz pomóc w jej rozwoju:

- **Daj gwiazdkę repozytorium** — dzięki temu inni użytkownicy MyDevil łatwiej ją znajdą.
- **Załóż konto na MyDevil.net przez [ten link partnerski](https://www.mydevil.net/pp/50Z9OOPPVA).** Dostajesz 20% zniżki na nowe konto,
  a projekt otrzymuje prowizję, bez dodatkowych kosztów dla Ciebie.
- **Zgłaszaj błędy i pomysły** w [Issues](https://github.com/hebda-dev/mydevil-deploy/issues), a formularzem
  **Feedback on 0.x** opowiedz, jak Ci poszło (można po polsku). Problemy z bezpieczeństwem zgłaszaj
  [prywatnie](SECURITY.md).
- **Współtwórz projekt:** pull requesty są mile widziane; zasady i sposób uruchamiania testów są w
  [CONTRIBUTING.md](CONTRIBUTING.md) (po angielsku).
- **Poleć akcję** innym, którzy wdrażają na MyDevil.net.

## Licencja

MIT
