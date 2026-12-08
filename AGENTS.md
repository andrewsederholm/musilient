# Notes for AI coding agents

This repo is **Musilient**: a self-hosted music server (one Docker container) plus web, desktop,
Android, iOS and TV clients. It started as a fork of lukasbaxter/slopify (v0.1.218). It is now an
independent project: never pull from or open PRs against the old upstream.

## Ground rules

- **Ask before acting.** Propose a plan and get the owner's OK before code changes, commits,
  pushes, new dependencies or installing tools. Reading and investigating is always fine.
- **Pushing to `main` deploys.** Every push to `main` builds `ghcr.io/andrewsederholm/musilient`
  (`latest`, `main`, `sha-<sha>`) through `.github/workflows/image.yml`, and production picks up
  `:latest` automatically overnight. Only push when the owner has said so for that change.
- **Work happens on `main`.** The owner prefers small, direct commits on `main` over PRs.
- **This repo is public.** Never commit secrets, hostnames, IP addresses or admin/ops commands
  (such as unblock or reset commands). Those belong in the owner's private docs.
- **Licensing:** the code is AGPL-3.0-or-later. Keep the original author's copyright and the AGPL
  notices. The Musilient logo is all rights reserved (see `docs/NOTICE`).
- The image is **amd64 only**. Don't add arm64. The workflow has no test step (owner's choice).

## Layout

| Path | What |
|---|---|
| `server/` | Node/TypeScript API + scanner (Fastify, SQLite). Tests are `*.test.ts` next to the code (vitest). |
| `web/` | Web app (React/Vite) |
| `android/`, `ios/`, `tv/`, `mobile/`, `desktop/` | Native and desktop clients |
| `e2e/` | Playwright tests |
| `fixtures/` | Generator for a fake 30-track test library |
| `tools/` | Dev scripts (logo export, licenses, i18n, test-areas) |
| `docs/` | User docs (`backup-and-upgrade.md`, `configuration.md`, ...) |

## Develop and test

See the "Develop" section of `README.md`. In short:

```
npm install
npm run fixtures      # needs ffmpeg; without it ~80 server tests fail
npm test              # server unit tests (vitest)
npm run e2e           # Playwright; full run takes ~11 min
npx playwright test --project=chromium -g "<name>"   # targeted run
```

Things worth knowing:

- **Track id = MD5 of the decoded audio** (`server/src/ids.ts`). Moving, renaming or retagging a
  file keeps its id, so playlists don't break. Two files with identical audio are one track.
- **Migrations:** schema changes are numbered migrations in the server. Production has real data:
  call out every migration in your plan, and the owner backs up before deploying it.
- **Known flaky tests:** `api.test.ts` streaming tests (also fail at baseline in the full suite);
  `auth.regression` run alone needs the fixture track; the Playwright paper-theme "every screen"
  test is hover-flaky. Compare against a baseline run before blaming your change.
- **Stale test servers:** if e2e acts oddly, check for a leftover server with
  `pgrep -af '^node server/dist/index.js'`. Don't `pkill -f` a pattern that matches your own shell.
- Tests and e2e that enter wrong passwords set `LOGIN_BLOCK_AFTER=0` so the built-in IP blocking
  doesn't kick in.
- Native apps (Android/iOS) need their SDKs and aren't built in a plain Linux dev environment.

## Plan and status

- The **GitHub Project board** (owner's Projects, "Musilient") is the source of truth for status
  and order. Issues are grouped into milestones 1-7; every issue has a "Hurdles" section.
- Background (why/how/watch out for) lives in the owner's private wiki, not in this repo.
