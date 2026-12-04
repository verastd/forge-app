"""Synthetic private game package used by Studio integration tests."""

import json

from forge_api.services.studio_contract import (
    PROJECT_TYPES,
    VALIDATION_PINS,
    ProjectPins,
    doc_hash,
    inventory,
)


def install_game(monkeypatch, tmp_path, *, release=True):
    """Install synthetic operator files; only this test can turn on game creation."""
    profile = PROJECT_TYPES["signal-run"]
    starter = json.loads((tmp_path / "starter.json").read_bytes())
    files = {"writeRoots": ["src"], "extensions": [".json"], "requiredPaths": ["src/game.json"]}
    source = {"src/game.json": '{"sequence":["left","right"]}'}
    starter.update(files, source=source, acceptance=["Finish the round."])
    docs = {
        "template": {"source": source, "acceptance": starter["acceptance"], "filePolicy": files},
        "context": {"runtime": "browser", "input": ["keyboard"], "capabilities": []},
        "sdk": {"protocol": "test", "viewId": "game", "externalLibraries": []},
        "assetRights": {"starterSource": [], "externalAssets": []},
        "hostPolicy": {
            "pluginId": "signal-run",
            "entry": "index.html",
            "maxEntryBytes": 32768,
            "capabilities": [],
            "sandbox": ["allow-scripts"],
        },
        "validationProfile": {
            "acceptance": starter["acceptance"],
            "capabilities": [],
            "entry": "src/game.json",
            "filePolicy": files,
            "hostProtocol": "test",
            "rules": {
                "sequence": {"choices": ["left", "right"], "minItems": 1, "maxItems": 3},
                "pointsPerHit": {"minimum": 1, "maximum": 5},
                "targetScore": {"minimum": 1, "maximum": "sequence.length * pointsPerHit"},
                "maxSourceBytes": 2048,
            },
        },
    }
    refs = {}
    for key, fields in docs.items():
        document = {**fields, "operatorOnly": "private"}
        name = (
            "forge.browser.signal-run" if key == "validationProfile" else f"forge.signal-run.{key}"
        )
        refs[key] = {"id": name, "revisionId": "v1", "document": document}
        starter[key] = {"id": name, "revisionId": "v1", "digest": doc_hash(document)}
    path = tmp_path / "game.json"
    path.write_text(json.dumps(starter))
    monkeypatch.setenv(profile.starter_env, str(path))
    resources = tmp_path / "game-refs.json"
    resources.write_text(json.dumps({"resources": refs}))
    monkeypatch.setenv(profile.references_env, str(resources))
    policy = {k: starter[k] for k in VALIDATION_PINS if k != "base"}
    policy["base"] = {
        "kind": "starter",
        "revisionId": starter["template"]["revisionId"],
        "inventoryDigest": doc_hash(inventory(source)),
    }
    consumer = tmp_path / "game-consumer.json"
    consumer.write_text(
        json.dumps(
            {
                "buildCheck": "gameBuild",
                "pinsDigest": doc_hash(policy),
                "profileImplementationDigest": starter["validationProfile"]["digest"],
                "dependencyLockDigest": doc_hash("test-worker-lock"),
            }
        )
    )
    monkeypatch.setenv("FORGE_STUDIO_SIGNAL_RUN_CONSUMER", str(consumer))
    if release:
        pins = ProjectPins.model_validate(
            {k: starter[k] for k in ("template", "validationProfile")}
        )
        monkeypatch.setitem(PROJECT_TYPES, "signal-run", profile._replace(release=pins))
    return starter
