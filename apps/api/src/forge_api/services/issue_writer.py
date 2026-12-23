"""The GitHub issue a passed proposal is published through, filed by FORGE itself.

Publishing on a live build needs exactly one open issue labelled `forge-proposal:<id>`
(services/proposals.py `publish`). Until now an admin had to write it by hand; with
FORGE_ISSUE_WRITE_TOKEN_FILE set (a GitHub App installation token for the upstream
repository with Issues write, renewed outside the API), Publish files it: the Task Spec
body (the same text as apps/web's publish-issue.ts), its `forge-scope` block from the
house's scope, and the labels Publish matches against the draft.

This settles a disagreement in the docs in favour of the Multyverz onboarding PRD ("a
server-owned product-to-repo mapping creates one real issue idempotently") over
architecture.md's "FORGE acts on GitHub only as the contributor": the issue is filed by the
deployment's own GitHub App, never as a member, and only from an admin's Publish.

Idempotent and serialized: one lock per process, and before filing it asks GitHub for an
open issue that already carries the proposal's label, so a retry or a second admin's click
reuses the first issue. The token is read from its file for each call and never logged.
"""

from __future__ import annotations

import logging
import os
import re
import threading
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import httpx

from forge_api.services.brief import UPSTREAM_REPO
from forge_api.services.rail_adapters.base import (
    USER_AGENT,
    OutboundCall,
    TransportFailure,
    VendorResponse,
    bounded_send,
)

TOKEN_FILE_ENV = "FORGE_ISSUE_WRITE_TOKEN_FILE"
API_URL = "https://api.github.com"
API_VERSION = "2022-11-28"
TIMEOUT_SECONDS = 10.0
LABEL_COLOR = "ededed"

logger = logging.getLogger(__name__)

_lock = threading.Lock()

Sender = Callable[[OutboundCall], VendorResponse]


class IssueWriteFailed(Exception):
    """GitHub refused or didn't answer, or the credential is unusable. The message names
    what failed in plain words and never carries the token."""


class NoScope(IssueWriteFailed):
    """The draft has no house scope, so there is no `forge-scope` block to file."""


@dataclass(frozen=True)
class IssueDraft:
    """What the issue says: the saved draft and the house's latest spec, if any."""

    proposal_id: int
    title: str
    civilian_summary: str
    acceptance_criteria: Sequence[str]
    size: str
    tier_floor: str
    reward_class: str
    scope_in: Sequence[str]
    scope_out: Sequence[str]
    risks: Sequence[str]
    proposal_url: str


def configured(env: Mapping[str, str] | None = None) -> bool:
    """Whether this server files proposal issues itself."""
    return bool((env if env is not None else os.environ).get(TOKEN_FILE_ENV, "").strip())


def _token(env: Mapping[str, str]) -> str:
    filename = env.get(TOKEN_FILE_ENV, "").strip()
    if not filename:
        raise IssueWriteFailed("Filing issues isn't set up on this server")
    try:
        with open(filename, "rb") as source:
            raw = source.read(4097)
        token = raw.rstrip(b"\r\n").decode("ascii")
    except (OSError, UnicodeError):
        raise IssueWriteFailed("The issue-filing credential is unavailable") from None
    if len(raw) > 4096 or not re.fullmatch(r"[!-~]+", token):
        raise IssueWriteFailed("The issue-filing credential is invalid")
    return token


def _one_line(text: str) -> str:
    return " ".join(text.split())


def _scope_path(path: str) -> str | None:
    line = _one_line(path)
    return None if not line or "`" in line or "~~~" in line else line


def scope_block(scope_in: Sequence[str], scope_out: Sequence[str]) -> str | None:
    """The `forge-scope` block in the Foreman grammar, or None with no usable scopeIn."""
    inside = [p for p in map(_scope_path, scope_in) if p is not None]
    outside = [p for p in map(_scope_path, scope_out) if p is not None]
    if not inside:
        return None
    return "\n".join(
        ["```forge-scope", "in:", *(f"- {p}" for p in inside), "out:",
         *(f"- {p}" for p in outside), "```"]
    )


def issue_labels(draft: IssueDraft) -> list[str]:
    """Publish's labels. No reward has no label: the task source reads a missing `bounty:`
    as none, and the repository has no `bounty:none` label."""
    return [
        "agent-ready",
        "status:open",
        f"size:{draft.size}",
        f"tier-floor:{draft.tier_floor}",
        *([] if draft.reward_class == "none" else [f"bounty:{draft.reward_class}"]),
        f"forge-proposal:{draft.proposal_id}",
    ]


def issue_body(draft: IssueDraft, scope: str) -> str:
    """The Task Spec, as apps/web's publish-issue.ts `issueBody` writes it."""
    criteria = [line for line in map(_one_line, draft.acceptance_criteria) if line]
    risks = [line for line in map(_one_line, draft.risks) if line]
    lines = [
        f"From proposal #{draft.proposal_id} on the Propose floor: {draft.proposal_url}",
        "",
        "## Civilian summary",
        "",
        _one_line(draft.civilian_summary),
        "",
        "## Acceptance criteria",
        "",
        *([f"{i}. {line}" for i, line in enumerate(criteria, 1)] or ["No criteria yet."]),
        "",
        "## Acceptance tests",
        "",
        "Commit the tests for these criteria under `tests/acceptance/issue-<this issue number>/` "
        "before this task is claimable.",
        "",
        "## Scope",
        "",
        scope,
        "",
        *(["## Risks", "", *(f"- {line}" for line in risks), ""] if risks else []),
        "## Size, tier floor and reward",
        "",
        f"Size {draft.size}, tier floor {draft.tier_floor}, reward {draft.reward_class}.",
    ]
    return "\n".join(lines)


def _default_sender() -> Sender:
    client = httpx.Client(
        follow_redirects=False,
        timeout=httpx.Timeout(TIMEOUT_SECONDS),
        headers={"User-Agent": USER_AGENT},
    )

    def send(call: OutboundCall) -> VendorResponse:
        return bounded_send(client, call, total_timeout=TIMEOUT_SECONDS)

    return send


def _call(
    send: Sender, token: str, method: str, path: str, *,
    body: Mapping[str, Any] | None = None, params: Mapping[str, str] | None = None,
) -> VendorResponse:
    call = OutboundCall(
        method=method,
        url=f"{API_URL}{path}",
        headers={
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": API_VERSION,
            "Authorization": f"Bearer {token}",
        },
        body=body,
        params=params,
        secret_headers=frozenset({"Authorization"}),
        purpose="file a passed proposal's task issue",
    )
    try:
        return send(call)
    except TransportFailure:
        raise IssueWriteFailed("GitHub didn't answer") from None


def _json(response: VendorResponse) -> Any:
    try:
        return response.json()
    except (ValueError, UnicodeDecodeError):
        raise IssueWriteFailed("GitHub answered with something that isn't JSON") from None


def _existing(send: Sender, token: str, label: str) -> dict[str, Any] | None:
    response = _call(
        send, token, "GET", f"/repos/{UPSTREAM_REPO}/issues",
        params={"state": "open", "labels": label, "per_page": "10"},
    )
    if response.status != 200:
        raise IssueWriteFailed(f"GitHub refused the issue lookup ({response.status})")
    found = _json(response)
    if not isinstance(found, list):
        raise IssueWriteFailed("GitHub's issue list wasn't a list")
    issues = [i for i in found if isinstance(i, dict) and "pull_request" not in i]
    return issues[0] if len(issues) == 1 else (None if not issues else _too_many(label))


def _too_many(label: str) -> dict[str, Any]:
    raise IssueWriteFailed(f"More than one open issue already carries {label}")


def _ensure_label(send: Sender, token: str, name: str) -> None:
    response = _call(
        send, token, "POST", f"/repos/{UPSTREAM_REPO}/labels",
        body={"name": name, "color": LABEL_COLOR},
    )
    # 422 is "already_exists": the label is there, which is all that matters.
    if response.status not in (201, 422):
        raise IssueWriteFailed(f"GitHub refused the label {name} ({response.status})")


def ensure_issue(
    draft: IssueDraft,
    *,
    env: Mapping[str, str] | None = None,
    send: Sender | None = None,
) -> dict[str, Any]:
    """The proposal's open issue: the one GitHub already has under its label, or a new one
    filed now. Raises IssueWriteFailed when there is no house scope (an issue without a
    `forge-scope` block closes every pull request at G0.3), or when GitHub fails."""
    scope = scope_block(draft.scope_in, draft.scope_out)
    if scope is None:
        raise NoScope("The draft has no scope yet")
    token = _token(env if env is not None else os.environ)
    sender = send if send is not None else _default_sender()
    labels = issue_labels(draft)
    with _lock:
        found = _existing(sender, token, labels[-1])
        if found is not None:
            return found
        for name in labels:
            _ensure_label(sender, token, name)
        response = _call(
            sender, token, "POST", f"/repos/{UPSTREAM_REPO}/issues",
            body={"title": _one_line(draft.title), "body": issue_body(draft, scope),
                  "labels": labels},
        )
        if response.status != 201:
            raise IssueWriteFailed(f"GitHub refused the new issue ({response.status})")
        issue = _json(response)
        if not isinstance(issue, dict) or type(issue.get("number")) is not int:
            raise IssueWriteFailed("GitHub's new issue had no number")
        logger.info("Filed issue #%d for proposal %d", issue["number"], draft.proposal_id)
        return issue
