import asyncio
import threading

import pytest
from fastapi.testclient import TestClient

from forge_api.services import studio_validation
from forge_api.studio_staging import app


def test_only_authenticated_studio_and_dispatcher_run(monkeypatch, tmp_path, auth_headers):
    started = threading.Event()
    stopped = threading.Event()

    async def dispatcher():
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            stopped.set()

    monkeypatch.setattr(studio_validation, "run", dispatcher)
    monkeypatch.setenv("FORGE_FLAGS_JSON", '{"creator_studio":true,"github_signin":true}')
    monkeypatch.setenv("FORGE_STATE_DB_PATH", str(tmp_path / "studio.sqlite3"))
    with TestClient(app) as client:
        assert started.wait(2)
        response = client.get("/api/studio/jobs")
        assert response.status_code == 401
        assert response.json() == {"error": "unauthenticated"}
        unlinked = client.get("/api/studio/jobs", headers=auth_headers())
        assert unlinked.status_code == 404
        assert unlinked.json() == {"error": "not_found"}
        for path in ("/openapi.json", "/docs", "/mcp", "/api/upland", "/api/health"):
            assert client.get(path).status_code == 404
    assert stopped.is_set()


@pytest.mark.parametrize("configured", [None, "relative.sqlite3"])
def test_requires_an_explicit_database_path(monkeypatch, configured):
    if configured is None:
        monkeypatch.delenv("FORGE_STATE_DB_PATH", raising=False)
    else:
        monkeypatch.setenv("FORGE_STATE_DB_PATH", configured)
    with pytest.raises(RuntimeError, match="staging volume"), TestClient(app):
        pass
