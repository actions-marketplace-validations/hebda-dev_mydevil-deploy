// `mydevil-deploy init`: asks for each setting with a short explanation and writes a config file
// for `mydevil-deploy --config`. Every answer is checked with the same validators as a deployment,
// so the file it writes is accepted by the CLI. Secrets are never asked for or written.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { resolveSource, validateDomain, validateExcludes, validateHost, validatePort, validateSshHost, validateTarget, validateUsername, validateHealthUrl } from './validate.js';
import { atomicPaths, refersToLiveDir, validateAtomicExcludes, validatePreserve } from './remote/atomic.js';
import { validateBackupDir, validateBackupKeep, validateDbEngine, validateDbIdentifier } from './remote/db.js';
import { DEFAULT_EXCLUDES } from './deploy.js';
import { MddError, detailOf } from './errors.js';

/**
 * Line-based prompter. Works on a terminal and on piped input: lines that arrive before the
 * question is asked are queued, not lost. Throws when the input ends before an answer.
 */
function createPrompter(input, output) {
  const rl = readline.createInterface({ input, output, terminal: Boolean(input.isTTY && output.isTTY) });
  const lines = [];
  let waiting = null;
  let closed = false;
  rl.on('line', (line) => {
    if (waiting) {
      const w = waiting;
      waiting = null;
      w.resolve(line);
    } else lines.push(line);
  });
  let cancelled = false;
  // On a terminal readline catches Ctrl+C itself; without this the prompt would only pause.
  rl.on('SIGINT', () => {
    cancelled = true;
    output.write('\n');
    rl.close();
  });
  const endError = () => new MddError('MDD-601', cancelled ? 'Cancelled — nothing written' : 'Input ended before all questions were answered');
  rl.on('close', () => {
    closed = true;
    if (waiting) waiting.reject(endError());
  });

  function nextLine() {
    if (lines.length > 0) return Promise.resolve(lines.shift());
    if (closed) return Promise.reject(endError());
    return new Promise((resolve, reject) => {
      waiting = { resolve, reject };
    });
  }

  const say = (text = '') => output.write(`${text}\n`);

  /**
   * Asks until `check(answer)` accepts it (it returns the value to keep or throws with the reason).
   * An empty answer means `def` (shown in brackets).
   */
  async function ask({ title, help, def = '', check = (v) => v }) {
    say();
    say(title);
    for (const l of help) say(`  ${l}`);
    for (;;) {
      output.write(`> ${def !== '' ? `[${def}] ` : ''}`);
      const raw = (await nextLine()).trim();
      const answer = raw === '' ? def : raw;
      try {
        return check(answer);
      } catch (e) {
        say(`  ! ${detailOf(e)}`); // asked again: the code adds nothing here
      }
    }
  }

  async function yesNo({ title, help, def = false }) {
    return ask({
      title,
      help,
      def: def ? 'y' : 'n',
      check: (v) => {
        if (/^(y|yes|t|tak)$/i.test(v)) return true;
        if (/^(n|no|nie)$/i.test(v)) return false;
        throw new MddError('MDD-602', 'Answer y or n');
      },
    });
  }

  return { ask, yesNo, say, close: () => rl.close() };
}

/** "a, b ,c" -> ["a", "b", "c"]; "-" -> [] (explicitly nothing). */
function splitList(v) {
  if (v === '-') return [];
  return v
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

/** "domains/example.com/public_nodejs" -> "example.com" (MyDevil layout), otherwise "". */
function domainFromTarget(target) {
  const m = /^(?:\/.*\/)?domains\/([^/]+)\/public_[a-z]+\/?$/.exec(target);
  return m ? m[1] : '';
}

/**
 * Runs the wizard. `validate(settings)` must throw if the CLI would reject the settings
 * (the CLI passes readConfig over its own accessor). Returns the path of the written file.
 */
async function runInit({ input, output, cwd, file, force, validate }) {
  const p = createPrompter(input, output);
  try {
    const out = path.resolve(cwd, file);
    if (!fs.statSync(path.dirname(out), { throwIfNoEntry: false })?.isDirectory()) {
      throw new MddError('MDD-120', `Directory for the config file does not exist: ${path.dirname(out)}`);
    }
    if (fs.existsSync(out) && !force) {
      const overwrite = await p.yesNo({ title: `${out} already exists. Overwrite it?`, help: [] });
      if (!overwrite) throw new MddError('MDD-601', 'Nothing written');
    }

    p.say('Creates a config file for "mydevil-deploy --config". Press Enter to accept the value in [brackets].');
    p.say('No secrets are asked for: the SSH key comes from ssh-agent, --identity or MYDEVIL_SSH_KEY.');

    const s = {};

    // --- Connection -----------------------------------------------------------------------------
    s.host = await p.ask({
      title: 'SSH server (host)',
      help: [
        'The MyDevil server your account is on, e.g. s1.mydevil.net,',
        'or a Host alias from your ~/.ssh/config (local use only, not with MYDEVIL_SSH_KEY).',
      ],
      check: (v) => validateSshHost(v, { allowAlias: true }),
    });
    const port = await p.ask({
      title: 'SSH port (port)',
      help: ['Leave 22 unless your server uses a different one.'],
      def: '22',
      check: (v) => (validatePort(v), v),
    });
    if (port !== '22') s.port = port;
    s.username = await p.ask({
      title: 'Account login (username)',
      help: ['Your MyDevil login; files are uploaded as this user.'],
      check: validateUsername,
    });

    // --- What to upload -------------------------------------------------------------------------
    const source = await p.ask({
      title: 'Local directory to upload (source)',
      help: ['Its contents are uploaded, relative to this directory, e.g. dist for a built site.'],
      def: '.',
      check: (v) => (resolveSource(v, cwd, 'the current directory'), v),
    });
    if (source !== '.') s.source = source;

    // --- How ------------------------------------------------------------------------------------
    const atomic = await p.yesNo({
      title: 'Atomic deployment? (strategy: atomic)',
      def: true,
      help: [
        'The default: uploads a new release into <target>.releases and swaps it in at once; earlier releases stay there',
        'for a quick rollback. Answer n to upload straight into the target. See https://mydevil-deploy.hebda.dev/atomic.html',
      ],
    });
    if (!atomic) s.strategy = 'sync'; // atomic is the default
    if (!atomic) {
      s.delete = await p.yesNo({
        title: 'Delete server files missing from the source? (delete)',
        help: ['Keeps the server an exact copy. Excluded paths (next question) are never deleted.'],
      });
    }

    const exclude = await p.ask({
      title: 'Paths to leave out (exclude)',
      help: [
        'rsync patterns, comma-separated, e.g. node_modules/, .env, uploads/. "-" for none.',
        'On the server they are left alone. .git is always excluded.',
      ],
      def: DEFAULT_EXCLUDES.join(', '),
      check: (v) => {
        const list = splitList(v);
        const all = validateExcludes(list);
        if (atomic) validateAtomicExcludes(all);
        return list;
      },
    });
    if (exclude.join(',') !== DEFAULT_EXCLUDES.join(',')) s.exclude = exclude;

    if (atomic) {
      const preserve = await p.ask({
        title: 'Server files that win over the upload (preserve)',
        help: ['Comma-separated paths relative to the target, e.g. .env. Leave empty for none.'],
        check: (v) => validatePreserve(splitList(v)),
      });
      if (preserve.length > 0) s.preserve = preserve;
    }

    // --- Where ----------------------------------------------------------------------------------
    s.target = await p.ask({
      title: 'Directory on the server (target)',
      help: [
        'Relative to your home directory, e.g. domains/example.com/public_html (PHP/static)',
        'or domains/example.com/public_nodejs (Node.js). It must already exist.',
      ],
      check: (v) => {
        validateTarget(v, { allowDelete: Boolean(s.delete || atomic) });
        if (atomic) atomicPaths(validateTarget(v));
        return v;
      },
    });
    const paths = atomic ? atomicPaths(validateTarget(s.target)) : null;
    const notLiveDir = (name) => (v) => {
      if (v && paths && refersToLiveDir(v, paths)) {
        throw new MddError('MDD-113', `In atomic mode ${name} already runs inside ${paths.releases}/<id>; do not cd into ${paths.live}`);
      }
      return v;
    };

    // --- After the upload -----------------------------------------------------------------------
    s.prepare_command = await p.ask({
      title: 'Command to run on the server after the upload (prepare_command)',
      help: [
        paths
          ? `Runs inside the new release (in ${paths.releases}) before it goes live, e.g. /usr/local/bin/npm24 ci --omit=dev.`
          : `Runs in your home directory, e.g. cd ${s.target.replace(/\/+$/, '')} && /usr/local/bin/npm24 ci --omit=dev.`,
        'Use the npm of the Node.js version chosen for the site in the panel (npm24 for Node.js 24): plain npm is',
        "MyDevil's default Node.js. Leave empty for none. Never put secrets here: keep them in a .env file on the server.",
      ],
      check: notLiveDir('prepare_command'),
    });
    s.migrate_command = await p.ask({
      title: 'Database migration command (migrate_command)',
      help: ['e.g. /usr/local/bin/npx24 prisma migrate deploy or php artisan migrate --force. Leave empty for none.'],
      check: notLiveDir('migrate_command'),
    });

    if (s.migrate_command) {
      const engine = await p.ask({
        title: 'Back up the database before migrating? (db_backup)',
        help: [
          'none, mysql or postgresql. The password is read on the server from ~/.my.cnf or ~/.pgpass.',
        ],
        def: 'none',
        check: (v) => validateDbEngine(v) ?? 'none',
      });
      if (engine !== 'none') {
        s.db_backup = engine;
        s.db_host = await p.ask({
          title: 'Database host (db_host)',
          help: [`e.g. ${engine === 'mysql' ? 'mysql1.mydevil.net' : 'pgsql1.mydevil.net'}.`],
          check: validateHost,
        });
        s.db_name = await p.ask({
          title: 'Database name (db_name)',
          help: ['As shown in the MyDevil panel.'],
          check: (v) => validateDbIdentifier(v, 'db_name'),
        });
        const dbUser = await p.ask({
          title: 'Database user (db_user)',
          help: ['Usually the same as the database name.'],
          def: s.db_name,
          check: (v) => validateDbIdentifier(v, 'db_user'),
        });
        if (dbUser !== s.db_name) s.db_user = dbUser;
        const dir = await p.ask({
          title: 'Backup directory (db_backup_dir)',
          help: ['Relative to your home directory; never inside a public_* web root.'],
          def: 'mydevil-deploy-backups',
          check: validateBackupDir,
        });
        if (dir !== 'mydevil-deploy-backups') s.db_backup_dir = dir;
        const keep = await p.ask({
          title: 'Backups to keep (db_backup_keep)',
          help: ['Older backups of this database are removed.'],
          def: '10',
          check: (v) => (validateBackupKeep(v), v),
        });
        if (keep !== '10') s.db_backup_keep = keep;
      }
    }

    s.after_activate_command = await p.ask({
      title: 'Command to run once the new files are live (after_activate_command)',
      help: [
        paths
          ? `Runs in ${paths.live} after the swap, e.g. php artisan queue:restart. Leave empty for none.`
          : 'Runs in your home directory after the other commands. Leave empty for none.',
      ],
    });

    const domain = domainFromTarget(s.target);
    s.domain = await p.ask({
      title: 'Website (domain)',
      help: [
        'As in the MyDevil panel. Before each deploy the tool checks it with "devil www list",',
        'restarts Node.js, Python and Ruby apps, and checks https://<domain>/ afterwards. "-" for none.',
      ],
      def: domain,
      check: (v) => (v === '-' ? '' : v ? validateDomain(v) : ''),
    });
    s.health_url = await p.ask({
      title: 'URL to check after deploying (health_url)',
      help: [
        'Checked for a 2xx/3xx answer; also spares the first visitor the cold start.',
        s.domain ? `Leave empty to check https://${s.domain}/, "off" to skip.` : 'Leave empty to skip.',
      ],
      check: (v) => (v.toLowerCase() === 'off' ? 'off' : v ? validateHealthUrl(v) : ''),
    });

    // Drop empty and false values: the file holds only what differs from the defaults.
    for (const [k, v] of Object.entries(s)) if (v === '' || v === false) delete s[k];

    try {
      validate(s);
    } catch (e) {
      throw new MddError(e instanceof MddError ? e.code : 'MDD-601', `The answers do not form a valid configuration: ${detailOf(e)}`);
    }

    const json = `${JSON.stringify(s, null, 2)}\n`;
    p.say();
    p.say(json.trimEnd());
    fs.writeFileSync(out, json, { flag: force || fs.existsSync(out) ? 'w' : 'wx' });
    const rel = path.relative(cwd, out) || out;
    p.say();
    p.say(`Written to ${rel}. Next:`);
    p.say(`  1. Make sure ~/.ssh/known_hosts has the verified host key of ${s.host} (https://mydevil-deploy.hebda.dev/getting-started.html).`);
    p.say(`  2. Preview:  mydevil-deploy --config ${rel} --dry-run`);
    p.say(`  3. Deploy:   mydevil-deploy --config ${rel}`);
    return out;
  } finally {
    p.close();
  }
}

export { runInit, domainFromTarget };
