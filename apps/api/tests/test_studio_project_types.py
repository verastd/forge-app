"""Private project selection, migration and exact pins, using synthetic owner data."""

import json
from concurrent.futures import ThreadPoolExecutor

import pytest

from forge_api.services import studio
from forge_api.services.errors import ApiError
from forge_api.services.state import get_state_db, reset_state_db
from forge_api.services.studio_contract import PROJECT_TYPES, Finalize, ProjectPins, pack

from .studio_game_helpers import install_game
from .test_studio import CODE, ROUTE, finalize_body, job, setup  # noqa: F401


def test_staging_an_owner_bound_job_does_not_open_game_creation(
    client, setup, monkeypatch, tmp_path  # noqa: F811
):
    owner, other = setup
    anchor = job(client, owner).split("/")[-1]
    db = get_state_db()
    member = db.query_one("SELECT member FROM studio_jobs WHERE id=?", (anchor,))["member"]
    starter = install_game(monkeypatch, tmp_path, release=False)
    pins = ProjectPins(template=starter["template"], validationProfile=starter["validationProfile"])
    with pytest.raises(ApiError):
        studio.stage_private_game(db, "different-member", anchor, pins)
    consumer = tmp_path / "game-consumer.json"
    original = consumer.read_bytes()
    consumer.write_text(json.dumps({**json.loads(original), "pinsDigest": "sha256:" + "0" * 64}))
    with pytest.raises(ApiError, match="game_package_unavailable"):
        studio.stage_private_game(db, member, anchor, pins)
    consumer.write_bytes(original)
    staged = studio.stage_private_game(db, member, anchor, pins)
    assert staged == studio.stage_private_game(db, member, anchor, pins)
    data = studio.load(db, staged["jobId"])
    assert data["job"]["createdBy"] == "studio-staging-operator"
    assert data["job"]["state"] == "drafting" and "signedReceipt" not in data
    assert data["gameConsumer"] == json.loads(original)
    jobs = ROUTE + "/jobs"
    assert client.get(jobs + "/" + staged["jobId"], headers=other).status_code == 404
    assert client.get(jobs, headers=owner).json()["projectTypes"] == []
    req = client.post(jobs, headers=owner, json={"brief": "Game", "projectType": "signal-run"})
    assert req.status_code == 422
    for jid in (anchor, staged["jobId"]):
        body = finalize_body(client.get(jobs + "/" + jid, headers=owner).json())
        request = Finalize.model_validate(body)
        if jid == anchor:
            with pytest.raises(ApiError, match="pristine_staged_game_required"):
                studio.finalize(db, member, jid, request, staging_starter=True)
        else:
            receipt = studio.finalize(db, member, jid, request, staging_starter=True)
            assert receipt["receipt"]["submittedBy"] == "studio-staging-operator"
            assert receipt == studio.finalize(db, member, jid, request, staging_starter=True)


def test_unreleased_and_uninstalled_types_cannot_be_selected(
    client,
    setup,  # noqa: F811
    monkeypatch,
    tmp_path,
):
    owner, _ = setup
    install_game(monkeypatch, tmp_path, release=False)
    client.post(ROUTE + "/connect", headers=owner, json={"code": CODE}).raise_for_status()
    jobs = ROUTE + "/jobs"
    assert [t["id"] for t in client.get(jobs, headers=owner).json()["projectTypes"]] == ["greeting"]
    for key in ("signal-run", "unknown"):
        refused = client.post(jobs, headers=owner, json={"brief": "play", "projectType": key})
        assert refused.status_code == 422 and refused.json()["error"] == "unsupported_project_type"
    assert get_state_db().query_one("SELECT COUNT(*) AS n FROM studio_jobs")["n"] == 0
    install_game(monkeypatch, tmp_path)
    (tmp_path / "game-refs.json").write_text('{"resources":{}}')
    body = {"brief": "play", "projectType": "signal-run"}
    assert [t["id"] for t in client.get(jobs, headers=owner).json()["projectTypes"]] == ["greeting"]
    refused = client.post(jobs, headers=owner, json=body)
    assert refused.status_code == 503 and refused.json()["error"] == "project_reference_unavailable"
    # A greeting package accidentally installed in the game slot must stay invisible.
    monkeypatch.setenv(PROJECT_TYPES["signal-run"].starter_env, str(tmp_path / "starter.json"))
    assert [t["id"] for t in client.get(jobs, headers=owner).json()["projectTypes"]] == ["greeting"]
    assert (
        client.post(
            jobs, headers=owner, json={"brief": "play", "projectType": "signal-run"}
        ).status_code
        == 503
    )
    starter = install_game(monkeypatch, tmp_path)
    starter["validationProfile"]["digest"] = "sha256:" + "0" * 64
    (tmp_path / "game.json").write_text(json.dumps(starter))
    assert client.post(jobs, headers=owner, json=body).json()["error"] == "starter_unavailable"
    assert [t["id"] for t in client.get(jobs, headers=owner).json()["projectTypes"]] == ["greeting"]


def test_game_beside_legacy_sealed_greeting(client, setup, monkeypatch, tmp_path):  # noqa: F811
    owner, other = setup
    game = install_game(monkeypatch, tmp_path)
    greeting_route = job(client, owner)
    g = client.get(greeting_route, headers=owner).json()
    client.post(
        greeting_route + "/finalize", headers=owner, json=finalize_body(g)
    ).raise_for_status()
    db = get_state_db()
    gid = g["job"]["jobId"]
    legacy = studio.load(db, gid)
    legacy.pop("projectType")
    original = pack(gid, legacy)
    # Reproduce the deployed v1 schema and exact encrypted content, including its receipt.
    with db.transaction():
        db.execute("ALTER TABLE studio_jobs RENAME TO typed_jobs")
        db.execute(
            "CREATE TABLE studio_jobs (id TEXT PRIMARY KEY, member TEXT NOT NULL, "
            "property TEXT NOT NULL, epoch TEXT NOT NULL, content BLOB NOT NULL, "
            "UNIQUE(member,property,epoch))"
        )
        db.execute(
            "INSERT INTO studio_jobs SELECT id,member,property,epoch,? FROM typed_jobs", (original,)
        )
        db.execute("DROP TABLE typed_jobs")
    jobs = ROUTE + "/jobs"
    initial = client.get(jobs, headers=owner).json()
    assert client.post(jobs, headers=owner, json={"brief": "Resume"}).json() == {"jobId": gid}
    assert "project_type" not in [c["name"] for c in db.query_all("PRAGMA table_info(studio_jobs)")]
    assert initial["projects"] == [
        {"jobId": gid, "projectType": "greeting", "label": "Parcel greeting"}
    ]
    (option,) = initial["projectTypes"]
    pins = {k: game[k] for k in ("template", "validationProfile")}
    assert option == {"id": "signal-run", "label": "Signal Run", "pins": pins}
    body = {"projectType": option["id"], "brief": "Route signals", "expectedPins": pins}
    stale = {
        **body,
        "expectedPins": {**pins, "template": {**pins["template"], "revisionId": "old"}},
    }
    assert client.post(jobs, headers=owner, json=stale).status_code == 409
    assert client.post(jobs, headers=other, json=body).status_code == 404

    def create():
        response = client.post(jobs, headers=owner, json=body)
        response.raise_for_status()
        return response.json()["jobId"]

    with ThreadPoolExecutor(max_workers=2) as pool:
        a, b = [pool.submit(create) for _ in range(2)]
        game_id = a.result()
        assert b.result() == game_id != gid
    assert client.post(jobs, headers=owner, json=stale).status_code == 409
    assert db.query_one("SELECT content FROM studio_jobs WHERE id=?", (gid,))["content"] == original
    reset_state_db()
    (tmp_path / "game.json").unlink()
    assert create() == game_id
    overview = client.get(jobs, headers=owner).json()
    assert overview["jobIds"] == [gid, game_id] and overview["projectTypes"] == []
    assert client.post(jobs, headers=owner, json={"brief": "Resume"}).json() == {"jobId": gid}
    assert (
        client.get(greeting_route, headers=owner).json()["signedReceipt"] == legacy["signedReceipt"]
    )
    route = jobs + "/" + game_id
    assert client.get(route, headers=other).status_code == 404
    data = client.get(route, headers=owner).json()
    assert data["projectType"] == "signal-run" and data["source"] == game["source"]
    manifest = data["signedManifest"]["manifest"]
    assert {k: manifest[k] for k in pins} == pins
    finalize = {**finalize_body(data), "idempotencyKey": "seal-game"}
    response = client.post(route + "/finalize", headers=owner, json=finalize)
    response.raise_for_status()
    receipt = response.json()
    assert receipt["receipt"]["validationProfileDigest"] == pins["validationProfile"]["digest"]
