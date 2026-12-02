#!/usr/bin/env bash
# Runs the job of ci/gitlab.yml as a GitLab runner would: in its pinned image, with its variables, before_script and
# script, the deploy key as a file (a File variable), against the throwaway SSH server of start-sshd.sh. The CLI
# comes from this checkout (npm pack), through the template's own `npx mydevil-deploy@$MYDEVIL_DEPLOY_VERSION`.
#
# Needs: docker, the server started (RUNNER_TEMP/it-sshd), IT_PORT, IT_USER and IT_KNOWN_HOSTS.
set -euo pipefail

: "${RUNNER_TEMP:?}" "${IT_PORT:?}" "${IT_USER:?}" "${IT_KNOWN_HOSTS:?}"
root=$(cd "$(dirname "$0")/../.." && pwd)
key="$RUNNER_TEMP/it-sshd/client_key"
work="$RUNNER_TEMP/gitlab-template"
rm -rf "$work"
mkdir -p "$work/pkg" "$work/project/.git"

# The package as npm would publish it.
(cd "$root" && npm pack --silent --pack-destination "$work/pkg" >/dev/null)
tgz=$(cd "$work/pkg" && ls mydevil-deploy-*.tgz)

# A project as init would leave it: the config file next to the site, committed.
cd "$work/project"
echo gitlab-release > index.html
echo '[core]' > .git/config
node -e '
  const [port, user, knownHosts] = process.argv.slice(1);
  const config = {
    host: "127.0.0.1", port, username: user, known_hosts: knownHosts, source: ".", health_url: "off",
    environments: { production: { domain: "it.example.test" } },
  };
  require("node:fs").writeFileSync("mydevil-deploy.json", JSON.stringify(config, null, 2) + "\n");
' "$IT_PORT" "$IT_USER" "$IT_KNOWN_HOSTS"

# The website's directory, which MyDevil creates with the website.
mkdir -p "$HOME/domains/it.example.test"

image=$(node "$root/test/integration/gitlab-job.js" image)
script=$(node "$root/test/integration/gitlab-job.js" script)
docker pull -q "$image" >/dev/null

run_job() {
  docker run --rm --network host -v "$work/project:/builds/project" -w /builds/project -v "$work/pkg:/pkg:ro" \
    -e CI=true -e MYDEVIL_DEPLOY_VERSION="file:/pkg/$tgz" -e MYDEVIL_ENV=production "$@" \
    "$image" sh -c "$script"
}

echo "== the job without the File variable must stop with its hint"
if run_job > "$work/no-key.log" 2>&1; then
  echo "::error::the job ran without MYDEVIL_SSH_KEY_FILE"; cat "$work/no-key.log"; exit 1
fi
grep -q 'Add the deploy key as a File variable MYDEVIL_SSH_KEY_FILE' "$work/no-key.log" || { cat "$work/no-key.log"; exit 1; }

echo "== the job with the deploy key as a File variable"
run_job -v "$key:/run/secrets/MYDEVIL_SSH_KEY_FILE:ro" -e MYDEVIL_SSH_KEY_FILE=/run/secrets/MYDEVIL_SSH_KEY_FILE \
  2>&1 | tee "$work/job.log"
test "${PIPESTATUS[0]}" -eq 0

echo "== verify"
site="$HOME/domains/it.example.test/public_nodejs"
grep -qx gitlab-release "$site/index.html"
test -f "$site/.mydevil-deploy/release.json"
test ! -e "$site/.git"
test ! -e "$site/mydevil-deploy.json"
grep -qx 'devil www restart it.example.test' "$HOME/it-devil.log"
# Not one line of the private key in the job's log (GitLab cannot mask a multi-line value).
while IFS= read -r line; do
  case "$line" in ''|-----*) continue ;; esac
  if grep -qF -- "$line" "$work/job.log" "$work/no-key.log"; then
    echo "::error::a line of the private key is in the job log"; exit 1
  fi
done < "$key"
echo "GitLab template job: OK"
