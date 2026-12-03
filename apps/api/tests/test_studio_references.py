"""Read exact, published author fields via the owner-scoped MCP tool."""

import json

import pytest

from forge_api.services import studio_host
from forge_api.services.studio_contract import doc_hash, fail

from .oauth_helpers import register, rpc, use_connector
from .test_creator_connector import READ, token
from .test_studio import job, setup  # noqa: F401


@pytest.fixture
def references(client, setup, monkeypatch, tmp_path, request):  # noqa: F811
    owner, other = setup
    use_connector(monkeypatch, creator_studio=True)
    starter_file = tmp_path / "starter.json"
    starter = json.loads(starter_file.read_bytes())
    files = {key: starter[key] for key in ("extensions", "writeRoots", "requiredPaths")}
    docs = {
        "context": {
            "experience": "A welcome sign",
            "viewId": "plugin-main",
            "handshake": ["PLUGIN_READY", "PLUGIN_INIT"],
            "interaction": "Toggle the welcome sign.",
            "capabilities": [],
        },
        "template": {
            "filePolicy": files,
            "source": {"src/main.js": "export const label = 'Hello';"},
            "acceptance": ["Display the sign."],
        },
        "validationProfile": {
            "acceptance": ["Display the sign."],
            "capabilities": [],
            "entry": "src/main.js",
            "style": "src/style.css",
            "filePolicy": files,
            "hostProtocol": "PLUGIN_READY/PLUGIN_INIT",
            "sdk": "example@1",
        },
        "sdk": {"package": {"name": "example", "version": "1", "integrity": "test-digest"}},
        "assetRights": {
            "scope": "This property",
            "sourceGrant": "Starter only",
            "templateSourceFiles": {},
            "externalAssets": [],
        },
        "hostPolicy": {
            "pluginId": "test",
            "entry": "index.html",
            "maxEntryBytes": 1000,
            "mediaType": "text/html",
            "capabilities": [],
            "sandbox": ["allow-scripts"],
            "hostCore": {"name": "example-core", "version": "1", "integrity": "test-digest"},
        },
    }
    if getattr(request, "param", None) == "unpublished_path":
        docs["template"]["source"]["private/ops.js"] = "restricted"
    records = {}
    for section, doc in docs.items():
        record = {**starter[section], "document": {**doc, "privateWorkerDetails": "internal"}}
        starter[section]["digest"] = doc_hash(record["document"])
        del record["digest"]
        records[section] = record
    starter_file.write_text(json.dumps(starter))
    path = tmp_path / "resources.json"
    path.write_text(json.dumps({"resources": records, "operator": "private"}))
    monkeypatch.setenv("FORGE_STUDIO_CREATOR_REFERENCES", str(path))
    job_id = job(client, owner).split("/")[-1]
    reg = register(client, scope=READ)
    own_token = token(client, reg, owner, READ)["access_token"]
    other_token = token(client, reg, other, READ)["access_token"]

    def call(section, *, other_account=False):
        result = rpc(
            client,
            other_token if other_account else own_token,
            "tools/call",
            {
                "name": "creator_get_project_reference",
                "arguments": {"section": section, "jobId": job_id},
            },
        ).json()
        return result["result"]

    return call, path, docs, starter


def test_reads_only_author_fields_and_checks_current_ownership(references, monkeypatch):
    call, _, docs, starter = references
    for section, doc in docs.items():
        result = call(section)
        assert result["structuredContent"] == {
            "section": section,
            "sourcePin": starter[section],
            "authorFields": doc,
        }
        assert "privateWorkerDetails" not in str(result)
    assert call("context", other_account=True)["isError"]
    assert call("../private")["isError"]

    def revoked(*args):
        raise fail(403, "entitlement_revoked")

    monkeypatch.setattr(studio_host, "call", revoked)
    assert call("template")["isError"]


@pytest.mark.parametrize("references", ["unpublished_path"], indirect=True)
def test_refuses_template_files_outside_the_manifest_policy(references):
    call, _, _, _ = references
    result = call("template")
    assert result["isError"] and "structuredContent" not in result
    assert "restricted" not in str(result)


@pytest.mark.parametrize(
    "failure", ["id", "revisionId", "document", "missing", "oversized", "malformed"]
)
def test_refuses_missing_or_mismatched_reference(references, failure):
    call, path, _, _ = references
    spec = json.loads(path.read_text())
    if failure == "missing":
        path.unlink()
    elif failure == "oversized":
        path.write_bytes(b" " * (1024 * 1024 + 1))
    elif failure == "malformed":
        path.write_bytes(b"{")
    else:
        spec["resources"]["context"][failure] = "other"
        path.write_text(json.dumps(spec))
    result = call("context")
    assert result["isError"] and "structuredContent" not in result
    assert "project_reference_unavailable" in result["content"][0]["text"]
    assert str(path.parent) not in str(result)
