#!/usr/bin/env bash
# One shot real PostgreSQL concurrency run: locate or install the embedded PostgreSQL binaries,
# initdb, start a throwaway server on localhost, run `npm run test:pg`, stop and clean up.
#
# PostgreSQL refuses to run as root. When this script runs as uid 0 the server runs as the
# unprivileged user `nobody` through runuser. Everything lives under .pg-test (git ignored).
#
# Environment (all optional):
#   PG_TEST_HOME  working directory (default: <repo>/.pg-test)
#   PG_TEST_PORT  port (default: 54329)
#   PG_TEST_BIN   directory that contains bin/initdb, bin/pg_ctl, bin/postgres (skips the npm install)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOME_DIR="${PG_TEST_HOME:-$ROOT/.pg-test}"
PORT="${PG_TEST_PORT:-54329}"
PKG="@embedded-postgres/linux-x64@19.0.0-beta.20"
PASSWORD="paydeck-test-only"
DB="paydeck_test"

mkdir -p "$HOME_DIR"
HOME_DIR="$(cd "$HOME_DIR" && pwd)"

if [ -n "${PG_TEST_BIN:-}" ]; then
  BIN="$PG_TEST_BIN"
else
  BIN="$HOME_DIR/pkg/node_modules/@embedded-postgres/linux-x64/native"
  if [ ! -x "$BIN/bin/postgres" ]; then
    echo "pg-test: installing $PKG into $HOME_DIR/pkg"
    mkdir -p "$HOME_DIR/pkg"
    (cd "$HOME_DIR/pkg" && { [ -f package.json ] || echo '{"name":"pg-test-bin","private":true}' > package.json; } \
      && npm install --no-audit --no-fund --loglevel=error "$PKG")
  fi
fi
[ -x "$BIN/bin/postgres" ] || { echo "pg-test: no postgres binary at $BIN" >&2; exit 2; }

if [ "$(id -u)" = "0" ]; then
  RUN=(runuser -u nobody --)
  chmod -R a+rX "$HOME_DIR"
else
  RUN=()
fi

DATA="$HOME_DIR/data"
rm -rf "$DATA"
mkdir -p "$DATA"
[ "$(id -u)" = "0" ] && chown nobody "$DATA"
PWFILE="$HOME_DIR/pw"
echo "$PASSWORD" > "$PWFILE"
chmod 644 "$PWFILE"

stop() {
  "${RUN[@]}" "$BIN/bin/pg_ctl" -D "$DATA/d" -m fast stop >/dev/null 2>&1 || true
}
trap stop EXIT

"${RUN[@]}" "$BIN/bin/initdb" -D "$DATA/d" -U postgres --pwfile="$PWFILE" -A scram-sha-256 >"$HOME_DIR/initdb.log" 2>&1 \
  || { cat "$HOME_DIR/initdb.log" >&2; exit 3; }
"${RUN[@]}" "$BIN/bin/pg_ctl" -D "$DATA/d" -l "$DATA/server.log" -w \
  -o "-p $PORT -k $DATA -c listen_addresses=127.0.0.1 -c max_connections=100 -c fsync=off -c deadlock_timeout=200ms" start >/dev/null \
  || { cat "$DATA/server.log" >&2; exit 4; }

export PG_TEST_URL="postgres://postgres:$PASSWORD@127.0.0.1:$PORT/$DB"
cd "$ROOT"
set +e
npm run test:pg
STATUS=$?
set -e
exit "$STATUS"
