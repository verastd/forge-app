from forge_api.services.bridge import GitHubTaskSource


def test_task_card_uses_curated_issue_sections_and_skips_examples() -> None:
    issue = {
        "number": 48, "state": "open", "title": "Register lobby actions",
        "author_association": "OWNER", "user": {"id": 10},
        "labels": [{"name": label} for label in ["agent-ready", "size:S", "status:open"]],
        "body": (
            "## Civilian summary\nGive players a visible catch.\n"
            "## Acceptance criteria\n1. Show the catch once.\n   Include a keyboard check.\n"
            "- [ ] Keep the action budget.\n"
            "```md\n## Civilian summary\nExample only.\n```\n"
            "## Context pack\nUnrelated text."
        ),
    }
    task, = GitHubTaskSource._tasks([issue])
    assert task.civilianSummary == "Give players a visible catch."
    assert task.acceptanceCriteria == [
        "Show the catch once. Include a keyboard check.", "Keep the action budget.",
    ]
    community = dict(issue, author_association="CONTRIBUTOR", user={"id": 11})
    task, = GitHubTaskSource._tasks([community])
    assert "Give players" not in task.civilianSummary
    assert task.url in task.acceptanceCriteria[0]
