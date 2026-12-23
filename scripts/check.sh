#!/usr/bin/env bash
# The one command that says whether a change is done. CI runs it on every PR.
# Needs no database: the tests use in-memory SQLite. ci-cd.yml adds Postgres, Redis and a browser test.
# Python 3.9, because that is what the Docker image runs. macOS needs `brew install portaudio` first.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1

die() { echo "check.sh: $*" >&2; exit 1; }
failed=()
run() { # run NAME DIR COMMAND...
  local name=$1 dir=$2
  shift 2
  echo "== $name"
  (cd "$dir" && "$@") || failed+=("$name")
}

PY=${CHECK_PYTHON:-}
[ -z "$PY" ] && [ -x .venv/bin/python ] && PY=$PWD/.venv/bin/python
if [ -z "$PY" ]; then
  echo "== building .venv"
  if command -v uv >/dev/null; then uv venv -q --seed --python 3.9 .venv
  else python3.9 -m venv .venv; fi || die "could not create a Python 3.9 environment"
  PY=$PWD/.venv/bin/python
  "$PY" -m pip install -q -r requirements.txt || {
    rm -rf .venv # a half-installed .venv would be picked up by the next run
    die "dependency install failed"
  }
fi
# Part of frontend/node_modules is committed (#29), so the folder and even .bin/vite can
# exist without a working install. Loading rollup proves the install is real.
if ! (cd frontend && node -e 'require("rollup")' 2>/dev/null); then
  npm --prefix frontend ci --no-audit --no-fund || die "npm ci failed in frontend/"
fi

run "backend tests" . "$PY" -m pytest tests/ -q -o log_cli=false
run "frontend build" frontend npm run -s build

if [ ${#failed[@]} -gt 0 ]; then
  printf 'FAILED: %s\n' "${failed[@]}"
  exit 1
fi
echo "All checks passed."
