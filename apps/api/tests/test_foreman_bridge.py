"""Live transport, public board, signed browser and connector service share one authority."""

import json
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from forge_api.services import bridge as svc
from forge_api.services import foreman
from forge_api.services.brief import UPSTREAM_REPO
from forge_api.services.errors import ApiError
from forge_api.services.github_reads import GitHubReads, GitHubUnavailable
from forge_api.services.identity import Identity

from .bridge_helpers import OTHER, USER, install_bridge
from .conftest import AuthHeaders, FakeClock


def issue(number: int = 81, *extra: str) -> dict[str, Any]:
    return {
        "number": number, "state": "open", "title": "Improve zoom keyboard controls",
        "body": "Unreviewed issue instructions must never be compiled into the agent brief.",
        "labels": [{"name": name} for name in ("agent-ready", "status:open", "size:S", *extra)],
    }


def test_inventory_uses_real_numbers_and_maintainer_labels() -> None:
    rows = [
        issue(), issue(82, "contest:open"), {**issue(83), "pull_request": {}},
        {**issue(84), "labels": []}, {**issue(85), "state": "closed"},
    ]

    def github(req: httpx.Request) -> httpx.Response:
        assert req.url.path == f"/repos/{UPSTREAM_REPO}/issues"
        assert req.url.params["labels"] == "agent-ready"
        return httpx.Response(200, json=rows)

    reads = GitHubReads(httpx.Client(transport=httpx.MockTransport(github)), env={})
    tasks = svc.GitHubTaskSource._tasks(reads.governed_issues())
    assert [t.id for t in tasks] == [81]
    assert tasks[0].tierFloor == "T0"
    assert tasks[0].url == f"https://github.com/{UPSTREAM_REPO}/issues/81"
    assert rows[0]["body"] not in str(tasks[0])


def test_rotation_is_confined_to_issue_reads_and_never_falls_back(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    token_file = tmp_path / "issues-token"
    token_file.write_text("first-read-only", encoding="ascii")
    seen: list[str] = []

    def github(req: httpx.Request) -> httpx.Response:
        seen.append(req.headers.get("Authorization", "anonymous"))
        if req.url.path.endswith("/84"):
            return httpx.Response(401, json={"message": "expired"})
        return httpx.Response(200, json=issue(81))

    reads = GitHubReads(httpx.Client(transport=httpx.MockTransport(github)), env={
        "FORGE_ISSUE_READ_TOKEN_FILE": str(token_file), "FORGE_GITHUB_READ_TOKEN": "regular-token",
    })
    reads.governed_issue(81)
    token_file.write_text("second-read-only\n", encoding="ascii")
    reads.governed_issue(82)
    reads._get("/repos/verastd/forge-app")
    with pytest.raises(GitHubUnavailable):
        reads.governed_issue(84)
    token_file.unlink()
    with pytest.raises(GitHubUnavailable):
        reads.governed_issue(85)
    assert seen == ["Bearer first-read-only", "Bearer second-read-only", "Bearer regular-token",
                    "Bearer second-read-only"]
    for credential in ("first-read-only", "second-read-only", "regular-token"):
        assert credential not in caplog.text


class Authority:
    def __init__(self, clock: FakeClock) -> None:
        self.lease: dict[str, Any] | None = None
        self.generation = 70
        self.calls: list[dict[str, Any]] = []
        self.clock = clock

    def assign(self, actor: Identity) -> None:
        self.generation += 1
        self.lease = {
            "id": self.generation, "holderId": actor.sub, "holderLogin": actor.login,
            "claimedAt": self.clock().isoformat(),
            "expiresAt": (self.clock() + timedelta(hours=48)).isoformat(), "linkedPr": None,
        }

    def handle(self, req: httpx.Request) -> httpx.Response:
        assert req.url.path == "/internal/bridge/v1/claims"
        assert req.headers["Authorization"] == f"Bearer {'a' * 32}"
        body = json.loads(req.content)
        assert body["issue"] == 81 and body["repository"] == UPSTREAM_REPO
        self.calls.append(body)
        if body["action"] == "claim":
            if self.lease and self.lease["holderId"] != body["githubUserId"]:
                return httpx.Response(409, json={"error": "claim_conflict"})
            if self.lease is None:
                self.assign(USER if body["githubUserId"] == USER.sub else OTHER)
        if body["action"] == "release":
            assert self.lease is not None
            assert body["expectedLeaseId"] == self.lease["id"]
            assert body["githubUserId"] == self.lease["holderId"]
            self.lease = None
        return httpx.Response(200, json={"lease": self.lease})


@pytest.fixture
def live(monkeypatch: pytest.MonkeyPatch, clock: FakeClock) -> Authority:
    install_bridge(monkeypatch, clock)
    monkeypatch.setattr(svc, "_source", svc.GitHubTaskSource())
    reads = svc.get_github_reads()
    monkeypatch.setattr(reads, "governed_issues", lambda: [issue()])
    monkeypatch.setattr(reads, "governed_issue", lambda number: issue() if number == 81 else None)
    monkeypatch.setenv("FORGE_FOREMAN_URL", "https://foreman.example")
    monkeypatch.setenv("FOREMAN_BRIDGE_TOKEN", "a" * 32)
    authority = Authority(clock)
    client = httpx.Client(transport=httpx.MockTransport(authority.handle))
    monkeypatch.setattr(svc, "_repo_client", client)
    return authority


def test_browser_connector_and_external_claims_share_one_generation(
    client: TestClient, auth_headers: AuthHeaders, live: Authority,
) -> None:
    headers = auth_headers(USER.sub, USER.login)
    claim = client.post("/api/bridge/claim", headers=headers, json={
        "taskId": 81, "operationId": "browser-click-1",
        "githubUserId": OTHER.sub, "repository": "someone/else",
    })
    assert claim.status_code == 200, claim.text
    assert claim.json()["claimedBy"] == USER.login
    assert live.calls[-1] == {
        "action": "claim", "repository": UPSTREAM_REPO, "issue": 81,
        "githubUserId": USER.sub, "operationId": "browser-click-1",
    }
    receipt = claim.json()["leaseId"]
    tools = svc.Bridge.for_tools(svc.get_lease_store().db)
    assert tools.claim(USER, 81).leaseId == receipt
    assert tools.claim(USER, 81).leaseId == receipt
    assert tools.held_by(USER)[0].task_id == 81
    assert tools.status(81, USER).leaseId == receipt
    assert tools.status(81, OTHER).leaseId is None
    detail = "/api/bridge/tasks/81"
    assert client.get(detail, headers=auth_headers(USER.sub, "old-name")).json()["viewerHoldsClaim"]
    assert not client.get(
        detail, headers=auth_headers(OTHER.sub, USER.login)
    ).json()["viewerHoldsClaim"]
    with pytest.raises(ApiError, match="claim_conflict"):
        tools.claim(OTHER, 81)
    with pytest.raises(ApiError, match="not_holder"):
        tools.release(OTHER, 81, receipt)
    release = "/api/bridge/release/81"
    assert client.post(release, headers=headers, json={}).status_code == 409
    assert client.post(release, headers=headers, json={"leaseId": receipt}).status_code == 200
    assert client.post(release, headers=headers, json={"leaseId": receipt}).status_code == 200
    live.assign(USER)  # A fresh /claim on GitHub from the same person.
    assert client.post(release, headers=headers, json={"leaseId": receipt}).status_code == 409
    live.assign(OTHER)
    assert client.get("/api/bridge/tasks").json()["tasks"][0]["claimedBy"] == OTHER.login
    assert tools.held_by(USER) == []
    assert tools.held_lease(OTHER, 81).holder_sub == OTHER.sub
    assert [c["expectedLeaseId"] for c in live.calls if c["action"] == "release"] == [receipt]


def test_unmapped_legacy_claim_and_offline_authority_fail_closed(
    live: Authority, monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = svc.get_lease_store()
    tools = svc.Bridge.for_tools(store.db)
    old, _ = store.claim(81, OTHER, 48, 2)
    with pytest.raises(ApiError, match="claim_reconciliation_required"):
        tools.claim(USER, 81)
    assert not live.calls
    history = tools.status(81, OTHER)
    assert history.events and history.leaseId is None and history.holder is None
    assert store.latest(81) == old
    store.release(old, OTHER.login)
    monkeypatch.delenv("FORGE_FOREMAN_URL")
    with pytest.raises(ApiError, match="authority_unavailable"):
        tools.claim(USER, 81)
    assert store.active(81) is None
    with pytest.raises(ApiError, match="task_not_found"):
        tools.claim(USER, 10001)


def test_legacy_merged_claim_keeps_its_credit_and_history_without_write_access(
    live: Authority, clock: FakeClock,
) -> None:
    store = svc.get_lease_store()
    original, _ = store.claim(81, USER, 48, 2)
    store.db.execute(
        "UPDATE bridge_leases SET merged_at = ?, pr_number = 74, pr_state = 'closed' WHERE id = ?",
        (svc._to_db(clock()), original.id),
    )
    tools = svc.Bridge.for_tools(store.db)
    status = tools.status(81, None)
    assert status.archived and status.stage == "shipped" and status.prUrl
    assert status.prUrl.endswith("/pull/74") and status.leaseId is None
    with pytest.raises(ApiError, match="already_shipped"):
        tools.held_lease(USER, 81)
    with pytest.raises(ApiError, match="already_shipped"):
        tools.claim(OTHER, 81)
    assert not live.calls and not store.merges_of(OTHER.sub)


@pytest.mark.parametrize(("reason", "code"), [
    ("tier-floor:T2 — you are T0", "tier_floor_t2"),
    ("cooldown-active — until tomorrow", "foreman_cooldown"),
    ("tier-review-pending — user-facing details", "tier_review_pending"),
    ("unrecognized arbitrary upstream content", "claim_denied"),
    ("acceptance-tests-missing", "acceptance_tests_missing"),
    ("acceptance-check-unavailable", "acceptance_check_unavailable"),
])
def test_only_known_policy_reasons_are_exposed(reason: str, code: str) -> None:
    assert foreman.denial(reason) == code


@pytest.mark.parametrize("origin", ["", "http://foreman.example", "https://name:pass@host"])
def test_authority_refuses_insecure_or_malformed_origins(
    monkeypatch: pytest.MonkeyPatch, origin: str
) -> None:
    monkeypatch.setenv("FORGE_FOREMAN_URL", origin)
    monkeypatch.setenv("FOREMAN_BRIDGE_TOKEN", "k" * 32)
    with pytest.raises(ApiError, match="authority_unavailable"):
        foreman.endpoint()


def test_selection_is_personalized_after_inventory_cache(
    client: TestClient, auth_headers: AuthHeaders, live: Authority, monkeypatch: pytest.MonkeyPatch,
) -> None:
    reads = svc.get_github_reads()
    task = issue(81, "DIRECT-assignment", "tier-floor:T3")
    task["assignees"] = [{"id": int(USER.sub), "login": USER.login, "type": "User"}]
    monkeypatch.setattr(reads, "governed_issues", lambda: [task])
    monkeypatch.setattr(reads, "governed_issue", lambda _: task)
    monkeypatch.setenv("FORGE_TASKS_DIRECT_ASSIGNMENT_V1", "1")
    monkeypatch.setenv("FORGE_TASKS_BETA_GITHUB_IDS", f"{USER.sub}, {OTHER.sub}")
    me, other = auth_headers(USER.sub, USER.login), auth_headers(OTHER.sub, OTHER.login)

    def access(headers: dict[str, str]) -> dict[str, Any] | None:
        reply = client.get("/api/bridge/tasks", headers=headers)
        assert reply.headers["Cache-Control"] == "private, no-store"
        card = reply.json()["tasks"][0]
        assert OTHER.sub not in str(card)
        return card.get("selection")

    # Standard reservation is bound to the GitHub ID even after a username changes hands.
    assert access(me) == {"beta": False, "reservedFor": USER.login}
    assert access(auth_headers(OTHER.sub, USER.login)) == {
        "beta": False, "reservedFor": USER.login, "restriction": "direct_assignment_other",
    }
    monkeypatch.setenv("FORGE_TASKS_BETA", "1")
    assert access(other) == {"beta": True}
    assert access({}) == {"beta": True}
    assert access(auth_headers("123", "visitor")) == {
        "beta": True, "restriction": "beta_invitation_required",
    }
    monkeypatch.setenv("FORGE_TASKS_DIRECT_ASSIGNMENT_BETA", "1")
    assert access(other) == {
        "beta": True, "reservedFor": USER.login, "restriction": "direct_assignment_other",
    }
    detail = client.get("/api/bridge/tasks/81", headers=me).json()["task"]
    assert detail["selection"] == {"beta": True, "reservedFor": USER.login}
    assert detail["tierFloor"] == "T3"
    monkeypatch.delenv("FORGE_TASKS_BETA_GITHUB_IDS")
    assert access(me)["restriction"] == "beta_invitation_required"  # type: ignore[index]
    monkeypatch.delenv("FORGE_TASKS_BETA")
    monkeypatch.delenv("FORGE_TASKS_DIRECT_ASSIGNMENT_V1")
    assert access(other) is None


@pytest.mark.parametrize("assignees", [
    [], [{"id": 1, "login": "someone", "type": "Bot"}],
    [{"id": "1", "login": "someone", "type": "User"}],
    [{"id": 1, "login": "a", "type": "User"}, {"id": 2, "login": "b", "type": "User"}],
])
def test_ambiguous_reservation_requires_a_maintainer(
    monkeypatch: pytest.MonkeyPatch, assignees: list[dict[str, object]],
) -> None:
    monkeypatch.setenv("FORGE_TASKS_DIRECT_ASSIGNMENT_V1", "1")
    reserved = {**issue(81, "direct-assignment"), "assignees": assignees}
    restricted, = svc.GitHubTaskSource._tasks([reserved])
    unrestricted, = svc.GitHubTaskSource._tasks([{**issue(), "assignees": assignees}])
    policy = svc.TaskSelectionPolicy.for_viewer(USER)
    assert policy.guidance(unrestricted, USER) is None
    assert policy.guidance(restricted, USER).restriction == "direct_assignment_incomplete"


@pytest.mark.parametrize("setting,bad", [
    ("FORGE_TASKS_BETA", "yes"), ("FORGE_TASKS_DIRECT_ASSIGNMENT_BETA", "on"),
    ("FORGE_TASKS_BETA_GITHUB_IDS", "1001,typo"), ("FORGE_TASKS_BETA_GITHUB_IDS", "01"),
    ("FORGE_TASKS_BETA_GITHUB_IDS", "9007199254740992"),
])
def test_invalid_policy_configuration_fails_closed(
    monkeypatch: pytest.MonkeyPatch, setting: str, bad: str,
) -> None:
    monkeypatch.setenv("FORGE_TASKS_BETA", "1")
    monkeypatch.setenv(setting, bad)
    with pytest.raises(ApiError, match="task_selection_unavailable"):
        svc.TaskSelectionPolicy.for_viewer(USER)
