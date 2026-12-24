"""FORGE filing a passed proposal's GitHub issue itself (services/issue_writer.py), and
Publish using it when no admin has filed one."""

import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from forge_api.services import bridge as bridge_service
from forge_api.services import issue_writer
from forge_api.services.rail_adapters.base import OutboundCall, TransportFailure, VendorResponse

from .conftest import AuthHeaders, FakeClock
from .house_helpers import WRITTEN as SPEC
from .proposal_helpers import ALICE, BOB, CAROL, DRAFT, Floor, make_floor

TOKEN = "ghs_issue-write-token-must-never-leak-0001"


def response(status: int, body: Any = None) -> VendorResponse:
    raw = b"" if body is None else json.dumps(body).encode()
    return VendorResponse(status=status, body=raw)


class FakeGitHub:
    """Answers the three calls ensure_issue makes, and records them."""

    def __init__(self, existing: list[dict[str, Any]] | None = None) -> None:
        self.existing = existing or []
        self.calls: list[OutboundCall] = []
        self.label_status = 201
        self.issue_status = 201
        self.list_status = 200
        self.fail: str | None = None

    def __call__(self, call: OutboundCall) -> VendorResponse:
        self.calls.append(call)
        if self.fail and self.fail in call.url:
            raise TransportFailure(504, "timeout")
        if call.method == "GET":
            return response(self.list_status, self.existing)
        if call.url.endswith("/labels"):
            return response(self.label_status, {})
        body = dict(call.body or {})
        return response(self.issue_status, {"number": 91, "state": "open", "title": body["title"],
                                            "body": body["body"],
                                            "labels": [{"name": n} for n in body["labels"]]})


def draft(**changes: Any) -> issue_writer.IssueDraft:
    values: dict[str, Any] = {
        "proposal_id": 7,
        "title": "Dark  mode\nfor the Data app",
        "civilian_summary": "Let people\nswitch it.",
        "acceptance_criteria": ["A switch turns it on", "  ", "and off"],
        "size": "XS",
        "tier_floor": "T0",
        "reward_class": "none",
        "scope_in": ["apps/web/src/app/apps/data/**", "bad`path", ""],
        "scope_out": ["packages/auth/**", "x~~~y"],
        "risks": ["Contrast", ""],
        "proposal_url": "https://forge.example/propose/7",
    }
    values.update(changes)
    return issue_writer.IssueDraft(**values)


@pytest.fixture
def token_env(tmp_path: Path) -> Mapping[str, str]:
    path = tmp_path / "token"
    path.write_text(TOKEN + "\n")
    return {issue_writer.TOKEN_FILE_ENV: str(path)}


def test_configured_reads_the_env() -> None:
    assert issue_writer.configured({issue_writer.TOKEN_FILE_ENV: "/run/x"}) is True
    assert issue_writer.configured({issue_writer.TOKEN_FILE_ENV: "  "}) is False
    assert issue_writer.configured({}) is False


def test_the_scope_block_uses_the_foreman_grammar_and_drops_unsafe_paths() -> None:
    assert issue_writer.scope_block(["a/**", "b`c"], ["d/**", ""]) == (
        "```forge-scope\nin:\n- a/**\nout:\n- d/**\n```"
    )
    assert issue_writer.scope_block([], ["d"]) is None
    assert issue_writer.scope_block(["`", "~~~"], []) is None


def test_labels_leave_out_no_reward() -> None:
    assert issue_writer.issue_labels(draft()) == [
        "agent-ready", "status:open", "size:XS", "tier-floor:T0", "forge-proposal:7",
    ]
    assert "bounty:R2" in issue_writer.issue_labels(draft(reward_class="R2"))


def test_files_a_new_issue_with_the_task_spec_and_labels(token_env: Mapping[str, str]) -> None:
    github = FakeGitHub()
    issue = issue_writer.ensure_issue(draft(), env=token_env, send=github)
    assert issue["number"] == 91
    lookup, *labels, created = github.calls
    assert lookup.method == "GET" and lookup.params == {
        "state": "open", "labels": "forge-proposal:7", "per_page": "10",
    }
    assert [dict(c.body or {})["name"] for c in labels] == issue_writer.issue_labels(draft())
    body = dict(created.body or {})
    assert created.url.endswith("/repos/verastd/forge-app/issues")
    assert body["title"] == "Dark mode for the Data app"
    assert body["labels"] == issue_writer.issue_labels(draft())
    text = body["body"]
    assert "## Civilian summary\n\nLet people switch it." in text
    assert "1. A switch turns it on\n2. and off" in text
    scope = "```forge-scope\nin:\n- apps/web/src/app/apps/data/**\nout:\n- packages/auth/**\n```"
    assert scope in text
    assert "## Risks\n\n- Contrast" in text
    assert "https://forge.example/propose/7" in text
    # "#7" would make GitHub link the issue to pull request or issue 7.
    assert text.startswith("From proposal 7 on the Propose floor: ")
    assert "#7" not in text
    for call in github.calls:
        assert call.headers["Authorization"] == f"Bearer {TOKEN}"
        assert TOKEN not in repr(call)


def test_no_criteria_and_no_risks_say_so(token_env: Mapping[str, str]) -> None:
    github = FakeGitHub()
    issue_writer.ensure_issue(draft(acceptance_criteria=[], risks=[]), env=token_env, send=github)
    text = dict(github.calls[-1].body or {})["body"]
    assert "No criteria yet." in text and "## Risks" not in text


def test_reuses_an_issue_that_already_has_the_label(token_env: Mapping[str, str]) -> None:
    github = FakeGitHub(existing=[{"number": 5, "pull_request": {}}, {"number": 44}])
    assert issue_writer.ensure_issue(draft(), env=token_env, send=github)["number"] == 44
    assert len(github.calls) == 1


def test_refuses_when_two_issues_already_have_the_label(token_env: Mapping[str, str]) -> None:
    github = FakeGitHub(existing=[{"number": 44}, {"number": 45}])
    with pytest.raises(issue_writer.IssueWriteFailed, match="More than one"):
        issue_writer.ensure_issue(draft(), env=token_env, send=github)


def test_no_scope_files_nothing(token_env: Mapping[str, str]) -> None:
    github = FakeGitHub()
    with pytest.raises(issue_writer.NoScope):
        issue_writer.ensure_issue(draft(scope_in=[]), env=token_env, send=github)
    assert github.calls == []


@pytest.mark.parametrize(
    ("attribute", "value", "message"),
    [
        ("list_status", 403, "issue lookup"),
        ("label_status", 403, "label"),
        ("issue_status", 410, "new issue"),
    ],
)
def test_github_refusals_raise(
    token_env: Mapping[str, str], attribute: str, value: int, message: str
) -> None:
    github = FakeGitHub()
    setattr(github, attribute, value)
    with pytest.raises(issue_writer.IssueWriteFailed, match=message) as caught:
        issue_writer.ensure_issue(draft(), env=token_env, send=github)
    assert TOKEN not in str(caught.value)


def test_a_label_that_already_exists_is_fine(token_env: Mapping[str, str]) -> None:
    github = FakeGitHub()
    github.label_status = 422
    assert issue_writer.ensure_issue(draft(), env=token_env, send=github)["number"] == 91


def test_no_answer_raises(token_env: Mapping[str, str]) -> None:
    github = FakeGitHub()
    github.fail = "/issues"
    with pytest.raises(issue_writer.IssueWriteFailed, match="didn't answer"):
        issue_writer.ensure_issue(draft(), env=token_env, send=github)


@pytest.mark.parametrize(
    "answer",
    [
        VendorResponse(status=200, body=b"<html>"),
        response(200, {"not": "a list"}),
    ],
)
def test_a_bad_lookup_answer_raises(token_env: Mapping[str, str], answer: VendorResponse) -> None:
    with pytest.raises(issue_writer.IssueWriteFailed):
        issue_writer.ensure_issue(draft(), env=token_env, send=lambda call: answer)


def test_a_new_issue_without_a_number_raises(token_env: Mapping[str, str]) -> None:
    github = FakeGitHub()

    def send(call: OutboundCall) -> VendorResponse:
        if call.method == "POST" and call.url.endswith("/issues"):
            github.calls.append(call)
            return response(201, {"title": "x"})
        return github(call)

    with pytest.raises(issue_writer.IssueWriteFailed, match="no number"):
        issue_writer.ensure_issue(draft(), env=token_env, send=send)


@pytest.mark.parametrize("content", [b"", b"has space\n", b"x" * 5000, b"\xff\xfe"])
def test_an_unusable_token_file_raises(tmp_path: Path, content: bytes) -> None:
    path = tmp_path / "token"
    path.write_bytes(content)
    with pytest.raises(issue_writer.IssueWriteFailed, match="credential"):
        issue_writer.ensure_issue(
            draft(), env={issue_writer.TOKEN_FILE_ENV: str(path)}, send=FakeGitHub()
        )


def test_a_missing_token_file_raises(tmp_path: Path) -> None:
    with pytest.raises(issue_writer.IssueWriteFailed, match="unavailable"):
        issue_writer.ensure_issue(
            draft(), env={issue_writer.TOKEN_FILE_ENV: str(tmp_path / "nope")}, send=FakeGitHub()
        )
    with pytest.raises(issue_writer.IssueWriteFailed, match="isn't set up"):
        issue_writer.ensure_issue(draft(), env={}, send=FakeGitHub())


def test_the_default_sender_is_bounded() -> None:
    send = issue_writer._default_sender()
    assert callable(send)


# --- Publish files the issue itself ------------------------------------------------------


@pytest.fixture
def floor(
    client: TestClient,
    clock: FakeClock,
    auth_headers: AuthHeaders,
    monkeypatch: pytest.MonkeyPatch,
) -> Floor:
    return make_floor(client, clock, auth_headers, monkeypatch)


def with_house_scope(floor: Floor, proposal: int, scope_in: list[str]) -> None:
    spec = {
        **SPEC, "scopeIn": scope_in, "scopeOut": ["packages/auth/**"], "risks": ["Contrast"],
    }
    floor.db().execute(
        "INSERT INTO house_specs (proposal_id, model, effort, spec_json, verdict, "
        "applied_to_draft, input_tokens, output_tokens, cache_read_input_tokens, "
        "request_ids, created_at) VALUES (?, 'm', 'e', ?, 'ok', 0, 0, 0, 0, '[]', "
        "'2026-12-23T00:00:00.000000Z')",
        (proposal, json.dumps(spec)),
    )


def live_publish(floor: Floor, filed: Any) -> int:
    floor.hello(ALICE, BOB, CAROL)
    proposal = floor.passed(ALICE, BOB)
    assert floor.put_draft(proposal, DRAFT).status_code == 200
    live = bridge_service.GitHubTaskSource()
    floor.monkeypatch.setattr(bridge_service, "_source", live)
    floor.monkeypatch.setattr(live, "list_tasks", lambda: [])
    floor.monkeypatch.setenv(issue_writer.TOKEN_FILE_ENV, "/run/test-token")
    floor.monkeypatch.setattr(issue_writer, "ensure_issue", filed)
    return proposal


def test_publish_files_the_issue_and_uses_it(floor: Floor) -> None:
    seen: list[issue_writer.IssueDraft] = []

    def filed(draft: issue_writer.IssueDraft) -> dict[str, Any]:
        seen.append(draft)
        return {
            "number": 91, "title": draft.title, "state": "open",
            "labels": [{"name": n} for n in issue_writer.issue_labels(draft)],
        }

    proposal = live_publish(floor, filed)
    with_house_scope(floor, proposal, ["apps/web/src/app/apps/data/**"])
    published = floor.publish(proposal)
    assert published.status_code == 200, published.text
    assert published.json()["taskId"] == 91
    assert floor.state(proposal) == "building"
    assert seen[0].scope_in == ["apps/web/src/app/apps/data/**"]
    assert seen[0].risks == ["Contrast"]
    assert seen[0].proposal_url.endswith(f"/propose/{proposal}")


def test_publish_without_house_scope_is_409_and_changes_nothing(floor: Floor) -> None:
    def filed(draft: issue_writer.IssueDraft) -> dict[str, Any]:
        raise issue_writer.NoScope("The draft has no scope yet")

    proposal = live_publish(floor, filed)
    answer = floor.publish(proposal)
    assert answer.status_code == 409 and answer.json()["error"] == "proposal_scope_required"
    assert floor.state(proposal) == "passed"


def test_github_failing_is_502_and_changes_nothing(floor: Floor) -> None:
    def filed(draft: issue_writer.IssueDraft) -> dict[str, Any]:
        raise issue_writer.IssueWriteFailed("GitHub didn't answer")

    proposal = live_publish(floor, filed)
    with_house_scope(floor, proposal, ["a/**"])
    answer = floor.publish(proposal)
    assert answer.status_code == 502 and answer.json()["error"] == "proposal_issue_failed"
    assert floor.state(proposal) == "passed"


def test_a_bad_house_spec_reads_as_no_scope(floor: Floor) -> None:
    from forge_api.services import house as house_service

    db = floor.db()
    assert house_service.latest_scope(db, 999) == ([], [], [])
    floor.hello(ALICE, BOB, CAROL)
    proposal = floor.passed(ALICE, BOB)
    for raw in ("not json", json.dumps(["a list"])):
        db.execute(
            "INSERT INTO house_specs (proposal_id, model, effort, spec_json, verdict, "
            "applied_to_draft, input_tokens, output_tokens, cache_read_input_tokens, "
            "request_ids, created_at) VALUES (?, 'm', 'e', ?, 'ok', 0, 0, 0, 0, '[]', "
            "'2026-12-23T00:00:00.000000Z')",
            (proposal, raw),
        )
        assert house_service.latest_scope(db, proposal) == ([], [], [])
    with_house_scope(floor, proposal, ["a/**", 3])  # type: ignore[list-item]
    assert house_service.latest_scope(db, proposal) == (
        ["a/**"], ["packages/auth/**"], ["Contrast"]
    )
