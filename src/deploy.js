// Deployment flow shared by the GitHub Action (src/main.js) and the CLI (bin/mydevil-deploy.js).
// Nothing in here knows where the settings came from or how output is reported: every validation
// rule lives in readConfig(), every step in deploy(), so the two front ends cannot drift apart.
import path from 'node:path';
import { validateDomain, validateExcludes, validateHealthExpect, validateHealthUrl, validateHost, validatePort, validateSshHost, validateStrategy, validateTarget, validateUsername } from './validate.js';
import { buildRsyncArgs } from './rsync.js';
import { atomicCarryOverScript, atomicPaths, atomicPrepareScript, atomicPreserveScript, atomicSwapScript, refersToLiveDir, validateAtomicExcludes, validatePreserve } from './remote/atomic.js';
import { backupTimestamp, dbBackupScript, dbRestoreHint, validateBackupDir, validateBackupKeep, validateDbEngine, validateDbIdentifier } from './remote/db.js';
import { MddError, detailOf } from './errors.js';
import { parseWwwList, findSite, defaultTarget, RESTARTABLE } from './remote/devil.js';
import { lockAcquireScript, lockReleaseScript, lockForceReleaseScript, markerScript, adoptionCheckScript, adoptScript } from './remote/guard.js';
import { randomToken } from './ssh.js';
import { runSteps, stepLogger } from './steps.js';

const DEFAULT_EXCLUDES = ['.github/'];

/**
 * Validates all deployment settings. `get` reads settings by their action input name
 * (e.g. "prepare_command"): get.str(name, { required }), get.bool(name), get.list(name).
 * get.list returns null when the setting was not given at all (the default exclude list applies).
 * Does not touch the file system or the server; SSH credentials and the source directory are
 * resolved by the caller.
 */
function readConfig(get, { allowHostAlias = false } = {}) {
  const host = validateSshHost(get.str('host', { required: true }), { allowAlias: allowHostAlias });
  const port = validatePort(get.str('port') || '22');
  const user = validateUsername(get.str('username', { required: true }));
  const del = get.bool('delete');
  const dryRun = get.bool('dry_run');
  const adopt = get.bool('adopt');
  const strategy = validateStrategy(get.str('strategy'));
  const atomic = strategy === 'atomic';
  if (atomic && del) {
    throw new MddError('MDD-123', 'delete works only with strategy: sync; with strategy: atomic the new release replaces the old one anyway');
  }
  const domainRaw = get.str('domain');
  const domain = domainRaw ? validateDomain(domainRaw) : '';
  const restart = validateRestart(get.str('restart'));
  if (restart === 'true' && !domain) throw new MddError('MDD-124', 'restart: true needs domain (the website to restart)');
  const targetRaw = get.str('target');
  if (!targetRaw && !domain) throw new MddError('MDD-101', 'Missing required setting: target (or domain, to use the website\'s public directory)');
  const excludes = validateExcludes(get.list('exclude') ?? DEFAULT_EXCLUDES);
  const preserve = validatePreserve(get.list('preserve') ?? []);
  if (preserve.length > 0 && !atomic) throw new MddError('MDD-111', 'preserve can only be used with strategy: atomic');
  const prepareCmd = get.str('prepare_command');
  const afterCmd = get.str('after_activate_command');
  // health_url: "off" disables the check; without a value, a domain is checked at https://<domain>/.
  const healthRaw = get.str('health_url');
  const healthUrl =
    healthRaw.toLowerCase() === 'off' ? '' : healthRaw ? validateHealthUrl(healthRaw) : domain ? `https://${domain}/` : '';
  const healthExpect = validateHealthExpect(get.str('health_expect'));

  // Migrations: any tool, run on the server. Optional database backup right before them.
  const migrateCmd = get.str('migrate_command');

  if (atomic) validateAtomicExcludes(excludes);
  const dbEngine = validateDbEngine(get.str('db_backup'));
  let db = null;
  if (dbEngine) {
    if (!migrateCmd) throw new MddError('MDD-114', 'db_backup requires migrate_command');
    const name = validateDbIdentifier(get.str('db_name', { required: true }), 'db_name');
    db = {
      engine: dbEngine,
      host: validateHost(get.str('db_host', { required: true })),
      db: name,
      user: validateDbIdentifier(get.str('db_user') || name, 'db_user'),
      dir: validateBackupDir(get.str('db_backup_dir') || 'mydevil-deploy-backups'),
      keep: validateBackupKeep(get.str('db_backup_keep') || '10'),
    };
  }

  const cfg = {
    host, port, user, target: '', del, dryRun, strategy, atomic, adopt, paths: null, excludes, preserve,
    prepareCmd, migrateCmd, afterCmd, db, domain, restart, healthUrl, healthExpect,
  };
  // Without target, the target (and everything that depends on it) is set in preflight from the website.
  if (targetRaw) setTarget(cfg, targetRaw);
  return cfg;
}

/**
 * Sets the target and checks everything that depends on it, before anything changes on the server.
 * Atomic mode always replaces the whole directory, so it gets the same depth guard as delete.
 */
function setTarget(cfg, raw) {
  cfg.target = validateTarget(raw, { allowDelete: cfg.del || cfg.atomic });
  cfg.paths = cfg.atomic ? atomicPaths(cfg.target) : null;
  if (cfg.paths) {
    for (const [name, cmd] of [['prepare_command', cfg.prepareCmd], ['migrate_command', cfg.migrateCmd]]) {
      if (cmd && refersToLiveDir(cmd, cfg.paths)) {
        throw new MddError('MDD-113',
          `${name} refers to the live directory ${cfg.paths.live}. In atomic mode it already runs inside ` +
            `${cfg.paths.next} (the new release); remove the cd/path to the live directory from the command.`,
        );
      }
    }
  }
}

/** restart: auto (by site type), true or false. */
function validateRestart(raw) {
  const v = raw.trim().toLowerCase() || 'auto';
  if (!['auto', 'true', 'false'].includes(v)) throw new MddError('MDD-124', `restart must be auto, true or false, not "${raw}"`);
  return v;
}

/**
 * Runs the deployment as the fixed list of steps in src/steps.js.
 *   cfg       — result of readConfig()
 *   sourceDir — resolved local directory (resolveSource), with a trailing separator
 *   baseDir   — directory the source is shown relative to in the log
 *   sshOpts   — options for ssh/rsync (sshOptions or localSshOptions)
 *   io        — { run(cmd, args, opts?): Promise<string>, info(msg), setOutput(name, value), event?(stepEvent),
 *                 lock?(releaseArgs | null) }
 *               without `event`, steps are reported as plain lines through `info`; `lock` receives the ssh
 *               arguments that release the server lock while it is held (for cancellation), then null
 *   meta      — { owner, version, commit }: who deploys, written into the lock and the release marker
 */
async function deploy({ cfg, sourceDir, baseDir, sshOpts, io, meta = {} }) {
  const { host, user, del, dryRun, atomic, excludes, preserve, prepareCmd, migrateCmd, afterCmd, db } = cfg;
  const remote = `${user}@${host}`;
  const emit = io.event ?? stepLogger(io.info, { groups: false });

  const ssh = (command) => io.run('ssh', [...sshOpts, '-T', '--', remote, command]);
  const sshCapture = (command) => io.run('ssh', [...sshOpts, '-T', '--', remote, command], { capture: true });
  const rsync = (opts) =>
    io.run('rsync', buildRsyncArgs({ sourceDir, user, host, sshOpts, excludes, dryRun, ...opts }));
  const sourceLabel = `${path.relative(baseDir, sourceDir) || '.'}/`;
  const step = (name, run, skip) => (run ? { name, run } : { name, skip });

  // preflight: checks before anything changes on the server. Without dry run it also takes the lock.
  let siteType = '';
  /** @type {string | null} the token of the lock this deployment holds */
  let lockToken = null;
  const now = new Date();
  const safe = (v) => String(v ?? '').replace(/[^A-Za-z0-9 ._:@+=,/-]/g, '_').slice(0, 120);
  const releaseLock = async () => {
    if (!lockToken) return;
    const token = lockToken;
    lockToken = null;
    io.lock?.(null);
    await ssh(lockReleaseScript({ live: live(), token }));
  };
  const live = () => cfg.target.replace(/\/+$/, '');
  const preflight = step('preflight', async () => {
    if (cfg.domain) {
      const site = findSite(parseWwwList(await sshCapture('devil www list')), cfg.domain);
      siteType = site.type;
      if (!cfg.target) setTarget(cfg, defaultTarget(site));
      if (cfg.restart === 'true' && !RESTARTABLE.includes(site.type)) {
        throw new MddError('MDD-124', `restart: true, but ${cfg.domain} is a "${site.type}" website, which devil cannot restart`);
      }
      io.info(`Website ${cfg.domain}: type ${site.type}, target ${cfg.target}`);
    }
    if (!dryRun) {
      const token = randomToken();
      const answer = await sshCapture(
        lockAcquireScript({ live: live(), token, owner: safe(meta.owner || 'unknown'), since: now.toISOString() }),
      );
      if (!answer.startsWith('ACQUIRED')) {
        const owner = answer.split('\n').filter((l) => /^(owner|since)=/.test(l)).join(', ') || 'unknown owner';
        throw new MddError('MDD-406', `Another deployment holds the lock ${live()}.lock (${owner}). If it is gone, remove the lock with "mydevil-deploy unlock --force".`);
      }
      lockToken = token;
      io.lock?.(['ssh', [...sshOpts, '-T', '--', remote, lockReleaseScript({ live: live(), token })]]);
      io.info(`Lock taken: ${live()}.lock`);
    }
    if (atomic) {
      const [state, ...entries] = (await sshCapture(adoptionCheckScript({ live: live() }))).trim().split('\n');
      if (state === 'UNMANAGED') {
        const list = entries.slice(0, 20).join(', ') + (entries.length > 20 ? ', …' : '');
        if (!cfg.adopt) {
          const why =
            `${live()} already has files that mydevil-deploy did not deploy (${list}). With strategy: atomic, files ` +
            'that are not in the source and not excluded would be removed on the second deployment. Add what the ' +
            `server must keep to exclude, or set adopt: true once to keep a copy in ${live()}.pre-mydevil-deploy.`;
          if (!dryRun) throw new MddError('MDD-407', why);
          io.info(`Warning: the deployment would stop here (MDD-407): ${why}`);
        }
        else if (dryRun) {
          io.info(`adopt: would copy ${live()} to ${live()}.pre-mydevil-deploy first`);
        } else {
          io.info(`adopt: copying ${live()} to ${live()}.pre-mydevil-deploy (kept; never deleted by this tool)`);
          await ssh(adoptScript({ live: live() }));
        }
      }
    }
  });
  const marker = (dir) =>
    ssh(markerScript({
      dir,
      release: {
        id: `${now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}-${randomToken().slice(0, 4)}`,
        time: now.toISOString(),
        tool: safe(`mydevil-deploy ${meta.version || ''}`.trim()),
        strategy: cfg.strategy,
        ...(meta.commit ? { commit: safe(meta.commit) } : {}),
      },
    }));
  const restartStep = {
    name: 'restart',
    lazy: () => {
      if (!cfg.domain) return { skip: 'domain not set' };
      if (cfg.restart === 'false') return { skip: 'restart: false' };
      if (!RESTARTABLE.includes(siteType)) return { skip: `${siteType} websites have no restart` };
      return {
        run: async () => {
          io.info(`Restart: devil www restart ${cfg.domain}`);
          await ssh(`devil www restart ${cfg.domain}`);
        },
      };
    },
  };

  if (dryRun) {
    // In atomic mode the preview compares against the live directory: that is what will change.
    // Preserved paths are carried over, so they are excluded (and thus protected from --delete).
    const skipped = 'dry run';
    await runSteps(
      [
        preflight,
        step('upload', async () => {
          io.info(`Dry run: ${sourceLabel} -> ${host}:${cfg.target}${atomic ? ' (atomic)' : del ? ' (delete)' : ''}`);
          const previewExcludes = atomic ? [...excludes, ...preserve.map((p) => `/${p}`)] : excludes;
          await rsync({ target: cfg.target, del: del || atomic, excludes: previewExcludes });
        }),
        ...['shared', 'prepare', 'migrate', 'activate', 'after_activate', 'restart', 'health'].map((n) => step(n, null, skipped)),
        step('cleanup', async () => {
          io.info('Dry run — nothing was changed; commands, database backup, migrations, restart and health check skipped.');
        }),
      ],
      emit,
    );
    return {};
  }

  let backupFile = null;
  try {
  await runSteps(
    [
      preflight,
      step('upload', async () => {
        const { target, paths } = cfg;
        if (atomic) {
          io.info(`Atomic deploy: ${sourceLabel} -> ${host}:${paths.next}/, then swap into ${paths.live}/`);
          await ssh(atomicPrepareScript(paths));
          await rsync({ target: `${paths.next}/`, del: false, copyDest: `../${paths.name}` });
        } else {
          io.info(`Deploy: ${sourceLabel} -> ${host}:${target}${del ? ' (delete)' : ''}`);
          await rsync({ target, del });
          await marker(live());
        }
      }),
      step(
        'shared',
        atomic &&
          (async () => {
            // Excluded paths belong to the server (as in the default mode): copy them into the new release.
            io.info(`Carrying over excluded paths from the live release: ${excludes.join(', ')}`);
            await ssh(atomicCarryOverScript({ ...cfg.paths, excludes }));
            const preserveScript = atomicPreserveScript({ ...cfg.paths, preserve });
            if (preserveScript) {
              io.info(`Carrying over from the live release: ${preserve.join(', ')}`);
              await ssh(preserveScript);
            }
          }),
        'only with strategy: atomic',
      ),
      step(
        'prepare',
        prepareCmd &&
          (async () => {
            if (atomic) {
              // Runs inside the new release, before it goes live (e.g. npm ci does not touch the running app).
              io.info(`Running prepare_command in ${cfg.paths.next}/ ...`);
              await ssh(`cd ${cfg.paths.next} && ${prepareCmd}`);
            } else {
              io.info('Running prepare_command on the server...');
              await ssh(prepareCmd);
            }
          }),
        'prepare_command not set',
      ),
      step(
        'migrate',
        migrateCmd &&
          (async () => {
            backupFile = await backupAndMigrate(ssh, io, db, migrateCmd, atomic ? cfg.paths.next : null);
          }),
        'migrate_command not set',
      ),
      step(
        'activate',
        atomic &&
          (async () => {
            await marker(cfg.paths.next);
            io.info(`Swapping releases (previous one kept in ${cfg.paths.prev}/)`);
            await ssh(atomicSwapScript(cfg.paths));
          }),
        'files are live after the upload (strategy: sync)',
      ),
      step(
        'after_activate',
        afterCmd &&
          (async () => {
            if (atomic) {
              io.info(`Running after_activate_command in ${cfg.paths.live}/ ...`);
              await ssh(`cd ${cfg.paths.live} && ${afterCmd}`);
            } else {
              io.info('Running after_activate_command on the server...');
              await ssh(afterCmd);
            }
          }),
        'after_activate_command not set',
      ),
      restartStep,
      step('health', cfg.healthUrl && (() => healthCheck(io, cfg.healthUrl, cfg.healthExpect)), 'health_url not set (or off)'),
      step('cleanup', async () => {
        await releaseLock();
        io.info('Deployment finished successfully.');
      }),
    ],
    emit,
  );
  } finally {
    // A failed step must not leave the lock behind; releasing is best effort.
    await releaseLock().catch((e) => io.info(`Could not release the lock: ${detailOf(e)}`));
  }
  return backupFile ? { dbBackupFile: backupFile } : {};
}

/**
 * mydevil-deploy unlock --force: removes the server lock whoever holds it, after showing its owner.
 */
async function unlock({ cfg, sshOpts, io }) {
  const remote = `${cfg.user}@${cfg.host}`;
  const capture = (command) => io.run('ssh', [...sshOpts, '-T', '--', remote, command], { capture: true });
  if (!cfg.target) setTarget(cfg, defaultTarget(findSite(parseWwwList(await capture('devil www list')), cfg.domain)));
  const live = cfg.target.replace(/\/+$/, '');
  const out = (await capture(lockForceReleaseScript({ live }))).trim().split('\n');
  if (out.at(-1) === 'REMOVED') {
    io.info(`Removed the lock ${live}.lock (${out.slice(0, -1).filter((l) => !l.startsWith('token=')).join(', ') || 'no owner file'}).`);
  } else {
    io.info(`No lock at ${live}.lock.`);
  }
}

/**
 * Backs up the database (if configured) and runs the migration command. In atomic mode the command
 * runs inside the new release, before it goes live; if it fails, the swap never happens.
 * Returns the backup file path (relative to $HOME) or null.
 */
async function backupAndMigrate(ssh, io, db, migrateCmd, releaseDir) {
  if (!migrateCmd) return null;
  let backup = null;
  if (db) {
    const { script, file } = dbBackupScript({ ...db, timestamp: backupTimestamp() });
    io.info(`Database backup (${db.engine}: ${db.db}) -> ~/${file}`);
    try {
      await ssh(script);
    } catch (err) {
      throw new MddError('MDD-501', `Database backup failed: ${detailOf(err)}. migrate_command was not run.`);
    }
    backup = { ...db, file };
    io.setOutput('db_backup_file', file);
  }
  io.info(`Running migrate_command${releaseDir ? ` in ${releaseDir}/` : ''}...`);
  try {
    await ssh(releaseDir ? `cd ${releaseDir} && ${migrateCmd}` : migrateCmd);
  } catch (err) {
    const where = releaseDir ? ' The new release was NOT activated; the previous one is still live.' : '';
    const restore = backup
      ? ` If the migration left the database half-applied, restore the backup on the server with: cd && ${dbRestoreHint(backup)}`
      : '';
    throw new MddError('MDD-402', `Migration failed: ${detailOf(err)}.${where}${restore}`);
  }
  return backup ? backup.file : null;
}

/**
 * Health check: requests the site after deployment, which also spares the first visitor the application's
 * cold start. Redirects are followed; the final response must match `expect` (a status range, and a text the
 * body must contain when one is set). 5xx and network errors are retried, since the app may still be starting;
 * any other mismatch fails at once, because it will not fix itself (e.g. a 404 after a broken deployment).
 */
async function healthCheck(io, url, expect, { attempts = 3, timeoutMs = 60000, delayMs = 3000 } = {}) {
  const wanted = expect.min === expect.max ? `HTTP ${expect.min}` : `HTTP ${expect.min}-${expect.max}`;
  let lastError = '';
  for (let i = 1; i <= attempts; i++) {
    io.info(`Health check ${i}/${attempts}: GET ${url}`);
    try {
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
      const body = expect.text ? await res.text() : (await res.body?.cancel(), '');
      io.info(`Health check response: HTTP ${res.status}`);
      const statusOk = res.status >= expect.min && res.status <= expect.max;
      if (statusOk && (!expect.text || body.includes(expect.text))) return;
      if (statusOk) {
        throw new MddError('MDD-403', `Health check failed: ${url} answered HTTP ${res.status} without the text "${expect.text}"`);
      }
      if (res.status < 500) {
        throw new MddError('MDD-403', `Health check failed: ${url} answered HTTP ${res.status}, expected ${wanted}. Point health_url at a page that should answer that.`);
      }
    } catch (e) {
      if (e instanceof MddError && e.code === 'MDD-403') throw e;
      lastError = `${e.message} ${e.cause?.code ?? ''}`;
      io.info(`Health check request failed: ${e.message}${e.cause?.code ? ` (${e.cause.code})` : ''}`);
    }
    if (i < attempts) await new Promise((r) => setTimeout(r, delayMs));
  }
  // A new website has no certificate at first (seen on MyDevil, 2026-12-01): say how to check it anyway.
  const certHint = /CERT|certificate/i.test(lastError)
    ? ' The site has no valid HTTPS certificate yet: set health_url to an http:// URL, or "off", until it has one.'
    : '';
  throw new MddError('MDD-403', `Health check failed: ${url} did not answer with ${wanted} after ${attempts} attempts.${certHint}`);
}

export { readConfig, deploy, unlock, DEFAULT_EXCLUDES };
