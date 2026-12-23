# Hand-back: Claude's Forge App work (Dec 23, 2026)

For the Codex Forge App session to integrate. Everything is on branch
`claude/supabase-sign-in`, which contains `claude/staging-same-origin-reads`.
Foreman closes pull requests that have no linked task at G0, so integrate from
the branch. Each feature stays off until its setting is present, so merging it
changes nothing on a server that doesn't set them.

## 1. Public reads on a server whose API is private (1eea321, 68f876d)

**Cause.** The browser reads flags, the Propose floor and the task board from
`${NEXT_PUBLIC_API_URL}/api/*`. Where that URL is the web's own host and the
API is private, nothing answered `/api/*`, `useFlags` failed closed and every
flag read as off.

**Fix.** `apps/web/src/app/api/[...path]/route.ts` + `lib/public-reads.ts`: a
same-origin, GET-only mirror of exactly the public reads, forwarded to
`FORGE_API_URL` as nobody. Other paths 404; it answers 503 `not_configured`
unless `FORGE_API_URL` is another origin than `NEXT_PUBLIC_API_URL` and the
request. `FORGE_WEB_FLAGS=1` answers `/api/flags` from the web's own
`loadFlags()`, for an API with no flags route. Tests: `route.test.ts` (45).

## 2. Proposing before sign-in, Suggest a change (958856a, 4d0186a, ead5ef9, 99e15ac)

- `lib/proposal-draft.ts`: the New proposal form keeps its draft on the
  device (7 days) through sign-in and reloads; `?about=` prefills "Suggestion
  for <thing>". `/propose/new` is no longer behind the middleware.
- `/apps`: each tile links "Suggest a change to <app>".
- `lib/publish-issue.ts` + `propose/[id]/IssuePrep.tsx`: the admin panel writes
  the publish issue (Task Spec, `forge-scope` block from the house's scope,
  labels) and opens GitHub's filled form.
- `app/favicon.ico`, `icon.svg`, `robots.ts`.

## 3. Sign-in through Multyverz's Supabase (d96e124, 384e813)

TD's decision: Forge signs in through the Supabase project Multyverz uses, so
one GitHub or Discord account works in both.

- `packages/auth/src/supabase.ts`: Supabase's PKCE code flow. A GitHub
  identity signs in exactly as FORGE's own GitHub sign-in (GitHub id and
  login), so admins, rosters, claims and GitHub-id checks are unchanged, and is
  preferred when an account has both. A Discord identity is `discord:<id>`
  with a `d.` handle and member id `dc:<id>`: like a Google member it can
  propose, second and vote, never pass for GitHub, never be an admin. The
  Supabase session is signed out after the exchange; no token is kept.
- Routes `/auth/supabase` and `/auth/supabase/callback`; transaction purpose
  `supabase`; `/signin` offers GitHub and Discord through Supabase when
  `FORGE_SUPABASE_URL` and `FORGE_SUPABASE_ANON_KEY` are set. "Your copy" works
  with a GitHub sign-in through Supabase too.
- `dc:` added to `AVATAR_MEMBER_ID`/`AVATAR_ROBOT_ID` on both sides
  (`packages/shared`, `models.py`) and the avatars BFF; `identity.py` accepts
  the Discord pair.
- The Supabase project needs `<FORGE_PUBLIC_ORIGIN>/auth/supabase/callback` in
  its allowed redirect URLs.
- Tests: `packages/auth/src/supabase.test.ts` (29),
  `apps/api/tests/test_discord_members.py`.

## 4. Publish files its own issue (ed87c57)

`services/issue_writer.py`: with `FORGE_ISSUE_WRITE_TOKEN_FILE` set (a GitHub
App installation token with Issues write on the upstream repo, renewed
outside the API), Publish on a live build files the proposal's issue when none
carries `forge-proposal:<id>`, then publishes it. Idempotent (it reuses an open
issue with the label) and serialized. No house scope is 409
`proposal_scope_required`; GitHub failing is 502 `proposal_issue_failed`. This
settles the docs' disagreement for the Multyverz onboarding PRD's server-owned
issue over architecture.md's contributor-only GitHub acts; the issue is filed
by the deployment's own app, and only from an admin's Publish. Tests:
`tests/test_issue_writer.py` (26).

## 5. The house catches up (e336e80)

A proposal that passed while the house was off never got a job. Each worker
beat now first queues one for every passed proposal with no job, no spec and
an unedited draft (`house.queue_missed`). Tests in `test_house_jobs.py`.

## Checks

`make lint` is clean. `make test-coverage`: the API suite and every package
suite pass, with the changed files at 97 to 100% line coverage. `next build`
passes.

## Still open (Codex's lane)

- Creator Studio for any property and any game type (today it is pinned to
  one lot and starts every game from one starter).
- The house drafting on a member's own AI subscription instead of the
  operator's key.
- The acceptance-test step before a published task is claimable.
- `IssuePrep` could say that Publish files the issue itself on a server that
  does.
