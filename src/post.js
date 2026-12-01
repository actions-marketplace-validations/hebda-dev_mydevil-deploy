// "post" step: fallback removal of the key in case main.js was interrupted.
import fs from 'node:fs';
import path from 'node:path';
import { getState } from './workflow.js';

const dir = getState('tmp_dir');
const base = process.env.RUNNER_TEMP;

if (dir && base) {
  const resolved = path.resolve(dir);
  const baseResolved = path.resolve(base);
  // Only remove our own directory inside RUNNER_TEMP.
  if (resolved.startsWith(baseResolved + path.sep) && path.basename(resolved).startsWith('mydevil-deploy-')) {
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}
