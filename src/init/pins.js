// @ts-check
// What generated CI files pin: the GitHub Actions they use (the same commits as this repository's own workflows;
// test/init.test.js checks that) and the Node.js image for GitLab and Bitbucket (the same as ci/gitlab.yml).
import fs from 'node:fs';

const ACTIONS = Object.freeze({
  checkout: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
  setupNode: 'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0',
  uploadArtifact: 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2',
  downloadArtifact: 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2',
});

/** node:24 on Alpine, pinned by the digest of its multi-platform index (Docker Hub, 2026-12-01). */
const NODE_IMAGE = 'node:24.23.0-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c';

/**
 * The release this copy of the package was published from: data/release.json, written by the publish workflow
 * (.github/workflows/publish.yml) from the release's commit. A copy that was not published (a git checkout) has
 * none, and generated files then carry a placeholder that check reports.
 *
 * @param {string} version the package version
 * @returns {{ version: string, commit: string }}
 */
function releaseRef(version) {
  try {
    const r = JSON.parse(fs.readFileSync(new URL('../../data/release.json', import.meta.url), 'utf8'));
    if (r.version === version && /^[0-9a-f]{40}$/.test(r.commit)) return { version, commit: r.commit };
  } catch {
    // not a published copy
  }
  return { version, commit: '' };
}

export { ACTIONS, NODE_IMAGE, releaseRef };
