// Downloads the finished integration job's log and annotations through the GitHub API and checks that:
//   1. no line of the private key used in that job appears in the log (masking worked),
//   2. no private key armor line ("-----BEGIN ... PRIVATE KEY-----") appears unmasked,
//   3. a workflow command printed by the remote server was NOT executed by the runner (no annotation),
//      although its raw text did reach the log — proving the test actually exercised it,
//   4. a canary from the remote command is present — proving we scanned the right, complete log.
// Only counts are printed; log content is never echoed.

import * as scan from './log-scan.js';

const env = (name) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};

const API = process.env.GITHUB_API_URL || 'https://api.github.com';
const TOKEN = env('GITHUB_TOKEN');
const REPO = env('GITHUB_REPOSITORY');
const RUN_ID = env('GITHUB_RUN_ID');
const RUN_ATTEMPT = process.env.GITHUB_RUN_ATTEMPT || '1';
const JOB_NAME = env('IT_JOB_NAME');
const KEY_HASHES = env('IT_KEY_HASHES').split(/\s+/).filter(Boolean);
const CANARY = env('IT_CANARY');
const INJECTED_LINE = env('IT_INJECTED_LINE');
const INJECTED_MARKER = env('IT_INJECTED_MARKER');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(pathOrUrl, { redirect = 'follow' } = {}) {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${API}${pathOrUrl}`;
  if (!url.startsWith(`${API}/`)) throw new Error('Refusing to send the token outside the GitHub API');
  return fetch(url, {
    redirect,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
}

async function apiJson(path) {
  const res = await api(path);
  if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status}`);
  return res.json();
}

async function findJob() {
  const data = await apiJson(`/repos/${REPO}/actions/runs/${RUN_ID}/attempts/${RUN_ATTEMPT}/jobs?per_page=100`);
  const job = data.jobs.find((j) => j.name === JOB_NAME);
  if (!job) throw new Error(`Job "${JOB_NAME}" not found in run ${RUN_ID} attempt ${RUN_ATTEMPT}`);
  if (job.status !== 'completed') throw new Error(`Job "${JOB_NAME}" is ${job.status}, expected completed`);
  return job;
}

// The logs endpoint answers with a redirect to short-lived blob storage. The redirect is followed
// manually WITHOUT the Authorization header, so the token is only ever sent to the GitHub API.
// Logs can take a few seconds to become available after the job finished.
async function downloadLog(jobId) {
  for (let attempt = 1; attempt <= 12; attempt++) {
    const res = await api(`/repos/${REPO}/actions/jobs/${jobId}/logs`, { redirect: 'manual' });
    if (res.status === 302 || res.status === 301) {
      const blob = await fetch(res.headers.get('location'));
      if (blob.ok) return blob.text();
    } else if (res.ok) {
      return res.text();
    }
    await sleep(5000);
  }
  throw new Error('Job log was not available after 60 seconds');
}

async function main() {
  const job = await findJob();
  const log = await downloadLog(job.id);
  const checkRunId = job.check_run_url.split('/').pop();
  if (!/^\d+$/.test(checkRunId)) throw new Error('Unexpected check_run_url');
  const annotations = await apiJson(`/repos/${REPO}/check-runs/${checkRunId}/annotations?per_page=100`);

  const checks = [
    ['log was downloaded and is the right one (canary present)', scan.hasLine(log, CANARY)],
    ['no private key line in the log', scan.countKeyLeaks(log, KEY_HASHES) === 0],
    ['no unmasked private key armor in the log', scan.countKeyArmor(log) === 0],
    ['injected workflow command reached the log as plain text', scan.hasLine(log, INJECTED_LINE)],
    [
      'injected workflow command was not executed (no annotation)',
      !annotations.some((a) => `${a.title || ''} ${a.message || ''}`.includes(INJECTED_MARKER)),
    ],
  ];

  console.log(`Scanned ${scan.logLines(log).length} log lines and ${annotations.length} annotations of job "${JOB_NAME}".`);
  let failed = 0;
  for (const [name, ok] of checks) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (!ok) failed++;
  }
  if (failed) {
    console.log(`::error::Log safety check failed (${failed} of ${checks.length}). Inspect the "${JOB_NAME}" job log.`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.log(`::error::${String(err.message).replace(/\r?\n/g, ' ')}`);
  process.exit(1);
});
