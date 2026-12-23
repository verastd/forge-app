# Hand-back: staging feature flags 404 (Claude, Dec 23, 2026)

For the Codex Forge App session to integrate. Branch `claude/staging-same-origin-reads`, based on `main` 5b8f4ef (the release OVH staging runs). PR #86 was auto-closed by Foreman at G0 (no linked task), so integrate from the branch.

## Root cause

The browser reads the flags, the Propose floor and the task board in public, straight from `${NEXT_PUBLIC_API_URL}/api/*` (`@forge/flags/react`, `lib/proposals.ts`, `lib/api.ts`). Staging's APIs are private:

- **forge-staging (OVH):** the web build's `NEXT_PUBLIC_API_URL` is its own host. Next had no `/api/*` route (404 at the backend) and Traefik's allowlist routes no `/api/*`, `/propose` or `/studio` (503 at the edge). The API, `stage_api` on 127.0.0.1:8041, answers `/api/flags` 200 but only this server can reach it.
- **Studio pilot:** `forge_api.studio_staging` registers only `/api/studio/*` (by design, and `test_studio_staging.py` asserts `/api/health` 404), so a flag read forwarded there is 404 too.

`useFlags` fails closed, so every flag read as off, and the floor and board couldn't load.

## Fix

- `1eea321` `apps/web/src/app/api/[...path]/route.ts` and `apps/web/src/lib/public-reads.ts`: a same-origin, GET-only mirror of exactly the public reads (`flags`, `health`, `proposals[?decidedBefore=N]`, `proposals/{id}`, `proposals/{id}/comments[?before=N]`, `bridge/{tasks,rails}`, `bridge/{tasks,status,checks}/{id}`) to `FORGE_API_URL`, forwarded as nobody through `lib/bff-forward.ts`. Other paths 404, a bad cursor 400 `invalid_request`. It answers 503 `not_configured` unless `FORGE_API_URL` is set and is another origin than `NEXT_PUBLIC_API_URL` and the request, so it can't loop and flags still fail closed. Deployments with a public API (production) are unaffected: their browser never asks this origin.
- `68f876d` `FORGE_WEB_FLAGS=1`: `/api/flags` answered from the web tier's own `loadFlags()` for the Studio pilot, whose API has no flags route. Leave it unset wherever the API serves `/api/flags`, so an API-only kill switch still reads as off.

## Tests

- `apps/web/src/app/api/[...path]/route.test.ts`: 45 vitest cases (allowlist, cursors, loop guard, no browser headers forwarded, refusal pass-through, 503/502 fail-closed, web-served flags and their fail-closed path).
- `eslint` + `tsc --noEmit` on apps/web, full apps/web vitest (110 tests), `next build`, and a live smoke run: `next start` with `NEXT_PUBLIC_API_URL` = its own origin and `FORGE_API_URL` = a loopback `uvicorn forge_api.main:app`. `/api/flags` 200, `/api/proposals` 200, bad cursor 400, `/api/proposals/me` 404, POST 405.

- Gauntlet run 51216474040 on the closed PR #86 (head 02d805c): security, hygiene, e2e and tests all passed.

## Merge notes for Codex

- `apps/web/vitest.config.mts`: your branch adds `src/app/studio/**`, this adds `src/app/api/**`. Keep both.
- No file on `codex/studio-pilot-license` is touched.
- ~~For the Studio Preview: set `NEXT_PUBLIC_API_URL` to the Studio web's own origin and `FORGE_WEB_FLAGS=1` on that Vercel project, after merging this into your branch.~~ Withdrawn Dec 23: TD decided to leave the Studio Preview as it is. See "Studio Preview: leave it" below.

## Staging config (OVH, applied by ovh-claude Dec 23 01:09-01:14 UTC)

- forge-bridge-staging web runs release 1eea321 (built with web.env, the 11 `/creator/*` rewrites merged into its routes manifest). Rollback: restore `forge-bridge-staging-web.service` from `/root/forge-staging-backups/20261223T010905Z/`, daemon-reload, restart.
- Traefik `forge-bridge-stage.yaml` now routes `GET /api/*`, `/propose*`, `/contribute*`, `/bff/proposals*`, `/bff/notifications*`, `/bff/bridge/*` (not `/studio`). Rollback: restore the YAML from the same backup dir.
- `proposals` and `house_spec` true in both staging `FORGE_FLAGS_JSON`. Rollback: restore web.env and api.env, restart both units.
- Verified from the box: `/api/flags` 200 with `proposals:true`, `/api/proposals` 200, `/propose` 200.

## Remaining blockers for the rehearsal

- **Admin and seconding (first blocker):** `stage_api` admits only GitHub id 321841947 (spsaustin) and `FORGE_ADMIN_IDS` is unset, so nobody is an admin on staging and nobody can second (`own_proposal`). Needs TD's call on which accounts.
- **House PRD:** the staging API has no `ANTHROPIC_API_KEY` and `FORGE_HOUSE_WORKER=off`, so the House reports `not_configured`.
- **Publishing:** staging's task source is live GitHub (`UPSTREAM_REPO` verastd/forge-app). `publish()` needs exactly one open, maintainer-labelled `forge-proposal:<id>` issue on the real, public repo, with scope labels matching the draft (409 `proposal_issue_required` otherwise). Prod Foreman (`forge-foreman[bot]`) handles the claim.
- **Staging MCP** offers only `whoami` (stage_api override).
- **Vercel (read by the ClaudeDuet main session Dec 23, no changes made):** the `forge-app` project in team Vera is the production web (last production deploy main 5b8f4ef, Dec 2). Branch previews of this branch built fine (1eea321 through ebd553b). Env names on preview and production: `NEXT_PUBLIC_API_URL`, `FORGE_API_URL`, `FORGE_FLAGS_JSON`, `LIVEKIT_*`; production only: `FORGE_SESSION_SECRET`, `FORGE_API_ASSERTION_SECRET`, `FORGE_PUBLIC_ORIGIN`, `GITHUB_APP_CLIENT_ID/SECRET`. So `forge-app` previews can't sign anyone in and aren't a usable rehearsal surface. `FORGE_WEB_FLAGS` is set nowhere. ~~The Studio Preview (`forge-meadowbrook-studio-staging.vercel.app`) is a different Vercel project, whose env has not been read yet. Set it as in the merge notes.~~ Corrected below: it is an alias in this same `forge-app` project.

## Rehearsal progress (Dec 23, 02:00 UTC)

- Staging now admits verastd (320311834, the only admin) and spsaustin (321841947). Backup `/root/forge-staging-backups/20261223T013038Z-admin/`.
- TD added `https://forge-staging.40-160-143-106.sslip.io/auth/callback` to the `multyverz-forge-staging-sign-in` GitHub App. It previously had only the Vercel Studio callback, so GitHub refused the staging sign-in.
- The forge-staging Traefik router now sends every path except `/creator/*` to Next, and `/creator/*` keeps its narrow guard. Apps and account pages had been 503s from the old path allowlist. Backup `/root/forge-staging-backups/20261223T020022Z-host-rule/`.
- **Proposal 1** passed by unanimous consent at 01:43:49Z (moved by verastd, seconded by spsaustin, 2 of 2 eligible consented, test timers on). The fallback draft task is made (S, T0) but not published.
- Stale: `forge-bridge-staging-web.service.d/80-creator-job.conf` bind-mounts a Studio routes manifest onto the old 5b8f4ef release path. It does nothing now, because the 1eea321 release carries the creator rewrites itself. Repoint or remove it.
- Staging lacks `GITHUB_REPO_CLIENT_ID/SECRET` and routes no `/auth/github/repo`, so the "your copy" and "Send for review" flows are off there.
- Next, each waiting on TD: the House PRD (staging Anthropic key plus `FORGE_HOUSE_WORKER`), then the public `forge-proposal:1` issue on verastd/forge-app for publication and the Foreman claim.

## Studio Preview: leave it (Dec 23, 04:20 UTC)

TD's call: leave the Studio Preview as it is and keep proposal testing on OVH staging. Nothing on Vercel was changed.

- `forge-meadowbrook-studio-staging.vercel.app` is an alias in the `forge-app` project (`prj_IIKe0cQLIDJg5w6Gj2vKKFN0q50K`), not a separate project. It points at `dpl_Dn8HC5kfUhPXJjenHiw9dWdCNxUd`, a CLI deploy from Dec 8 with no git metadata. Its build env was passed at deploy time, so editing the project's env does nothing for it until someone redeploys that alias.
- Read on the live Preview: `/unconfigured/api/flags` 404 (Next not-found), `/bff/proposals/me` 401 `unauthenticated`, CSP `connect-src 'self'` plus LiveKit.
- Why a new API address can't fix Bring a proposal there: a signed-in submit goes `/bff/proposals` to `FORGE_API_URL`, which on this pilot is the Studio-only API (`forge_api.studio_staging`, `/api/studio/*` only, per `docs/creator-job-v1/meadowbrook-integration.md` on `codex/studio-pilot-license`). A correct `NEXT_PUBLIC_API_URL` would fix the settings read and the form would show, but every submit would still 404. Repointing `FORGE_API_URL` would break the Meadowbrook Studio pilot.
- The full staging API (`stage_api`, 127.0.0.1:8041 on OVH) is loopback-private with its own assertion secret, so Vercel can't reach it. Allowing the Preview's origin in CORS wouldn't help either: the page's CSP blocks cross-origin API calls unless `NEXT_PUBLIC_API_URL` names that origin at build time.
- Don't set `FORGE_WEB_FLAGS=1` on the Studio Preview: it would read `proposals` as on from `FORGE_FLAGS_JSON` and show a form whose submits can't land.
- If a Vercel proposal surface is ever wanted, it's a separate preview (not this alias) wired to a publicly reachable full staging API with matching assertion and session secrets and its own GitHub sign-in callback. That means exposing `stage_api` on the OVH box.
