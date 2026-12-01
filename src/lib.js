// @ts-check
// Transitional re-export of the modules split out of this file (milestone M0). New code imports the
// modules directly; this file goes away at the end of M0.

export { getInput, getBooleanInput, getMultilineInput, escapeData, setSecret, info, setFailed, saveState, getState, setOutput } from './workflow.js';
export { validateHost, validateSshHost, validateDomain, validatePort, validateUsername, validateTarget, resolveSource, ALWAYS_EXCLUDED, validateExcludes, validateWarmupUrl } from './validate.js';
export { opensshCipherName, normalizePrivateKey, normalizeKnownHosts, sshOptions, localSshOptions, writeKeyFiles, childEnv, runProcess, randomToken } from './ssh.js';
export { quoteForRsyncShell, buildRsyncArgs } from './rsync.js';
export { assertSafeRemotePath, remoteSh } from './remote/sh.js';
export { atomicPaths, refersToLiveDir, validateAtomicExcludes, atomicCarryOverScript, validatePreserve, atomicPrepareScript, atomicPreserveScript, atomicSwapScript } from './remote/atomic.js';
export { validateDbEngine, validateDbIdentifier, validateBackupDir, validateBackupKeep, backupTimestamp, dbBackupScript, dbRestoreHint } from './remote/db.js';
