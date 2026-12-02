// @ts-check
// Texts of check and doctor in English and Polish (decisions D9 and M3-D13). Error codes and the rest of the CLI
// stay in English. {name} in a text is replaced by the value of that name; test/doctor.test.js checks that both
// languages have every text with the same names.

/** @typedef {'en' | 'pl'} Lang */

const MESSAGES = Object.freeze({
  'summary': {
    en: '{ok} ok, {warning} warning(s), {error} error(s)',
    pl: '{ok} ok, ostrzeżenia: {warning}, błędy: {error}',
  },
  'config.ok': { en: 'Settings from {where} are valid', pl: 'Ustawienia z {where} są poprawne' },
  'preset.ok': { en: 'Preset {id} is the newest version', pl: 'Preset {id} to najnowsza wersja' },
  'preset.newer': { en: 'Preset {id}: a newer version, {newest}, is available', pl: 'Preset {id}: jest nowsza wersja, {newest}' },
  'preset.newer.fix': {
    en: 'Read what changed on the Presets page, then set "preset": "{newest}" when ready; {id} keeps working.',
    pl: 'Przeczytaj, co się zmieniło, na stronie Presety, a potem ustaw "preset": "{newest}"; {id} dalej działa.',
  },
  'runtime.ok': { en: '{name} {version} is on MyDevil, supported until {eol}', pl: '{name} {version} jest na MyDevil, wspierany do {eol}' },
  'runtime.newer': { en: '{name} {version} is on MyDevil, supported until {eol}; {newest} is supported longer', pl: '{name} {version} jest na MyDevil, wspierany do {eol}; {newest} jest wspierany dłużej' },
  'runtime.soon': { en: '{name} {version} reaches its end of life on {eol} (in {days} days)', pl: '{name} {version} kończy wsparcie {eol} (za {days} dni)' },
  'runtime.past': { en: '{name} {version} reached its end of life on {eol}', pl: '{name} {version} nie jest wspierany od {eol}' },
  'runtime.fix': {
    en: 'Set runtime.{name} to {newest} and the same version for the website in the MyDevil panel.',
    pl: 'Ustaw runtime.{name} na {newest} i tę samą wersję dla strony w panelu MyDevil.',
  },
  'workflow.ok': { en: '{count} workflow step(s) pin mydevil-deploy to a commit SHA', pl: 'Kroki workflow z mydevil-deploy przypięte do SHA commita: {count}' },
  'workflow.tag': { en: '{file} uses mydevil-deploy@{ref}, not a commit SHA', pl: '{file} używa mydevil-deploy@{ref}, a nie SHA commita' },
  'workflow.tag.fix': {
    en: 'Pin the action to a full commit SHA with a "# vX.Y.Z" comment: a tag can be moved to other code.',
    pl: 'Przypnij akcję do pełnego SHA commita z komentarzem „# vX.Y.Z”: tag można przesunąć na inny kod.',
  },
  'ssh.ok': { en: 'Connected to {host} as {user}; the host key matches', pl: 'Połączenie z {host} jako {user}; klucz hosta się zgadza' },
  'site.ok': { en: 'Website {domain}: type {type}, directory {target}', pl: 'Strona {domain}: typ {type}, katalog {target}' },
  'bin.ok': { en: 'Runtime binaries on the server: {list}', pl: 'Binarki runtime’ów na serwerze: {list}' },
  'bin.missing': { en: 'Missing on the server: {list}', pl: 'Brak na serwerze: {list}' },
  'bin.missing.fix': {
    en: 'Choose a runtime version the server has (mydevil-deploy check lists them), or ask MyDevil support.',
    pl: 'Wybierz wersję runtime’u, którą serwer ma (pokazuje je mydevil-deploy check), albo zapytaj wsparcie MyDevil.',
  },
  'target.managed': { en: '{target}: deployed by mydevil-deploy', pl: '{target}: wdrożony przez mydevil-deploy' },
  'target.exists': { en: '{target} exists; with strategy sync or adopt its files may stay', pl: '{target} istnieje; przy strategy sync albo adopt jego pliki mogą zostać' },
  'target.new': { en: '{target} does not exist yet or is empty; the first deployment fills it', pl: '{target} jeszcze nie istnieje albo jest pusty; pierwszy deploy go wypełni' },
  'target.unmanaged': { en: '{target} holds files that mydevil-deploy did not deploy ({entries})', pl: '{target} zawiera pliki, których nie wdrożył mydevil-deploy ({entries})' },
  'lock.free': { en: 'No deployment holds the lock', pl: 'Żaden deploy nie trzyma blokady' },
  'lock.held': { en: '{lock} is held ({owner})', pl: 'Blokada {lock} jest zajęta ({owner})' },
  'lock.held.fix': {
    en: 'Wait for that deployment to end; if it was killed, run mydevil-deploy unlock --force.',
    pl: 'Poczekaj na koniec tamtego deployu; jeśli został przerwany, uruchom mydevil-deploy unlock --force.',
  },
  'releases.ok': { en: '{count} kept release(s), {size} MB in {dir}', pl: 'Zachowane wydania: {count}, {size} MB w {dir}' },
  'releases.failed': { en: 'Failed release(s) kept: {ids}', pl: 'Zachowane nieudane wydania: {ids}' },
  'releases.failed.fix': {
    en: 'The next deployment removes failed releases first; look into them before that if you need to.',
    pl: 'Następny deploy usuwa nieudane wydania w pierwszej kolejności; jeśli trzeba, obejrzyj je wcześniej.',
  },
  'disk.ok': { en: '{free} MB free on the account’s disk', pl: 'Wolne miejsce na dysku konta: {free} MB' },
  'disk.low': { en: 'Only {free} MB free on the account’s disk; a deployment needs about {need} MB', pl: 'Tylko {free} MB wolnego miejsca na dysku konta; deploy potrzebuje około {need} MB' },
  'disk.low.fix': {
    en: 'Lower keep_releases, move large data to shared paths, or free some space on the account.',
    pl: 'Zmniejsz keep_releases, przenieś duże dane do ścieżek wspólnych albo zwolnij miejsce na koncie.',
  },
  'shared.php': {
    en: 'PHP reads {dir} only when php_openbasedir lists it; that cannot be read over SSH (see Shared paths)',
    pl: 'PHP czyta {dir} tylko wtedy, gdy obejmuje go php_openbasedir; tego nie da się odczytać przez SSH (zob. Ścieżki wspólne)',
  },
});

/**
 * The language: --lang when given, otherwise Polish when the locale (LC_ALL, LC_MESSAGES, LANG) is Polish.
 *
 * @param {string | undefined} flag
 * @param {NodeJS.ProcessEnv} env
 * @returns {Lang}
 */
function chooseLang(flag, env) {
  if (flag === 'en' || flag === 'pl') return flag;
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || '';
  return /^pl\b|^pl_/i.test(locale) ? 'pl' : 'en';
}

/**
 * @param {Lang} lang
 * @param {keyof typeof MESSAGES} key
 * @param {Record<string, string | number>} [vars]
 * @returns {string}
 */
function t(lang, key, vars = {}) {
  return MESSAGES[key][lang].replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
}

export { MESSAGES, chooseLang, t };
