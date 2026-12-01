// @ts-check
// Database backup before migrations: validation and the remote dump script.
import { assertSafeRemotePath, remoteSh } from './sh.js';
import { PATH_SEGMENT_RE, validateHost } from '../validate.js';
import { MddError } from '../errors.js';

/**
 * @typedef {{ engine: string, host: string, user: string, db: string, dir: string, keep: number,
 *   timestamp: string }} DbBackupOptions
 */

const DB_ENGINES = ['mysql', 'postgresql'];

const DB_IDENTIFIER_RE = /^[A-Za-z0-9_]{1,64}$/;

/**
 * @param {string} value
 * @returns {string | null}
 */
function validateDbEngine(value) {
  const v = value.toLowerCase();
  if (v === '' || v === 'none') return null;
  if (!DB_ENGINES.includes(v)) throw new MddError('MDD-114', `db_backup must be one of: none, ${DB_ENGINES.join(', ')}`);
  return v;
}

/**
 * @param {string} value
 * @param {string} label
 * @returns {string}
 */
function validateDbIdentifier(value, label) {
  if (!DB_IDENTIFIER_RE.test(value)) throw new MddError('MDD-114', `Invalid ${label}: only letters, digits and _ are allowed`);
  return value;
}

/**
 * Backup directory, relative to $HOME. Never inside a web root (public_html, public_nodejs, ...).
 *
 * @param {string} raw
 * @returns {string}
 */
function validateBackupDir(raw) {
  const p = raw.replace(/\/+$/, '');
  if (p === '' || p.startsWith('/')) throw new MddError('MDD-114', 'db_backup_dir must be a path relative to the home directory');
  for (const seg of p.split('/')) {
    if (!PATH_SEGMENT_RE.test(seg) || seg === '.' || seg === '..' || seg.startsWith('-')) {
      throw new MddError('MDD-114', `Disallowed db_backup_dir segment: "${seg}"`);
    }
    if (seg.startsWith('public_')) throw new MddError('MDD-114', 'db_backup_dir must not be inside a web root (public_*)');
  }
  return p;
}

/**
 * @param {string} raw
 * @returns {number}
 */
function validateBackupKeep(raw) {
  if (!/^\d{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > 1000) {
    throw new MddError('MDD-114', 'db_backup_keep must be a number between 1 and 1000');
  }
  return Number(raw);
}

/**
 * UTC timestamp with milliseconds, safe for file names: 20261129-153000123Z
 *
 * @param {Date} [date]
 * @returns {string}
 */
function backupTimestamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace('T', '-').replace('.', '');
}

/**
 * Remote script that dumps the database into db_backup_dir and keeps only the newest `keep` dumps.
 * Credentials are never passed on the command line: mysqldump reads ~/.my.cnf, pg_dump reads ~/.pgpass.
 * Returns { script, file } where file is the backup path relative to $HOME.
 */
/**
 * @param {DbBackupOptions} opts
 * @returns {{ script: string, file: string }}
 */
function dbBackupScript({ engine, host, user, db, dir, keep, timestamp }) {
  assertSafeRemotePath(dir);
  validateHost(host);
  validateDbIdentifier(user, 'db_user');
  validateDbIdentifier(db, 'db_name');
  const ext = engine === 'mysql' ? 'sql.gz' : 'dump';
  const file = assertSafeRemotePath(`${dir}/${db}-${timestamp}.${ext}`);
  const parts = ['set -e', 'umask 077', 'cd', `mkdir -p ${dir}`];
  if (engine === 'mysql') {
    const raw = file.replace(/\.gz$/, '');
    parts.push(
      'test -f .my.cnf || { echo "~/.my.cnf with [client] user and password not found on the server" >&2; exit 1; }',
      privateFileCheck('.my.cnf'),
      // MyDevil ships the MySQL 8 client. --set-gtid-purged=OFF keeps GTID statements out of the dump
      // (they make a restore fail on a shared account); --column-statistics=0 avoids an error against
      // MariaDB/MySQL 5.7 servers. "--loose-" makes clients that do not know an option skip it.
      // A failed or empty dump removes what it wrote (mysqldump creates the result file before it
      // connects), so no partial file is left behind or mistaken for a backup.
      `{ mysqldump --host=${host} --user=${user} --single-transaction --quick --routines --triggers ` +
        `--no-tablespaces --loose-set-gtid-purged=OFF --loose-column-statistics=0 --result-file=${raw} ${db} ` +
        `&& test -s ${raw} && gzip ${raw}; } || { rc=$?; rm -f ${raw} ${file}; exit $rc; }`,
    );
  } else if (engine === 'postgresql') {
    parts.push(
      'test -f .pgpass || { echo "~/.pgpass (chmod 600) not found on the server" >&2; exit 1; }',
      privateFileCheck('.pgpass'),
      `{ pg_dump --host=${host} --username=${user} --no-password --format=custom --file=${file} ${db} ` +
        `&& test -s ${file}; } || { rc=$?; rm -f ${file}; exit $rc; }`,
    );
  } else {
    throw new MddError('MDD-902', `Unsupported database engine: ${engine}`);
  }
  parts.push(`test -s ${file}`);
  // Retention: newest first, delete everything after the first `keep` finished dumps of this database.
  parts.push(`ls -1t ${dir}/${db}-*.${ext} | tail -n +${keep + 1} | xargs rm -f`);
  return { script: remoteSh(parts.join('; ')), file };
}

/**
 * Fails if a credentials file in $HOME can be read or written by group/others. MySQL silently reads a
 * world-readable ~/.my.cnf (exposing the password to other accounts on a shared server), and libpq
 * silently ignores an insecure ~/.pgpass. `find -perm -MODE` works the same on GNU and BSD.
 */
/**
 * @param {string} name
 * @returns {string}
 */
function privateFileCheck(name) {
  if (!/^\.[a-z]+(?:\.[a-z]+)?$/.test(name)) throw new MddError('MDD-902', `Unexpected file name: ${name}`);
  return (
    `if test -n "$(find ${name} \\( -perm -040 -o -perm -020 -o -perm -004 -o -perm -002 \\) -print)"; then ` +
    `echo "~/${name} is readable or writable by other users. Run: chmod 600 ~/${name}" >&2; exit 1; fi`
  );
}

/**
 * @param {{ engine: string, host: string, user: string, db: string, file: string }} opts
 * @returns {string}
 */
function dbRestoreHint({ engine, host, user, db, file }) {
  return engine === 'mysql'
    ? `gunzip -c ${file} | mysql --host=${host} --user=${user} ${db}`
    : `pg_restore --host=${host} --username=${user} --no-password --clean --if-exists --dbname=${db} ${file}`;
}

export {
  DB_ENGINES,
  DB_IDENTIFIER_RE,
  validateDbEngine,
  validateDbIdentifier,
  validateBackupDir,
  validateBackupKeep,
  backupTimestamp,
  dbBackupScript,
  privateFileCheck,
  dbRestoreHint,
};
