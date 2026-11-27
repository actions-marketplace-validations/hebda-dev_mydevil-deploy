// Pure helpers used by verify-logs.js (and unit-tested in test/log-scan.test.js).
// They never return log content — only counts and booleans — so a failing check cannot itself leak.

import crypto from 'node:crypto';

// Job logs prefix every line with an ISO timestamp: "2026-11-29T15:30:00.1234567Z <text>".
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;

function logLines(text) {
  return String(text)
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((l) => l.replace(TIMESTAMP_RE, ''));
}

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

/**
 * Counts log tokens whose SHA-256 matches one of the private key's base64 lines.
 * Only hashes of the key are needed, so the key itself never has to leave the job that created it.
 */
function countKeyLeaks(text, keyHashes) {
  const wanted = new Set(keyHashes);
  if (wanted.size === 0) throw new Error('No key hashes given');
  let hits = 0;
  for (const line of logLines(text)) {
    for (const token of line.split(/[^A-Za-z0-9+/=]+/)) {
      if (token.length >= 16 && wanted.has(sha256(token))) hits++;
    }
  }
  return hits;
}

/** Counts unmasked PEM/OpenSSH private key armor lines. */
function countKeyArmor(text) {
  return logLines(text).filter((l) => /-----(BEGIN|END) [A-Z ]*PRIVATE KEY-----/.test(l)).length;
}

/** True if a line exactly equal to `expected` (ignoring surrounding whitespace) is present. */
function hasLine(text, expected) {
  return logLines(text).some((l) => l.trim() === expected);
}

export { logLines, countKeyLeaks, countKeyArmor, hasLine, sha256 };
