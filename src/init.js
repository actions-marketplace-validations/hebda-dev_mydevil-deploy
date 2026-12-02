// @ts-check
// `mydevil-deploy init` (design: m3-config-presets-plan.md §6): finds out what it can about the project (git
// platform, preset, build), asks only for the rest (account, environments and their websites, CI platform), then
// writes mydevil-deploy.json and a CI file for the platform. Nothing on the server is changed (that comes with the
// deploy key in a later step), and no secret is asked for or written. Without a terminal, or with --yes, it asks
// nothing: a missing answer is an error that names the flags, never a prompt that waits forever.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { validateDomain, validateSshHost, validateUsername } from './validate.js';
import { MddError, detailOf } from './errors.js';
import { readConfigFile } from './config.js';
import { PRESETS, presetId } from './presets/index.js';
import { detectProject, CI_PLATFORMS } from './init/detect.js';
import { SHA_PLACEHOLDER, configObject, ciFiles, codeownersLines } from './init/files.js';
import { releaseRef } from './init/pins.js';
import { t } from './messages.js';

/**
 * Line-based prompter. Works on a terminal and on piped input: lines that arrive before the
 * question is asked are queued, not lost. Throws when the input ends before an answer.
 *
 * @param {NodeJS.ReadableStream & { isTTY?: boolean }} input
 * @param {NodeJS.WritableStream & { isTTY?: boolean }} output
 */
function createPrompter(input, output) {
  const rl = readline.createInterface({ input, output, terminal: Boolean(input.isTTY && output.isTTY) });
  /** @type {string[]} */
  const lines = [];
  /** @type {{ resolve: (line: string) => void, reject: (err: Error) => void } | null} */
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

  /** @returns {Promise<string>} */
  function nextLine() {
    if (lines.length > 0) return Promise.resolve(/** @type {string} */ (lines.shift()));
    if (closed) return Promise.reject(endError());
    return new Promise((resolve, reject) => {
      waiting = { resolve, reject };
    });
  }

  const say = (text = '') => output.write(`${text}\n`);

  /**
   * Asks until `check(answer)` accepts it (it returns the value to keep or throws with the reason).
   * An empty answer means `def` (shown in brackets).
   *
   * @template T
   * @param {{ title: string, help: string[], def?: string, check: (v: string) => T }} q
   * @returns {Promise<T>}
   */
  async function ask({ title, help, def = '', check }) {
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

  /** @param {{ title: string, help: string[], def?: boolean }} q */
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

const ENV_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/**
 * A preset as the user may name it: "laravel" (the newest version) or "laravel@1".
 *
 * @param {string} v
 * @returns {string}
 */
function presetArg(v) {
  const found = PRESETS.filter((p) => p.name === v || presetId(p) === v).sort((a, b) => b.version - a.version)[0];
  if (!found) throw new MddError('MDD-132', `Unknown preset: ${v}; presets: ${[...new Set(PRESETS.map((p) => p.name))].join(', ')}`);
  return presetId(found);
}

/**
 * "login@server" (or "login@alias"): the username and the host.
 *
 * @param {string} v
 * @returns {{ username: string, host: string }}
 */
function serverArg(v) {
  const m = /^([^@\s]+)@([^@\s]+)$/.exec(v.trim());
  if (!m) throw new MddError('MDD-602', 'Write it as login@server, e.g. login@s1.mydevil.net');
  return { username: validateUsername(m[1]), host: validateSshHost(m[2], { allowAlias: true }) };
}

/** @param {string} v @returns {string[]} */
function envsArg(v) {
  const names = v.split(',').map((s) => s.trim()).filter(Boolean);
  if (names.length === 0) throw new MddError('MDD-602', 'Name at least one environment, e.g. production');
  for (const n of names) if (!ENV_RE.test(n)) throw new MddError('MDD-129', `Invalid environment name: "${n}" (lowercase letters, digits, - and _)`);
  return [...new Set(names)];
}

/** @param {string} v @returns {string} */
function ciArg(v) {
  if (!CI_PLATFORMS.includes(v)) throw new MddError('MDD-602', `CI platform must be one of ${CI_PLATFORMS.join(', ')}, not "${v}"`);
  return v;
}

/**
 * @typedef {{ preset?: string, host?: string, username?: string, domain?: string, env?: string, ci?: string }} InitFlags
 */

/**
 * Runs init. `interactive`: ask questions (a terminal, and no --yes). `validate(file, env)` must throw when the
 * CLI would reject the settings of that environment of the file. Returns the paths it wrote (none in a dry run).
 *
 * @param {{
 *   input: NodeJS.ReadableStream, output: NodeJS.WritableStream, cwd: string, file: string, force: boolean,
 *   interactive: boolean, dryRun: boolean, flags: InitFlags, lang: import('./messages.js').Lang, version: string,
 *   validate: (file: string, env: string) => void,
 * }} opts
 * @returns {Promise<string[]>}
 */
async function runInit({ input, output, cwd, file, force, interactive, dryRun, flags, lang, version, validate }) {
  const p = createPrompter(input, output);
  const say = p.say;
  try {
    const out = path.resolve(cwd, file);
    if (!fs.statSync(path.dirname(out), { throwIfNoEntry: false })?.isDirectory()) {
      throw new MddError('MDD-120', `Directory for the config file does not exist: ${path.dirname(out)}`);
    }
    const rel = path.relative(cwd, out) || out;
    const update = fs.existsSync(out) && !force;
    /** @type {Record<string, any>} */
    const existing = update ? readConfigFile(out) : {};
    const detected = detectProject(cwd);

    say(t(lang, 'init.intro'));
    const facts = [
      detected.platform !== 'none' ? `git ${detected.platform}` : '',
      detected.presets.length ? `preset ${detected.presets.join(' / ')}` : '',
      detected.build ? `${detected.packageManager} run build → ${detected.buildDir}/` : '',
      update ? rel : '',
    ].filter(Boolean);
    say(t(lang, 'init.detected', { what: facts.join(', ') || t(lang, 'init.detected.none') }));
    if (interactive) say(t(lang, 'init.enter'));

    // Defaults: flags, then the existing file, then what was detected.
    const existingEnvs = Object.keys(existing.environments ?? {});
    const firstEnv = flags.env?.split(',')[0]?.trim() || existingEnvs[0] || 'production';
    /** @type {Record<string, string>} */
    const defaults = {
      preset: flags.preset ? presetArg(flags.preset) : existing.preset || (detected.presets.length === 1 ? detected.presets[0] : ''),
      server: flags.host && flags.username ? `${flags.username}@${flags.host}`
        : existing.host && existing.username ? `${existing.username}@${existing.host}` : '',
      envs: flags.env || (existingEnvs.length ? existingEnvs.join(', ') : 'production'),
      ci: flags.ci ? ciArg(flags.ci) : detected.ci,
    };
    // --domain: one per environment, comma-separated in the order of --env.
    const flagDomains = (flags.domain ?? '').split(',').map((d) => d.trim());
    const flagEnvs = flags.env ? flags.env.split(',').map((e) => e.trim()) : [firstEnv];
    const domainOf = (/** @type {string} */ env) => flagDomains[flagEnvs.indexOf(env)] || existing.environments?.[env]?.domain || '';

    /** @type {{ preset: string, username: string, host: string, envs: string[], ci: string }} */
    let a;
    /** @type {{ name: string, domain: string }[]} */
    let envs;
    if (interactive) {
      const presetList = [...new Set(PRESETS.map((x) => x.name))].join(', ');
      const preset = await p.ask({ title: t(lang, 'init.q.preset'), help: [t(lang, 'init.q.preset.help', { list: presetList })], def: defaults.preset, check: presetArg });
      const server = await p.ask({ title: t(lang, 'init.q.server'), help: [t(lang, 'init.q.server.help')], def: defaults.server, check: serverArg });
      const names = await p.ask({ title: t(lang, 'init.q.envs'), help: [t(lang, 'init.q.envs.help', { branch: detected.branch })], def: defaults.envs, check: envsArg });
      envs = [];
      for (const name of names) {
        const domain = await p.ask({ title: t(lang, 'init.q.domain', { env: name }), help: [t(lang, 'init.q.domain.help')], def: domainOf(name), check: validateDomain });
        envs.push({ name, domain });
      }
      const ci = await p.ask({ title: t(lang, 'init.q.ci'), help: [t(lang, 'init.q.ci.help')], def: defaults.ci, check: ciArg });
      a = { preset, ...server, envs: names, ci };
    } else {
      // Without questions: every answer must come from a flag, the existing file or detection.
      const server = flags.host
        ? { host: validateSshHost(flags.host, { allowAlias: true }), username: flags.username ? validateUsername(flags.username) : existing.username ?? '' }
        : { host: existing.host ?? '', username: flags.username ? validateUsername(flags.username) : existing.username ?? '' };
      const names = envsArg(defaults.envs);
      envs = names.map((name) => ({ name, domain: domainOf(name) }));
      const missing = [
        !defaults.preset && `--preset (${detected.presets.length > 1 ? `detected several: ${detected.presets.join(', ')}` : 'nothing detected'})`,
        !server.host && '--host',
        !server.username && '--username',
        envs.some((e) => !e.domain) && '--domain',
      ].filter(Boolean);
      if (missing.length > 0) throw new MddError('MDD-603', `init without questions needs: ${missing.join(', ')}`);
      for (const e of envs) validateDomain(e.domain);
      a = { preset: defaults.preset, ...server, envs: names, ci: defaults.ci };
    }

    // static@1 uploads dist/; a build that writes elsewhere sets the source.
    const source = a.preset.startsWith('static@') && detected.buildDir && detected.buildDir !== 'dist' ? detected.buildDir : undefined;
    const config = configObject({ preset: a.preset, host: a.host, username: a.username, envs, source, existing });
    const configText = `${JSON.stringify(config, null, 2)}\n`;
    checkConfig(configText, envs, validate);

    const { commit } = releaseRef(version);
    const ci = ciFiles(a.ci, { envs, branch: detected.branch, packageManager: detected.packageManager || 'npm', lockfile: detected.lockfile, build: detected.build, buildDir: detected.buildDir, version, commit });
    /** @type {{ path: string, content: string, mode: 'new' | 'update' | 'keep' | 'append' }[]} */
    const plan = [{ path: rel, content: configText, mode: update ? 'update' : 'new' }];
    for (const f of ci) plan.push({ ...f, mode: fs.existsSync(path.join(cwd, f.path)) && !force ? 'keep' : 'new' });
    const owners = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'].find((f) => fs.existsSync(path.join(cwd, f)));
    if (owners) {
      const add = codeownersLines(fs.readFileSync(path.join(cwd, owners), 'utf8'), [rel, ...ci.map((f) => f.path)]);
      if (add) plan.push({ path: owners, content: `${add}\n`, mode: 'append' });
    }

    say();
    say(t(lang, 'init.files'));
    for (const f of plan) say(t(lang, /** @type {any} */ (`init.file.${f.mode}`), { file: f.path }));
    if (dryRun) {
      for (const f of plan.filter((x) => x.mode !== 'keep')) {
        say();
        say(`--- ${f.path}`);
        say(f.content.trimEnd());
      }
      say();
      say(t(lang, 'init.dry_run'));
      return [];
    }
    if (interactive && !(await p.yesNo({ title: t(lang, 'init.q.write'), help: [], def: true }))) {
      throw new MddError('MDD-601', 'Nothing written');
    }

    const written = [];
    for (const f of plan) {
      if (f.mode === 'keep') continue;
      const target = path.join(cwd, f.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (f.mode === 'append') {
        const current = fs.readFileSync(target, 'utf8');
        fs.appendFileSync(target, `${current.endsWith('\n') || current === '' ? '' : '\n'}${f.content}`);
      } else {
        fs.writeFileSync(target, f.content, { flag: f.mode === 'new' && !force ? 'wx' : 'w' });
      }
      written.push(f.path);
    }

    say();
    if (!commit && ci.length > 0) say(`! ${t(lang, 'init.no_commit', { placeholder: SHA_PLACEHOLDER })}`);
    for (const f of ci) if (a.ci === 'forgejo' || a.ci === 'bitbucket') say(`! ${t(lang, 'init.unverified', { file: f.path })}`);
    const env = envs[0].name;
    const secret = `init.next.secret.${a.ci}`;
    const steps = [
      t(lang, 'init.next.known_hosts', { file: rel, host: a.host }),
      t(lang, /** @type {any} */ (secret), { env, file: rel }),
      t(lang, 'init.next.doctor', { file: rel, env }),
      ...(written.length ? [t(lang, 'init.next.commit', { files: written.join(' ') })] : []),
    ];
    say(t(lang, 'init.next'));
    steps.forEach((s, i) => say(`  ${i + 1}. ${s}`));
    return written;
  } finally {
    p.close();
  }
}

/**
 * The CLI must accept every environment of the file it writes: checked on a temporary copy.
 *
 * @param {string} text
 * @param {{ name: string }[]} envs
 * @param {(file: string, env: string) => void} validate
 */
function checkConfig(text, envs, validate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mydevil-deploy-init-'));
  try {
    const file = path.join(dir, 'mydevil-deploy.json');
    fs.writeFileSync(file, text, { mode: 0o600 });
    for (const e of envs) {
      try {
        validate(file, e.name);
      } catch (err) {
        throw new MddError(err instanceof MddError ? /** @type {any} */ (err).code : 'MDD-601', `The answers do not form a valid configuration (${e.name}): ${detailOf(err)}`);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export { runInit, presetArg, serverArg, envsArg };
