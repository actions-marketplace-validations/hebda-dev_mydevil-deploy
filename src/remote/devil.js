// @ts-check
// Reading the output of MyDevil's `devil` tool. It has no machine-readable format, so the text is parsed by its
// columns, and anything that does not look exactly like the known layout is an error rather than a guess.
// Samples of the real output (anonymized) are in test/fixtures/devil-www-list-*.txt.
import { MddError } from '../errors.js';
import { validateDomain } from '../validate.js';

const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

/** Site types whose application `devil www restart` restarts (checked on a server, 2026-12-01). */
const RESTARTABLE = Object.freeze(['nodejs', 'python', 'ruby']);

/** The public directory of a site type, inside domains/<domain>/. Other types have no files to deploy. */
const PUBLIC_DIR = Object.freeze({
  php: 'public_html',
  nodejs: 'public_nodejs',
  python: 'public_python',
  ruby: 'public_ruby',
});

/**
 * @typedef {{ domain: string, type: string, location: string }} Site
 */

/**
 * Parses `devil www list`: a header ("Nazwa domeny  Typ  Katalog / Adres docelowy"), an empty line, then one
 * row per site: domain, type, and a directory or a proxy target.
 *
 * @param {string} text
 * @returns {Site[]}
 */
function parseWwwList(text) {
  const lines = text.replace(ANSI_RE, '').replace(/\r/g, '').split('\n');
  const header = lines.findIndex((l) => /^\s*Nazwa domeny\s+Typ\s+Katalog/.test(l));
  if (header === -1) {
    throw new MddError('MDD-404', `Unexpected output of "devil www list" (no header): ${lines.find((l) => l.trim()) ?? '(empty)'}`);
  }
  /** @type {Site[]} */
  const sites = [];
  for (const line of lines.slice(header + 1)) {
    if (line.trim() === '') continue;
    const cols = line.trim().split(/\s+/);
    if (cols.length !== 3 || !/^[a-z]+$/.test(cols[1])) {
      throw new MddError('MDD-404', `Unexpected line in the output of "devil www list": ${line.trim()}`);
    }
    let domain;
    try {
      domain = validateDomain(cols[0]);
    } catch {
      throw new MddError('MDD-404', `Unexpected domain in the output of "devil www list": ${cols[0]}`);
    }
    sites.push({ domain, type: cols[1], location: cols[2] });
  }
  return sites;
}

/**
 * The site of `domain` in the parsed list.
 *
 * @param {Site[]} sites
 * @param {string} domain
 * @returns {Site}
 */
function findSite(sites, domain) {
  const site = sites.find((s) => s.domain === domain);
  if (!site) {
    const known = sites.map((s) => s.domain).join(', ') || 'none';
    throw new MddError('MDD-405', `No website ${domain} on this account (devil www list shows: ${known})`);
  }
  return site;
}

/**
 * The default target directory of a site, relative to $HOME.
 *
 * @param {Site} site
 * @returns {string}
 */
function defaultTarget(site) {
  const dir = PUBLIC_DIR[/** @type {keyof typeof PUBLIC_DIR} */ (site.type)];
  if (!dir) {
    throw new MddError('MDD-405', `${site.domain} is a "${site.type}" website, which has no public directory to deploy to; set target`);
  }
  return `domains/${site.domain}/${dir}/`;
}

export { parseWwwList, findSite, defaultTarget, RESTARTABLE, PUBLIC_DIR };
