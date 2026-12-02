// @ts-check
// The upload guard (decision M1-D6): before anything is uploaded, the files rsync would send are checked for
// names that usually hold secrets or data. In a directory the web server serves, such a file stops the
// deployment unless allow_files lets it through; elsewhere it is a warning. Source maps get a warning when
// public, because they reveal the source code.
//
// The list comes from rsync itself (a local dry run with the same exclude rules), so the guard sees exactly
// the files the upload would send, never an approximation of rsync's pattern rules.
import { MddError } from './errors.js';

/**
 * Names that usually hold secrets or data, matched against the file name (the last path segment). Case-insensitive:
 * the web server serves .ENV or KEY.PEM as readily as their lowercase names.
 *
 * @type {readonly { re: RegExp, what: string }[]}
 */
const SECRET_RULES = Object.freeze([
  { re: /^\.env(\..*)?$|\.env$/i, what: 'environment file' },
  { re: /\.(pem|key|p12|pfx|kdbx)$/i, what: 'key or certificate' },
  { re: /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/i, what: 'SSH private key' },
  { re: /^\.(npmrc|pypirc|netrc|pgpass|my\.cnf|git-credentials|dockercfg)$/i, what: 'credentials file' },
  // Terraform state holds every secret it manages.
  { re: /\.tfstate(\.backup)?$/i, what: 'credentials file' },
  { re: /\.(sql|sqlite|sqlite3|dump)(\.(gz|bz2|xz|zst|zip))?$/i, what: 'database dump or file' },
  { re: /\.bak$|~$/i, what: 'backup copy' },
]);

/**
 * Composer's auth.json holds repository tokens. It lies next to composer.json, in the project root: only there
 * (or in the root of the source) is the name a secret, since elsewhere it is common for other data, e.g. the
 * translations of an "auth" namespace (locales/en/auth.json).
 */
const COMPOSER_AUTH_RULE = Object.freeze({ re: /^auth\.json$/i, what: 'credentials file' });

/** Templates meant to be committed: a warning, not an error, even in a public directory. */
const TEMPLATE_RE = /^\.env\.(example|sample|dist|template)$/i;

/**
 * Which part of the upload the web server serves, judged from the target directory:
 * - '' — all of it (the target is in public_html, or in the public/ directory of an application);
 * - 'public/' — only that subdirectory (the target is an application's directory: public_nodejs, public_python,
 *   public_ruby, where the web server serves public/ as static files);
 * - null — none of it, as far as the path tells.
 *
 * @param {string} target a validated target
 * @returns {'' | 'public/' | null}
 */
function publicScope(target) {
  const parts = target.replace(/\/+$/, '').split('/');
  if (parts.includes('public_html')) return '';
  const app = parts.findIndex((p) => /^public_(nodejs|python|ruby)$/.test(p));
  if (app < 0) return null;
  if (app === parts.length - 1) return 'public/';
  return parts[app + 1] === 'public' ? '' : null;
}

/**
 * Validates allow_files patterns: paths relative to the source, `*` within a name, `**` across directories.
 * A pattern without a slash matches a file name anywhere; one with a slash (or a leading one) matches from
 * the source root.
 *
 * @param {string[]} patterns
 * @returns {RegExp[]}
 */
function compileAllowFiles(patterns) {
  return patterns.map((p) => {
    if (!p || p.length > 200 || /[\0-\x1f\\]/.test(p) || p.split('/').includes('..')) {
      throw new MddError('MDD-125', `Invalid allow_files pattern: "${p.replace(/[\0-\x1f]/g, '?')}"`);
    }
    let re = p.includes('/') ? '' : '(?:.*/)?';
    for (const t of p.replace(/^\/+/, '').split(/(\*\*\/|\*\*|\*|\?)/)) {
      if (t === '**/') re += '(?:.*/)?';
      else if (t === '**') re += '.*';
      else if (t === '*') re += '[^/]*';
      else if (t === '?') re += '[^/]';
      else re += t.replace(/[.+^${}()|[\]]/g, '\\$&');
    }
    return new RegExp(`^${re}$`);
  });
}

/**
 * @typedef {{ path: string, what: string, public: boolean }} Finding
 * @typedef {{ blocked: Finding[], warned: Finding[], allowed: Finding[] }} GuardResult
 */

/**
 * Checks the files the upload would send.
 *
 * @param {string[]} files paths relative to the source (directories excluded)
 * @param {{ target: string, allow: RegExp[] }} opts
 * @returns {GuardResult}
 */
function checkUpload(files, { target, allow }) {
  const scope = publicScope(target);
  /** @type {GuardResult} */
  const result = { blocked: [], warned: [], allowed: [] };
  const dirOf = (/** @type {string} */ file) => file.slice(0, file.lastIndexOf('/') + 1);
  const composerDirs = new Set(files.filter((f) => /(^|\/)composer\.json$/i.test(f)).map(dirOf));
  for (const file of files) {
    const name = file.slice(file.lastIndexOf('/') + 1);
    const isPublic = scope !== null && file.startsWith(scope);
    const composerAuth = COMPOSER_AUTH_RULE.re.test(name) && (dirOf(file) === '' || composerDirs.has(dirOf(file)));
    const rule = SECRET_RULES.find((r) => r.re.test(name)) ?? (composerAuth ? COMPOSER_AUTH_RULE : undefined);
    /** @type {Finding | null} */
    let finding = null;
    let block = false;
    if (rule) {
      const template = TEMPLATE_RE.test(name);
      finding = { path: file, what: template ? 'environment file template' : rule.what, public: isPublic };
      block = isPublic && !template;
    } else if (isPublic && name.endsWith('.map')) {
      finding = { path: file, what: 'source map (reveals the source code)', public: true };
    }
    if (!finding) continue;
    if (allow.some((re) => re.test(file))) result.allowed.push(finding);
    else if (block) result.blocked.push(finding);
    else result.warned.push(finding);
  }
  return result;
}

/**
 * rsync arguments that list the files an upload of `sourceDir` would send, by a local dry run into an empty
 * directory: one name per line (directories end with "/"), with the upload's hide, exclude and symlink rules.
 *
 * @param {{ sourceDir: string, excludes: string[], hide?: string[], emptyDir: string }} opts
 * @returns {string[]}
 */
function buildListArgs({ sourceDir, excludes, hide = [], emptyDir }) {
  return [
    '--recursive',
    '--links',
    '--safe-links',
    '--dry-run',
    '--8-bit-output',
    '--out-format=%n',
    ...hide.map((p) => `--filter=H ${p}`),
    ...excludes.map((p) => `--exclude=${p}`),
    '--',
    sourceDir,
    emptyDir.endsWith('/') ? emptyDir : `${emptyDir}/`,
  ];
}

/**
 * The file paths from the output of buildListArgs(). rsync escapes control characters in names (\#012).
 *
 * @param {string} out
 * @returns {string[]}
 */
function parseFileList(out) {
  return out
    .split('\n')
    .filter((l) => l !== '' && l !== './' && !l.endsWith('/'));
}

/**
 * A finding as one line of text: control characters replaced, so a file name cannot add log lines.
 *
 * @param {Finding} f
 * @returns {string}
 */
function describe(f) {
  return `${f.path.replace(/[\0-\x1f\x7f]/g, '?')} (${f.what})`;
}

export { SECRET_RULES, publicScope, compileAllowFiles, checkUpload, buildListArgs, parseFileList, describe };
