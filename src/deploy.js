// Deployment flow shared by the GitHub Action (src/main.js) and the CLI (bin/mydevil-deploy.js).
// Nothing in here knows where the settings came from or how output is reported: every validation
// rule lives in readConfig(), every step in deploy(), so the two front ends cannot drift apart.
import path from 'node:path';
import { validateDomain, validateExcludes, validateHealthExpect, validateHealthUrl, validateHost, validatePort, validateSshHost, validateStrategy, validateTarget, validateUsername } from './validate.js';
import { buildRsyncArgs } from './rsync.js';
import { atomicCarryOverScript, atomicPaths, atomicPrepareScript, atomicPreserveScript, atomicSwapScript, refersToLiveDir, validateAtomicExcludes, validatePreserve } from './remote/atomic.js';
import { backupTimestamp, dbBackupScript, dbRestoreHint, validateBackupDir, validateBackupKeep, validateDbEngine, validateDbIdentifier } from './remote/db.js';
import { MddError, detailOf } from './errors.js';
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
  const strategy = validateStrategy(get.str('strategy'));
  const atomic = strategy === 'atomic';
  if (atomic && del) {
    throw new MddError('MDD-123', 'delete works only with strategy: sync; with strategy: atomic the new release replaces the old one anyway');
  }
  // Atomic mode always replaces the whole directory, so it gets the same depth guard as delete.
  const target = validateTarget(get.str('target', { required: true }), { allowDelete: del || atomic });
  const excludes = validateExcludes(get.list('exclude') ?? DEFAULT_EXCLUDES);
  const preserve = validatePreserve(get.list('preserve') ?? []);
  if (preserve.length > 0 && !atomic) throw new MddError('MDD-111', 'preserve can only be used with strategy: atomic');
  const prepareCmd = get.str('prepare_command');
  const afterCmd = get.str('after_activate_command');
  const restartRaw = get.str('restart_domain');
  const restartDomain = restartRaw ? validateDomain(restartRaw) : '';
  const healthRaw = get.str('health_url');
  const healthUrl = healthRaw ? validateHealthUrl(healthRaw) : '';
  const healthExpect = validateHealthExpect(get.str('health_expect'));

  // Migrations: any tool, run on the server. Optional database backup right before them.
  const migrateCmd = get.str('migrate_command');

  // Atomic mode: validated before anything touches the server.
  const paths = atomic ? atomicPaths(target) : null;
  if (paths) {
    validateAtomicExcludes(excludes);
    for (const [name, cmd] of [['prepare_command', prepareCmd], ['migrate_command', migrateCmd]]) {
      if (cmd && refersToLiveDir(cmd, paths)) {
        throw new MddError('MDD-113', 
          `${name} refers to the live directory ${paths.live}. In atomic mode it already runs inside ` +
            `${paths.next} (the new release); remove the cd/path to the live directory from the command.`,
        );
      }
    }
  }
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

  return {
    host, port, user, target, del, dryRun, strategy, atomic, paths, excludes, preserve,
    prepareCmd, migrateCmd, afterCmd, db, restartDomain, healthUrl, healthExpect,
  };
}

/**
 * Runs the deployment as the fixed list of steps in src/steps.js.
 *   cfg       — result of readConfig()
 *   sourceDir — resolved local directory (resolveSource), with a trailing separator
 *   baseDir   — directory the source is shown relative to in the log
 *   sshOpts   — options for ssh/rsync (sshOptions or localSshOptions)
 *   io        — { run(cmd, args): Promise, info(msg), setOutput(name, value), event?(stepEvent) }
 *               without `event`, steps are reported as plain lines through `info`
 */
async function deploy({ cfg, sourceDir, baseDir, sshOpts, io }) {
  const { host, user, target, del, dryRun, atomic, paths, excludes, preserve, prepareCmd, migrateCmd, afterCmd, db } = cfg;
  const remote = `${user}@${host}`;
  const emit = io.event ?? stepLogger(io.info, { groups: false });

  const ssh = (command) => io.run('ssh', [...sshOpts, '-T', '--', remote, command]);
  const rsync = (opts) =>
    io.run('rsync', buildRsyncArgs({ sourceDir, user, host, sshOpts, excludes, dryRun, ...opts }));
  const sourceLabel = `${path.relative(baseDir, sourceDir) || '.'}/`;
  const step = (name, run, skip) => (run ? { name, run } : { name, skip });

  if (dryRun) {
    // In atomic mode the preview compares against the live directory: that is what will change.
    // Preserved paths are carried over, so they are excluded (and thus protected from --delete).
    const skipped = 'dry run';
    await runSteps(
      [
        step('preflight', null, 'no checks yet'),
        step('upload', async () => {
          io.info(`Dry run: ${sourceLabel} -> ${host}:${target}${atomic ? ' (atomic)' : del ? ' (delete)' : ''}`);
          const previewExcludes = atomic ? [...excludes, ...preserve.map((p) => `/${p}`)] : excludes;
          await rsync({ target, del: del || atomic, excludes: previewExcludes });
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
  await runSteps(
    [
      step('preflight', null, 'no checks yet'),
      step('upload', async () => {
        if (atomic) {
          io.info(`Atomic deploy: ${sourceLabel} -> ${host}:${paths.next}/, then swap into ${paths.live}/`);
          await ssh(atomicPrepareScript(paths));
          await rsync({ target: `${paths.next}/`, del: false, copyDest: `../${paths.name}` });
        } else {
          io.info(`Deploy: ${sourceLabel} -> ${host}:${target}${del ? ' (delete)' : ''}`);
          await rsync({ target, del });
        }
      }),
      step(
        'shared',
        atomic &&
          (async () => {
            // Excluded paths belong to the server (as in the default mode): copy them into the new release.
            io.info(`Carrying over excluded paths from the live release: ${excludes.join(', ')}`);
            await ssh(atomicCarryOverScript({ ...paths, excludes }));
            const preserveScript = atomicPreserveScript({ ...paths, preserve });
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
              io.info(`Running prepare_command in ${paths.next}/ ...`);
              await ssh(`cd ${paths.next} && ${prepareCmd}`);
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
            backupFile = await backupAndMigrate(ssh, io, db, migrateCmd, atomic ? paths.next : null);
          }),
        'migrate_command not set',
      ),
      step(
        'activate',
        atomic &&
          (async () => {
            io.info(`Swapping releases (previous one kept in ${paths.prev}/)`);
            await ssh(atomicSwapScript(paths));
          }),
        'files are live after the upload (strategy: sync)',
      ),
      step(
        'after_activate',
        afterCmd &&
          (async () => {
            if (atomic) {
              io.info(`Running after_activate_command in ${paths.live}/ ...`);
              await ssh(`cd ${paths.live} && ${afterCmd}`);
            } else {
              io.info('Running after_activate_command on the server...');
              await ssh(afterCmd);
            }
          }),
        'after_activate_command not set',
      ),
      step(
        'restart',
        cfg.restartDomain &&
          (async () => {
            io.info(`Restart: devil www restart ${cfg.restartDomain}`);
            await ssh(`devil www restart ${cfg.restartDomain}`);
          }),
        'restart_domain not set',
      ),
      step('health', cfg.healthUrl && (() => healthCheck(io, cfg.healthUrl, cfg.healthExpect)), 'health_url not set'),
      step('cleanup', async () => {
        io.info('Deployment finished successfully.');
      }),
    ],
    emit,
  );
  return backupFile ? { dbBackupFile: backupFile } : {};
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
      io.info(`Health check request failed: ${e.message}`);
    }
    if (i < attempts) await new Promise((r) => setTimeout(r, delayMs));
  }
  throw new MddError('MDD-403', `Health check failed: ${url} did not answer with ${wanted} after ${attempts} attempts`);
}

export { readConfig, deploy, DEFAULT_EXCLUDES };
