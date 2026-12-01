# Przykład: deploy przy GitHub Release

Deploy tylko po opublikowaniu release'u, zamiast przy każdym pushu do `main`. Workflow buduje
dokładnie kod z tagu release'u, zapisuje tag do `dist/VERSION` i wdraża wynik.

Build i deploy działają w **dwóch jobach**. `npm ci` uruchamia skrypty instalacyjne każdej zależności,
a build uruchamia Twoje narzędzia. Jeśli któreś z nich zostanie przejęte, może na runnerze nadpisać pliki
akcji deployującej i w następnym kroku wykraść klucz. Dlatego job `build` nigdy nie ma dostępu do klucza,
a job `deploy` nie uruchamia żadnego kodu z zależności (zobacz
[Utwardzanie klucza do deployu](security.md#utwardzanie-klucza-do-deployu)).

```yaml
# .github/workflows/deploy-release.yml
name: deploy-release

on:
  release:
    types: [published]
  # Manual (re)deploy of any existing release — also your rollback button.
  workflow_dispatch:
    inputs:
      tag:
        description: 'Release tag to deploy, e.g. v1.2.3'
        required: true
        type: string

permissions:
  contents: read

concurrency:
  group: deploy-production
  cancel-in-progress: false

jobs:
  # Uruchamia npm i build. Nie ma środowiska, więc nigdy nie widzi klucza do deployu.
  build:
    # Pre-release'y (np. v2.0.0-rc.1) nie są wdrażane automatycznie.
    if: github.event_name == 'workflow_dispatch' || !github.event.release.prerelease
    runs-on: ubuntu-latest
    timeout-minutes: 15
    env:
      # Nazwy tagów to dane od użytkownika: przekazuj je przez env, nigdy jako ${{ }} w skryptach run.
      RELEASE_TAG: ${{ inputs.tag || github.event.release.tag_name }}
    steps:
      - name: Check the tag
        run: |
          # Inaczej ręczne uruchomienie mogłoby wdrożyć dowolny tag, także spoza rulesetu v*.
          if [[ ! "$RELEASE_TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]]; then
            echo "::error::Only release tags (vX.Y.Z or vX.Y.Z-suffix) can be deployed"
            exit 1
          fi

      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          ref: refs/tags/${{ env.RELEASE_TAG }}
          persist-credentials: false

      - name: Build
        run: |
          npm ci
          npm run build
          printf '%s\n' "$RELEASE_TAG" > dist/VERSION

      - name: Pack
        # tar zachowuje uprawnienia plików i pliki ukryte (np. .htaccess), czego sam artefakt nie robi.
        run: tar -cf "$RUNNER_TEMP/site.tar" -C dist .

      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: site
          path: ${{ runner.temp }}/site.tar
          retention-days: 1
          if-no-files-found: error

  # Ma klucz do deployu: bez checkout, npm i buildu — tylko pobrane pliki i ta akcja.
  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment: production
    timeout-minutes: 15
    steps:
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          name: site
          path: ${{ runner.temp }}

      - name: Unpack
        run: mkdir site && tar -xf "$RUNNER_TEMP/site.tar" -C site --no-same-owner

      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: s1.mydevil.net
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          source: site
          target: domains/example.com/public_html
```

- **Rollback:** Actions → *deploy-release* → *Run workflow*, podaj wcześniejszy tag (np. `v1.2.2`).
  Wdrożone pliki dokładnie odpowiadają temu release'owi (domyślne `strategy: atomic` podmienia całe wydanie;
  wykluczone ścieżki pozostają nietknięte).
- **Pre-release'y** są automatycznie pomijane; ręczne uruchomienie wdraża dowolny podany tag `vX.Y.Z`.
- **Tylko tagi wydań:** krok *Check the tag* odrzuca wszystko, co nie jest `vX.Y.Z` (opcjonalnie z sufiksem,
  np. `-rc.1`). Reguła środowiska sprawdza gałąź, z której uruchomiono workflow, a nie wdrażany tag, więc bez
  tej kontroli ręczne uruchomienie mogłoby wdrożyć tag utworzony poza rulesetem tagów.
- **Ochrona środowiska:** w *Settings → Environments → production → Deployment branches and tags*
  zezwól na wzorzec tagów `v*` (uruchomienia z release'u) **oraz** gałąź `main` (ręczne uruchomienia startują z gałęzi).
  Dodaj wymaganych reviewerów, jeśli release nie powinien trafić na produkcję bez zatwierdzenia.
- **Ochrona tagów:** dodaj ruleset dla tagów `v*`, żeby tylko maintainerzy mogli tworzyć, przesuwać i usuwać tagi wydań.

**Wariant: deploy gotowego artefaktu z release'u.** Jeśli Twój proces wydawniczy dołącza do release'u
zbudowane archiwum (np. `site.tar.gz`), zastąp kroki *checkout* i *Build* w jobie `build` tym:

```yaml
      # Zamiast checkout + Build w jobie build: archiwum dołączone do release'u.
      - name: Download release asset
        env:
          GH_TOKEN: ${{ github.token }}
        run: |
          gh release download "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" \
            --pattern 'site.tar.gz' --dir "$RUNNER_TEMP"
          mkdir dist
          tar -xzf "$RUNNER_TEMP/site.tar.gz" -C dist --no-same-owner
```

`gh` jest preinstalowany na runnerach GitHuba, a `contents: read` wystarcza do pobrania assetów
z tego samego repozytorium. Krok *Pack* i job `deploy` pozostają bez zmian.
