# CLAUDE.md

Carnatic music practice app: Flask + Flask-SocketIO backend (`app.py`, `api/`, `core/`, `modules/`),
React/TS frontend (`frontend/`). The browser streams mic audio over Socket.IO; the backend detects pitch
and maps it to a shruti.

## Domain rules

- Pitch maps to the 22-shruti system with just-intonation ratios (`core/models/shruti.py`), not Western
  12-tone equal temperament. Keep it that way: Carnatic intervals (Ri1/Ri2/Ri3...) fall between the
  semitones, so a 12-TET mapping would mark correct notes wrong.
- Sa is configurable (default 261.63 Hz, C4). Derive note frequencies from the student's Sa, because
  students pick their own pitch.
- "Correct" means within the cent tolerance (25 cents in `core/services/audio_engine.py`). The two
  `find_closest_shruti` functions in `shruti.py` default to 25 and 50 cents; pass the tolerance explicitly.

## Tests

```bash
bash scripts/check.sh     # the fast gate: these tests plus the frontend build. CI runs it on every PR
pytest tests/             # what CI runs; pytest.ini sets coverage scope and the --cov-fail-under ratchet
```

- Use plain `pytest`, not `make test`. The makefile adds `--cov=.`, which widens coverage past the
  `core`/`api`/`modules` scope that the ratchet is measured on, so the gate may not match CI.
- The coverage floor is 41%, a ratchet toward 80% (issue #13). Raise it when coverage goes up; never lower it.
- `pytest.ini` skips the browser tests. The one maintained e2e test needs a running app with the SPA built:
  `pytest tests/e2e/test_sarali_live_practice.py -o addopts=""` (see the `e2e-tests` job in
  `.github/workflows/ci-cd.yml` for the env). `tests/test_e2e_playwright.py` and
  `tests/e2e/test_performance_validation.py` target a UI that no longer exists (issue #19).
- Unit tests use in-memory SQLite (`create_app("testing")`). CI also starts Postgres + Redis and runs
  `python migrations/init_db.py init --force`. That needs `psycopg2-binary`, which `requirements.txt`
  leaves commented out.
- The frontend CI job is disabled (`if: false`) and calls scripts that don't exist (`type-check`,
  `test:coverage`). Locally: `cd frontend && npm run typecheck && npm run lint`.

## Running the app

- Python is 3.9 (Dockerfile and CI). Avoid newer syntax (`X | Y` unions, `match`).
- macOS needs `brew install portaudio` before `pip install -r requirements.txt`.
- Outside development, `app.py` refuses to start without `SECRET_KEY` (and `JWT_SECRET_KEY`), and needs
  `ALLOW_UNSAFE_WERKZEUG=1` for the threaded Socket.IO server. Set `SPA_DIST_DIR=frontend/dist` to serve
  the built SPA same-origin, as the Docker image does.

## Deploy

- The homelab pipeline deploys this app (`naren-m/homelab` `ci/apps.yaml`, entry `music`), so a merge to
  `main` is the deploy. Open PRs as drafts and merge only when CI is green. Manifests live in homelab `base/applications/music/`.
- `jenkins/` and this repo's `k8s/` are dead. In `ci-cd.yml`, `deploy-staging` and `deploy-production`
  are echo stubs.
