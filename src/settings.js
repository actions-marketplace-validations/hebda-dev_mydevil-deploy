// @ts-check
// The settings registry: every deployment setting once, with its action input, CLI option and short
// descriptions. The CLI's options, --help and config file keys come from here; tests check that action.yml
// and the docs agree with it. Names are the action input names (snake_case; --kebab-case on the CLI).
import { MddError } from './errors.js';

/**
 * @typedef {object} Setting
 * @property {string} name the action input and config file key
 * @property {'string' | 'boolean' | 'list'} type list: one item per line in the action, a repeatable CLI option,
 *   a JSON array in the config file
 * @property {boolean} [secret] never accepted from a config file or the command line
 * @property {{ required: boolean, default: string, description: string }} action the input in action.yml
 * @property {{ short?: string, arg?: string, help: string[] | null } | null} cli the option --<kebab-name>;
 *   help: lines for --help ({defaultExcludes} is filled in), null when listed in a combined line; null when
 *   the setting is not a CLI option
 * @property {{ en: string, pl: string }} summary one line for the docs tables and the init wizard (Markdown)
 */

/** @type {readonly Setting[]} */
const SETTINGS = Object.freeze([
  {
    name: 'host',
    type: 'string',
    action: {
      required: true,
      default: '',
      description:
        'MyDevil SSH server, e.g. s1.mydevil.net',
    },
    cli: { arg: '<host>', help: ['MyDevil SSH server, e.g. s1.mydevil.net, or a Host alias', 'from ~/.ssh/config (not with MYDEVIL_SSH_KEY)'] },
    summary: {
      en: 'e.g. `s1.mydevil.net`',
      pl: 'np. `s1.mydevil.net`',
    },
  },
  {
    name: 'port',
    type: 'string',
    action: {
      required: false,
      default: '22',
      description:
        'SSH port',
    },
    cli: { arg: '<port>', help: ['SSH port (default 22)'] },
    summary: {
      en: 'SSH port',
      pl: 'port SSH',
    },
  },
  {
    name: 'username',
    type: 'string',
    action: {
      required: true,
      default: '',
      description:
        'MyDevil account login',
    },
    cli: { short: 'u', arg: '<login>', help: ['MyDevil account login'] },
    summary: {
      en: 'MyDevil login',
      pl: 'login MyDevil',
    },
  },
  {
    name: 'ssh_private_key',
    type: 'string',
    secret: true,
    action: {
      required: true,
      default: '',
      description:
        'SSH private key (pass it via secrets!). Preferably a dedicated, passphrase-less ed25519 key used only for deployment.',
    },
    cli: null,
    summary: {
      en: 'private key (no passphrase), from `secrets`',
      pl: 'klucz prywatny (bez hasła), z `secrets`',
    },
  },
  {
    name: 'known_hosts',
    type: 'string',
    secret: true,
    action: {
      required: true,
      default: '',
      description:
        'known_hosts entry/entries for the server (pass via secrets or vars). Host key verification is always strict.',
    },
    cli: null,
    summary: {
      en: 'server known_hosts entry/entries',
      pl: 'wpis(y) known_hosts serwera',
    },
  },
  {
    name: 'source',
    type: 'string',
    action: {
      required: false,
      default: '.',
      description:
        'Local directory (relative to GITHUB_WORKSPACE) to upload. Its contents are uploaded.',
    },
    cli: { arg: '<dir>', help: ['Local directory to upload, inside the current directory (default .)'] },
    summary: {
      en: 'directory in the workspace; its **contents** are uploaded',
      pl: 'katalog w workspace; wysyłana jest jego **zawartość**',
    },
  },
  {
    name: 'target',
    type: 'string',
    action: {
      required: true,
      default: '',
      description:
        'Target directory on the server, relative to $HOME (e.g. domains/example.com/public_nodejs) or absolute.',
    },
    cli: { arg: '<dir>', help: ['Target directory on the server, relative to $HOME or absolute'] },
    summary: {
      en: 'server directory, relative to `$HOME` or absolute',
      pl: 'katalog na serwerze, względny do `$HOME` lub absolutny',
    },
  },
  {
    name: 'delete',
    type: 'boolean',
    action: {
      required: false,
      default: 'false',
      description:
        'Delete files on the server that do not exist in the source (rsync --delete).',
    },
    cli: { help: ['Delete files on the server that do not exist in the source'] },
    summary: {
      en: 'delete files missing from the source (`--delete-after`)',
      pl: 'usuń pliki nieobecne w źródle (`--delete-after`)',
    },
  },
  {
    name: 'exclude',
    type: 'list',
    action: {
      required: false,
      default: '.github/\n',
      description:
        'rsync --exclude patterns, one per line. Setting this replaces the default list. .git is always excluded; patterns starting with !, + or - (rsync rule syntax) are rejected.',
    },
    cli: { arg: '<pattern>', help: ['rsync --exclude pattern; repeatable. Replaces the default ({defaultExcludes});', '.git is always excluded'] },
    summary: {
      en: 'rsync patterns, one per line; replaces the default. `.git` is **always** excluded; patterns starting with `!`, `+` or `-` (rsync rule syntax) are rejected',
      pl: 'wzorce rsync, po jednym w linii; zastępują domyślne. `.git` jest wykluczany **zawsze**; wzorce zaczynające się od `!`, `+` lub `-` (składnia reguł rsync) są odrzucane',
    },
  },
  {
    name: 'atomic',
    type: 'boolean',
    action: {
      required: false,
      default: 'false',
      description:
        'Upload to "<target>.next" (unchanged files are copied on the server), run post_deploy_command there, then swap it with the live directory. The previous release is kept in "<target>.prev". Paths matching exclude are copied over from the live release (they belong to the server, as in the default mode); other files that exist only on the server are dropped. Exclude patterns may then only contain letters, digits and . _ @ + - * ? / [ ]. The target must not be nested inside a web root (public_*).',
    },
    cli: { help: ['Upload to <target>.next and swap it in (previous kept in <target>.prev)'] },
    summary: {
      en: 'upload to `<target>.next`, then swap directories — see [Atomic deployments](atomic.md)',
      pl: 'wysyłka do `<target>.next`, potem podmiana katalogów — patrz [Deploy atomowy](atomic.md)',
    },
  },
  {
    name: 'preserve',
    type: 'list',
    action: {
      required: false,
      default: '',
      description:
        'Atomic mode only: paths relative to target whose server copy replaces the uploaded one (e.g. .env), one per line. Excluded paths are carried over automatically.',
    },
    cli: { arg: '<path>', help: ['Atomic mode: server copy of this path wins (e.g. .env); repeatable'] },
    summary: {
      en: 'atomic mode: paths whose server copy replaces the uploaded one (e.g. `.env`), one per line; excluded paths are carried over automatically',
      pl: 'tryb atomowy: ścieżki, których wersja z serwera zastępuje wersję z uploadu (np. `.env`), po jednej w linii; wykluczone ścieżki są przenoszone automatycznie',
    },
  },
  {
    name: 'warmup_url',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Optional URL requested from the runner after deployment (and restart) to trigger the cold start; redirects are followed and the final response must be 2xx/3xx. 5xx is retried (the app may still be starting); 4xx fails at once.',
    },
    cli: { arg: '<url>', help: ['Request this URL afterwards (cold start + smoke test)'] },
    summary: {
      en: 'URL requested after deployment to trigger the cold start; must answer 2xx/3xx (5xx retried, 4xx fails at once)',
      pl: 'URL odpytywany po deployu, żeby wywołać zimny start; musi zwrócić 2xx/3xx (5xx ponawiane, 4xx od razu błąd)',
    },
  },
  {
    name: 'dry_run',
    type: 'boolean',
    action: {
      required: false,
      default: 'false',
      description:
        'Only show what would change (rsync --dry-run); post-deploy commands are skipped.',
    },
    cli: { short: 'n', help: ['Only show what would change'] },
    summary: {
      en: 'preview changes only',
      pl: 'tylko podgląd zmian',
    },
  },
  {
    name: 'post_deploy_command',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Optional command run on the server after syncing (e.g. "cd domains/example.com/public_nodejs && /usr/local/bin/npm24 ci --omit=dev"; use the npm of the Node.js version the site runs). In atomic mode it runs inside the new release directory before the swap, so it must not cd into the live directory. Never interpolate untrusted GitHub context data or secrets here — keep secrets in a .env file on the server!',
    },
    cli: { arg: '<cmd>', help: ['e.g. "/usr/local/bin/npm24 ci --omit=dev"'] },
    summary: {
      en: 'command run on the server after syncing (atomic mode: inside `<target>.next`, before the swap)',
      pl: 'komenda wykonywana na serwerze po synchronizacji (tryb atomowy: w `<target>.next`, przed podmianą)',
    },
  },
  {
    name: 'migrate_command',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Optional command that applies database migrations on the server (e.g. "/usr/local/bin/npx24 prisma migrate deploy", "php artisan migrate --force"). Runs after post_deploy_command; in atomic mode inside the new release, before the swap. Never interpolate untrusted GitHub context data or secrets here — keep secrets in a .env file on the server!',
    },
    cli: { arg: '<cmd>', help: ['e.g. "/usr/local/bin/npx24 prisma migrate deploy"'] },
    summary: {
      en: 'migration command run on the server — see [Database migrations](migrations.md)',
      pl: 'komenda migracji uruchamiana na serwerze — patrz [Migracje bazy danych](migrations.md)',
    },
  },
  {
    name: 'db_backup',
    type: 'string',
    action: {
      required: false,
      default: 'none',
      description:
        'Back up the database right before migrate_command: none, mysql or postgresql. Credentials are read on the server from ~/.my.cnf or ~/.pgpass, never passed through GitHub.',
    },
    cli: { arg: '<engine>', help: ['none | mysql | postgresql — backup right before migrations'] },
    summary: {
      en: '`mysql` or `postgresql`: dump the database right before `migrate_command`',
      pl: '`mysql` lub `postgresql`: zrzut bazy tuż przed `migrate_command`',
    },
  },
  {
    name: 'db_host',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Database host for the backup, e.g. mysql1.mydevil.net or pgsql1.mydevil.net.',
    },
    cli: { help: null },
    summary: {
      en: 'e.g. `mysql1.mydevil.net`, `pgsql1.mydevil.net`',
      pl: 'np. `mysql1.mydevil.net`, `pgsql1.mydevil.net`',
    },
  },
  {
    name: 'db_name',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Database name for the backup.',
    },
    cli: { help: null },
    summary: {
      en: 'database name',
      pl: 'nazwa bazy',
    },
  },
  {
    name: 'db_user',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Database user for the backup (defaults to db_name).',
    },
    cli: { help: null },
    summary: {
      en: 'database user',
      pl: 'użytkownik bazy',
    },
  },
  {
    name: 'db_backup_dir',
    type: 'string',
    action: {
      required: false,
      default: 'mydevil-deploy-backups',
      description:
        'Backup directory relative to the home directory; must not be inside a web root (public_*).',
    },
    cli: { help: null },
    summary: {
      en: 'relative to the home directory, never inside `public_*`',
      pl: 'względem katalogu domowego, nigdy w `public_*`',
    },
  },
  {
    name: 'db_backup_keep',
    type: 'string',
    action: {
      required: false,
      default: '10',
      description:
        'Number of newest backups of this database to keep.',
    },
    cli: { help: null },
    summary: {
      en: 'newest backups to keep per database',
      pl: 'liczba najnowszych kopii każdej bazy do zachowania',
    },
  },
  {
    name: 'restart_domain',
    type: 'string',
    action: {
      required: false,
      default: '',
      description:
        'Optional: domain to restart with "devil www restart <domain>".',
    },
    cli: { arg: '<domain>', help: ['Run "devil www restart <domain>"'] },
    summary: {
      en: '`devil www restart <domain>`',
      pl: '`devil www restart <domena>`',
    },
  },
]);

/** @param {string} name */
const flag = (name) => name.replace(/_/g, '-');

/**
 * @param {string} name
 * @returns {Setting}
 */
function setting(name) {
  const s = SETTINGS.find((x) => x.name === name);
  if (!s) throw new MddError('MDD-902', `Unknown setting: ${name}`);
  return s;
}

/** Settings a --config file may contain. */
const CONFIG_KEYS = new Set(SETTINGS.filter((s) => !s.secret).map((s) => s.name));
/** Settings that must never come from a config file (it tends to end up in the repository). */
const SECRET_KEYS = new Set(SETTINGS.filter((s) => s.secret).map((s) => s.name));

export { SETTINGS, setting, flag, CONFIG_KEYS, SECRET_KEYS };
