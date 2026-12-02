# Model bezpieczeństwa

Co robi akcja:

- **Brak zależności zewnętrznych** — nawet `@actions/core` jest zastąpione ~40 liniami kodu.
  CI sprawdza, że `package.json` nie ma `dependencies`. Jedyne devDependencies to narzędzie do sprawdzania typów
  (`typescript`, `@types/node`), używane tylko w jobie CI bez sekretów i nigdy nie trafiające do użytkowników.
- **Ścisła weryfikacja hosta**: `StrictHostKeyChecking=yes`, tylko podany `known_hosts`
  (`GlobalKnownHostsFile=/dev/null`), `UpdateHostKeys=no`.
- **Izolacja SSH**: `-F /dev/null` (ignoruje konfigurację runnera), `IdentitiesOnly=yes`,
  `IdentityAgent=none`, `BatchMode=yes`, brak haseł/keyboard-interactive, brak forwardingu.
- **Klucz na dysku tylko na czas deployu**: katalog `0700` w `RUNNER_TEMP`, plik `0600`
  tworzony z `O_EXCL`, usuwany w `finally`, przy `SIGINT/SIGTERM` oraz dodatkowo w kroku `post`.
- **Maskowanie**: każda linia klucza jest rejestrowana przez `::add-mask::`.
- **Bez powłoki**: wszystkie procesy uruchamiane przez `spawn(..., { shell: false })` z tablicą
  argumentów. Procesy potomne dostają minimalne środowisko (`PATH`, `HOME`, `LANG`) —
  zmienne `INPUT_*` z sekretami nie są dziedziczone.
- **Hasła do baz nigdy nie przechodzą przez GitHuba**: kopia zapasowa odczytuje je na serwerze z `~/.my.cnf` / `~/.pgpass`,
  zrzuty są prywatne (`umask 077`) i nigdy nie mogą trafić do katalogu WWW.
- **Walidacja wejść whitelistą**: host, domena, użytkownik, port, ścieżka docelowa
  (bez `..`, `~`, spacji i metaznaków; żaden fragment nie zaczyna się od `-`).
- **Bezpiecznik `delete`**: `delete: true` jest odrzucane dla płytkich ścieżek
  (np. `domains` czy `/usr/home/login`), żeby literówka nie wyczyściła konta.
- **`.git` nigdy nie jest wysyłany**, nawet jeśli nadpiszesz `exclude` — katalog `.git` w katalogu WWW
  ujawnia kod źródłowy i całą jego historię.
- **Plik konfiguracyjny nigdy nie jest wysyłany** (`mydevil-deploy.json` w katalogu głównym `source` oraz plik
  podany przez `--config` / `config`, jeśli leży w `source`): zawiera login, serwer i domeny. Kopię, która
  została na serwerze po wcześniejszym wysłaniu, usuwa następne wdrożenie z `delete`, a do nowego wydania
  atomowego ona nie przechodzi.
- **Klucze zabezpieczone hasłem są wykrywane** od razu (formaty OpenSSH i PEM), z czytelnym błędem.
- **Źródło w obrębie workspace**: `source` po rozwiązaniu symlinków musi leżeć w `GITHUB_WORKSPACE`.
- **`--safe-links`**: symlinki wskazujące poza wysyłane drzewo są pomijane.
- **Strażnik uploadu**: pliki wyglądające na sekrety nie trafią przypadkiem do katalogu publicznego — patrz
  [Strażnik uploadu](#strażnik-uploadu).
- **Żadnych plików zapisywalnych dla grupy i innych** (`--chmod=go-w`): każdy wysyłany plik i katalog traci
  prawo zapisu dla grupy i pozostałych. Lokalny `umask 002` (775/664) nie pozwoli więc innym użytkownikom
  z grupy na serwerze zmieniać Twojej strony. Prawa wykonywania zostają.
- **Ochrona logów**: wyjście `rsync`/`ssh`, także wyjście błędów, jest otoczone
  `::stop-commands::<losowy token>`, więc np. plik nazwany `::add-mask::…` lub wynik zdalnej komendy nie wykona
  komendy workflow. Ścieżki pokazywane w logu (`source`) nie mogą zawierać znaków sterujących.

Co musisz zrobić Ty:

1. **Przypnij akcję do pełnego SHA commita**, nie do taga/brancha.
2. Używaj **dedykowanego klucza** tylko do deployu, z opcjami `restrict` i `expiry-time` w `authorized_keys`.
   Jeżeli możesz, użyj osobnego konta/serwera dla produkcji.
   Pamiętaj, że klucz daje **pełny dostęp powłoki do konta MyDevil** (pliki, bazy, `devil`): kto może zmieniać
   Twoje workflow albo gałąź `main`, w praktyce kontroluje konto hostingowe.
3. Trzymaj sekrety w **Environment** z regułami ochrony — według sekcji
   [Utwardzanie klucza do deployu](#utwardzanie-klucza-do-deployu) poniżej.
4. Ustaw `permissions: contents: read` i `persist-credentials: false` w checkout.
5. **Nie uruchamiaj deployu na `pull_request_target`** ani dla PR-ów z forków — kod z forka
   miałby dostęp do klucza.
6. **Nie wstawiaj niezaufanych danych do `prepare_command`** (np. `${{ github.event.head_commit.message }}`,
   tytułów PR, nazw gałęzi) — to klasyczny *script injection*. Jest to komenda powłoki
   wykonywana na serwerze z założenia; traktuj ją jak kod.
7. Pamiętaj, że to, co trafia do `source`, ląduje na serwerze — wyklucz `.env`, klucze itp.
   [Strażnik uploadu](#strażnik-uploadu) wyłapuje typowe nazwy, ale nie każdy sekret. Z własnego komputera
   [`--source-git`](cli.md#wysyłka-ostatniego-commita) wysyła tylko to, co jest w commicie.
8. **Przekazuj klucz wyłącznie jako sekret** (`${{ secrets.… }}`), nigdy przez output kroku ani zwykłą zmienną:
   runner wypisuje parametry `with:` każdego kroku, a automatycznie maskowane są tylko sekrety.
9. **Nie wstawiaj sekretów aplikacji do `prepare_command` ani `migrate_command`.** W logu GitHuba są
   maskowane, ale na współdzielonym serwerze linia poleceń może być widoczna na liście procesów. Trzymaj je
   w pliku `.env` na serwerze (w trybie atomowym dodaj go do `preserve`).
   Wszystko, co leży w `public_html`, można pobrać przez HTTP. MyDevil blokuje pliki zaczynające się od kropki,
   takie jak `.env` (HTTP 403), ale każdą inną nazwę (`config.local`, `secrets.json`, `config.php.bak`)
   pobierze każdy. Przy `public_html` trzymaj pliki z sekretami poza katalogiem WWW
   (np. `domains/example.com/.env`) albo nadaj im nazwę zaczynającą się od kropki. W `public_nodejs`
   serwowany jest tylko podkatalog `public/`.
10. **Wybieraj runnery GitHuba.** Na runnerze self-hosted klucz jest zapisywany w `RUNNER_TEMP` (uprawnienia `600`)
    na czas deployu, więc inne joby działające jako ten sam użytkownik systemu mogłyby go odczytać. Używaj
    jednorazowych (ephemeral) runnerów self-hosted i nigdy runnerów self-hosted dla publicznych repozytoriów.
11. Podatności zgłaszaj prywatnie — patrz [SECURITY.md](../../SECURITY.md).

## Granice zaufania

Skąd pochodzi każda wartość, gdzie jest sprawdzana i co może zrobić ktoś, kto ją kontroluje. Zasady modułów
stojące za tą tabelą są w [Architekturze](architecture.md#moduły-i-granice-zaufania).

| Wartość | Skąd pochodzi | Gdzie jest sprawdzana | Kto ją kontroluje, może |
|---|---|---|---|
| Klucz prywatny | sekret CI (`ssh_private_key`, `MYDEVIL_SSH_KEY`) albo Twój ssh-agent | `src/ssh.js`: format, brak hasła; maskowany linia po linii | wszystko, na co klucz pozwala na serwerze: nawet z `restrict` to pełna powłoka na koncie |
| Ustawienia (`host`, `target`, `exclude`, `shared`, …) | workflow, opcje CLI, plik konfiguracyjny w repozytorium, preset | `src/validate.js`, `src/remote/*.js`: listy dozwolonych znaków; każda ścieżka zdalna jest sprawdzana ponownie przy budowaniu skryptu | wybrać serwer i katalogi; nic spoza dozwolonych znaków nie trafia do skryptu |
| `prepare_command`, `migrate_command`, `after_activate_command` | to samo albo preset | niesprawdzane: to z założenia komendy powłoki | uruchomić dowolną komendę na serwerze. Traktuj je, workflow i plik konfiguracyjny jak kod |
| `known_hosts` | workflow, `MYDEVIL_KNOWN_HOSTS`, plik konfiguracyjny, Twój `known_hosts` | `src/ssh.js`: format; ssh ściśle sprawdza według niego serwer | skierować deploy na inny serwer; klucz loguje się wtedy tam i tam trafiają Twoje pliki |
| Pliki z `source` | repozytorium albo Twój katalog | [strażnik uploadu](#strażnik-uploadu), `.git` i plik konfiguracyjny nigdy niewysyłane, `--safe-links` | umieścić dowolny plik na stronie |
| Wyjście serwera (`devil`, skrypty) | konto MyDevil | `src/remote/devil.js` i `src/remote/atomic.js` czytają je według stałych formatów; w surowej postaci trafia do logu tylko wewnątrz stop-commands; narzędzie cytuje jego fragmenty (właściciela blokady, identyfikatory i czasy wydań, błąd `mkdir`) we własnych komunikatach, ze znakami sterującymi zastąpionymi, więc cytat nigdy nie zaczyna linii logu | zmienić to, co narzędzie wie o koncie; nigdy to, co uruchamia się lokalnie |
| Odpowiedź health checka | strona | tylko status i tekst | przepuścić deploy albo wywołać rollback |

Kto może zmienić workflow, plik konfiguracyjny albo wdrażaną gałąź, ten kontroluje konto hostingowe: chroń je
jak klucz ([Utwardzanie klucza do deployu](#utwardzanie-klucza-do-deployu)).

## Strażnik uploadu

Zanim cokolwiek zmieni się na serwerze, `preflight` ustala listę plików, które poszłyby na serwer (lokalny
`rsync --dry-run` z tymi samymi regułami `exclude`), i sprawdza ich nazwy:

| Pliki | W katalogu publicznym | Gdzie indziej |
|---|---|---|
| `.env`, `.env.*`, `*.env`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.kdbx`, `id_rsa` i inne prywatne klucze SSH, `.npmrc`, `.pypirc`, `.netrc`, `.pgpass`, `.my.cnf`, `.git-credentials`, `.dockercfg`, `auth.json` Composera (obok `composer.json` albo w katalogu głównym `source`), `*.tfstate`, `*.tfstate.backup`, `*.sql`, `*.sqlite`, `*.sqlite3`, `*.dump` (także spakowane), `*.bak`, `*~`; bez względu na wielkość liter | **błąd** `MDD-302`, deploy się zatrzymuje | ostrzeżenie |
| `.env.example`, `.env.sample`, `.env.dist`, `.env.template` | ostrzeżenie | ostrzeżenie |
| `*.map` (mapy źródeł ujawniają kod) | ostrzeżenie | — |

Katalog publiczny to taki, który serwuje serwer WWW: wszystko w `public_html` oraz `public/` aplikacji
Node.js, Python albo Ruby (`public_nodejs`, `public_python`, `public_ruby`). Strażnik ocenia to po ścieżce
`target`; przy innym katalogu docelowym tylko ostrzega.

Jeśli plik ma trafić na serwer, wpisz go do `allow_files`, po jednym wzorcu w linii, względem `source`:
`*` pasuje w obrębie nazwy, `**` przez katalogi, a wzorzec bez `/` pasuje do nazwy w dowolnym katalogu.

```yaml
allow_files: |
  public/.well-known/*.pem
```

`dry_run` pokazuje ustalenia strażnika bez zatrzymywania, razem z resztą planu.

## Utwardzanie klucza do deployu

Klucz do deployu daje powłokę na koncie hostingowym, a na MyDevil kod strony (PHP/Node.js) działa jako to
samo konto: **kto może wgrywać pliki do katalogu strony, może zrobić wszystko, co konto.** Żadne
ograniczenie po stronie serwera tego w pełni nie zmienia, więc najskuteczniejsza ochrona to dopilnowanie,
żeby klucz w ogóle nie wyciekł z GitHuba. Poniższe kroki to robią, od najważniejszego.

[`init`](cli.md#konfiguracja-projektu-przez-init) stosuje je za ciebie: nowy klucz na każde środowisko, `restrict`
i termin ważności w `authorized_keys`, klucz prywatny tylko w sekrecie środowiska (przekazany przez stdin, nigdy
niewyświetlany) i [`doctor`](doctor.md), który ostrzega przed wygaśnięciem klucza. Reguły ochrony środowiska
nadal ustawiasz sam.

**1. Trzymaj klucz w środowisku (environment), nigdy w sekretach repozytorium.**
Sekrety repozytorium są dostępne dla każdego uruchomienia workflow na dowolnej gałęzi: każdy z prawem
zapisu może wypchnąć gałąź ze zmienionym workflow, który wypisze klucz. Sekrety środowiska trafiają tylko do
jobów, które spełniają jego reguły.

- Settings → Environments → **New environment** `production`.
- **Deployment branches and tags** → *Selected branches and tags* → dodaj `main`. Jeśli deployujesz przy
  wydaniach, dodaj też wzorzec tagów `v*` (a `main` zostaw dla ręcznych rollbacków). Wypchnięcia z innych
  gałęzi nigdy nie dostaną klucza.
- **Required reviewers** → dodaj siebie (lub zespół), zaznacz **Prevent self-review** przy pracy w zespole
  i zostaw odznaczone **Allow administrators to bypass**. Każdy deploy czeka wtedy na zatwierdzenie w zakładce
  Actions. Wymagani recenzenci są dostępni w repozytoriach publicznych, a w prywatnych w planach
  GitHub Pro/Team/Enterprise.
- Dodaj tu `MYDEVIL_SSH_KEY`, `MYDEVIL_KNOWN_HOSTS` i `MYDEVIL_USER`, a kopie na poziomie repozytorium
  usuń (Settings → Secrets and variables → Actions → *Repository secrets*).

**2. Chroń gałąź i tagi, którym ufa środowisko.**
Reguła środowiska mówi „tylko `main`” albo „tylko tagi `v*`”, więc zabezpiecz je regułami
(Settings → Rules → Rulesets):

- Ruleset gałęzi `main`: wymagany pull request (w zespole z zatwierdzającą recenzją), blokada force push
  i usuwania.
- Ruleset tagów `v*` (jeśli deployujesz przy wydaniach): tworzenie, zmiana i usuwanie tylko dla opiekunów
  z listy bypass. Bez tego każdy z prawem zapisu może utworzyć pasujący tag.

**3. Ogranicz workflow do minimum.**

- Uruchamiaj tylko na `push` do `main`, `release: published` albo `workflow_dispatch`. **Nigdy** na
  `pull_request_target` i nie dodawaj `pull_request` do workflow deployu.
- Ustaw `environment: production` w jobie deployu, `permissions: contents: read` na górze i
  `persist-credentials: false` w checkout (jak w [przykładach](getting-started.md#4-workflow)).
- Przypinaj każdą akcję do pełnego SHA commita. Dependabot (ekosystem `github-actions`) utrzymuje
  przypięcia aktualne.
- **Nigdy nie buduj w jobie z deployem.** `npm ci`, `composer install` i narzędzia do buildu uruchamiają cudzy
  kod, a każdy krok joba może zmienić pliki akcji pobranych przez ten job, także tej. Przejęta zależność
  mogłaby przepisać akcję, zanim się uruchomi, i wykraść klucz. Buduj w jobie bez `environment:`, przekaż wynik
  jako artefakt (spakowany `tar`), a w jobie z deployem uruchamiaj tylko tę akcję, jak w
  [przykładzie z release'em](releases.md).
- Dodaj wpis w `CODEOWNERS` dla `.github/workflows/` (np. `/.github/workflows/ @twoj-login`) i włącz
  **Require review from Code Owners** w rulesecie `main`, żeby zmiany workflow zawsze wymagały Twojej recenzji.
  Jeśli jesteś jedynym opiekunem, dodaj siebie do listy bypass rulesetu, bo GitHub nie liczy zatwierdzenia
  autora zmian.

**4. Ustaw wygasanie klucza i rotuj go.**
OpenSSH na MyDevil obsługuje `expiry-time` (sprawdzone na OpenSSH 9.9). Wybierz datę ok. 90 dni do przodu:

```
restrict,expiry-time="20270301" ssh-ed25519 AAAA... github-deploy-example.com-2026-12
```

Rotacja bez przestoju:

1. Wygeneruj nowy klucz z nowym komentarzem (`…-2027-03`).
2. Dodaj go jako **nową linię** w `authorized_keys` z kolejną datą wygaśnięcia.
3. Podmień `MYDEVIL_SSH_KEY` w środowisku i uruchom deploy.
4. Usuń starą linię.

Ustaw przypomnienie w kalendarzu na tydzień przed datą wygaśnięcia. Wygasły klucz kończy deploy błędem
`Permission denied (publickey)`.

**5. Jeden klucz na stronę i repozytorium.**
Nadaj każdemu kluczowi komentarz z nazwą repozytorium i domeny. Wyciek dotyczy wtedy jednej linii
w `authorized_keys`, którą usuniesz bez wpływu na pozostałe deploye. Co jakiś czas przejrzyj ten plik
i usuń linie, których nie rozpoznajesz.

**6. Zabezpiecz konta wokół.**

- Włącz uwierzytelnianie dwuskładnikowe na GitHubie, a w organizacji wymagaj go od wszystkich członków
  (Organization settings → Authentication security).
- Prawo zapisu do repozytorium dawaj tylko osobom, które go potrzebują: wystarczy ono do zmiany workflow,
  a przez nie do joba z deployem.
- Włącz uwierzytelnianie dwuskładnikowe dla panelu MyDevil (`devil 2fa`). Chroni ono tylko logowanie
  hasłem: logowanie kluczem SSH, także kluczem do deployu, nie pyta o kod (sprawdzone na MyDevil). Deploy
  działa więc z włączonym 2FA, ale wykradzionego klucza 2FA nie zatrzyma, dlatego sam klucz nadal
  potrzebuje `restrict` i `expiry-time`.

Co na runnerach GitHuba **niewiele daje**: `from="…"` w `authorized_keys`. Zakresy IP runnerów GitHuba są
duże i wspólne dla wszystkich użytkowników GitHub Actions, więc zezwolenie na nie wpuszcza prawie każdego.
Ma to sens tylko przy self-hosted runnerze ze stałym adresem IP.
