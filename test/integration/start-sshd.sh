#!/usr/bin/env bash
# Starts a throwaway, unprivileged OpenSSH server on 127.0.0.1 that plays the role of a MyDevil
# account in the integration workflow. Everything it creates is ephemeral and lives only for the job.
#
# Step outputs (GITHUB_OUTPUT): port, user, private_key, known_hosts, wrong_known_hosts, key_hashes.
set -euo pipefail

PORT="${IT_SSH_PORT:-2222}"
DIR="${RUNNER_TEMP:?RUNNER_TEMP is not set}/it-sshd"
SERVER_BIN="$HOME/it-server-bin"

rm -rf "$DIR" "$SERVER_BIN"
mkdir -m 700 "$DIR"
mkdir -p "$SERVER_BIN"

if [ ! -x /usr/sbin/sshd ]; then
  sudo apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends openssh-server >/dev/null
fi

ssh-keygen -q -t ed25519 -N '' -C it-host -f "$DIR/host_key"
ssh-keygen -q -t ed25519 -N '' -C it-wrong-host -f "$DIR/wrong_host_key"
ssh-keygen -q -t ed25519 -N '' -C it-client -f "$DIR/client_key"

# Mask the private key BEFORE it is written to a step output: the runner prints the `with:` inputs
# of every step that uses it, and step outputs are not secrets. This is exactly the kind of leak the
# verify-logs job checks for.
while IFS= read -r line; do
  [ -n "$line" ] && echo "::add-mask::$line"
done < "$DIR/client_key"

# Same restriction we recommend for real deploy keys.
echo "restrict $(cat "$DIR/client_key.pub")" > "$DIR/authorized_keys"

cat > "$DIR/sshd_config" <<EOF
Port $PORT
ListenAddress 127.0.0.1
HostKey $DIR/host_key
PidFile $DIR/sshd.pid
AuthorizedKeysFile $DIR/authorized_keys
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM no
StrictModes no
SetEnv PATH=$SERVER_BIN:/usr/local/bin:/usr/bin:/bin
EOF

# Fake MyDevil tools on the "server".
cat > "$SERVER_BIN/devil" <<'EOF'
#!/bin/sh
echo "devil $*" >> "$HOME/it-devil.log"
# The layout of the real "devil www list" (Polish header, empty line, one row per website).
if [ "$1 $2" = "www list" ]; then
  printf '%-39s%-9s%s\n' 'Nazwa domeny' 'Typ' 'Katalog / Adres docelowy'
  printf '\n'
  printf '%-39s%-9s%s\n' 'it.example.test' 'nodejs' "$HOME/domains/it.example.test"
fi
EOF
cat > "$SERVER_BIN/mysqldump" <<'EOF'
#!/bin/sh
# Records arguments and writes a fake dump to --result-file.
echo "$@" >> "$HOME/it-mysqldump.args"
for a in "$@"; do
  case "$a" in --result-file=*) echo "-- fake dump" > "${a#--result-file=}" ;; esac
done
EOF
chmod 755 "$SERVER_BIN/devil" "$SERVER_BIN/mysqldump"

/usr/sbin/sshd -t -f "$DIR/sshd_config"
/usr/sbin/sshd -f "$DIR/sshd_config" -E "$DIR/sshd.log"

for _ in $(seq 1 20); do
  if ssh-keyscan -p "$PORT" 127.0.0.1 >/dev/null 2>&1; then break; fi
  sleep 0.5
done
ssh-keyscan -p "$PORT" 127.0.0.1 >/dev/null 2>&1 || { echo "sshd did not start"; cat "$DIR/sshd.log"; exit 1; }

# Self-check: log in once and make sure the session finds the FAKE devil/mysqldump (the runner image
# ships a real mysqldump, and a login shell could reset PATH).
echo "[127.0.0.1]:$PORT $(cut -d' ' -f1,2 "$DIR/host_key.pub")" > "$DIR/known_hosts"
resolved=$(ssh -F /dev/null -i "$DIR/client_key" -o IdentitiesOnly=yes -o BatchMode=yes \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$DIR/known_hosts" -p "$PORT" \
  "$(id -un)@127.0.0.1" 'command -v devil; command -v mysqldump')
expected=$(printf '%s\n%s' "$SERVER_BIN/devil" "$SERVER_BIN/mysqldump")
if [ "$resolved" != "$expected" ]; then
  echo "::error::SSH sessions do not use the fake server tools (got: $resolved)"
  exit 1
fi

key_hashes=""
while IFS= read -r line; do
  case "$line" in ''|-----*) continue ;; esac
  key_hashes="$key_hashes $(printf '%s' "$line" | sha256sum | cut -d' ' -f1)"
done < "$DIR/client_key"

delim="EOF_$(openssl rand -hex 16)"
{
  echo "port=$PORT"
  echo "user=$(id -un)"
  echo "known_hosts=[127.0.0.1]:$PORT $(cut -d' ' -f1,2 "$DIR/host_key.pub")"
  echo "wrong_known_hosts=[127.0.0.1]:$PORT $(cut -d' ' -f1,2 "$DIR/wrong_host_key.pub")"
  echo "key_hashes=${key_hashes# }"
  echo "private_key<<$delim"
  cat "$DIR/client_key"
  echo "$delim"
} >> "$GITHUB_OUTPUT"

echo "Throwaway SSH server listening on 127.0.0.1:$PORT"
