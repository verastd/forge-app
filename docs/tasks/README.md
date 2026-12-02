# Task specifications

The [live Forge board](https://forge-app-eta-mocha.vercel.app/contribute) lists open governed issues.
For a new task, use the [issue template](../../.github/ISSUE_TEMPLATE/task-spec.yml),
prepare its acceptance tests, then publish the issue with the appropriate size,
`agent-ready` and `status:open` labels.

## Former starter tasks

The starter backlog was retired on December 2, 2026. Issue #49 had already shipped.
The specifications below preserve the project history. All new work needs a fresh task.

| File | Issue | Size | Tier | Reward | Builds |
|---|---|---|---|---|---|
| [`lobby-catalog-wiring.md`](lobby-catalog-wiring.md) | Retired [#48](https://github.com/verastd/forge-app/issues/48) | S | T1 | R2 | Catch, throw and wave registered in the behaviour catalog, with budgets and states |
| [`lobby-states-on-screen.md`](lobby-states-on-screen.md) | Completed [#49](https://github.com/verastd/forge-app/issues/49) | S | T0 | R1 | Every behaviour's declared states visible in the lobby, with an e2e proof |
| [`lobby-swarm-harness.md`](lobby-swarm-harness.md) | Retired [#50](https://github.com/verastd/forge-app/issues/50) | M | T1 | R3 | A load harness of scripted members and the first baselines |
| [`lobby-world-participant.md`](lobby-world-participant.md) | Retired [#51](https://github.com/verastd/forge-app/issues/51) | M | T2 | R3 | The authoritative world participant, owning nothing at first |
| [`lobby-cells-and-tracks.md`](lobby-cells-and-tracks.md) | Retired [#52](https://github.com/verastd/forge-app/issues/52) | M | T2 | R3 | Object state per spatial cell on data tracks, subscribed by distance |
| [`fixtures-mirror-test.md`](fixtures-mirror-test.md) | Retired before publication | XS | T0 | R1 | A vitest that locks the web's task fixtures to the API's `tasks.json` |
| [`task-specs-scope-lint.md`](task-specs-scope-lint.md) | Retired before publication | S | T0 | R1 | A pytest that keeps every spec here parseable and inside the protected paths |
| [`upland-spec-into-docs.md`](upland-spec-into-docs.md) | Retired before publication | XS | T0 | none | The Upland build spec moves under `docs/` without the laptop paths |
| [`architecture-web-tests-row.md`](architecture-web-tests-row.md) | Retired before publication | XS | T0 | none | The module map stops saying `apps/web` has no unit tests |
| [`lobby-behavior-types-pinned.md`](lobby-behavior-types-pinned.md) | Retired before publication | XS | T0 | none | The behaviour kernel's public types pinned in the export test |
