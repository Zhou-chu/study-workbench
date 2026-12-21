"""Direct native web-source creation with mocked persistence boundaries."""

from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest


@pytest.mark.asyncio
async def test_native_source_creation_uses_explicit_create_not_update(monkeypatch):
    from api.web_discovery_service import _ensure_native_source
    from open_notebook.exceptions import NotFoundError

    query = AsyncMock(return_value=[])
    relate = AsyncMock()
    monkeypatch.setattr("open_notebook.domain.notebook.Notebook.get", AsyncMock())
    monkeypatch.setattr(
        "open_notebook.domain.notebook.Source.get",
        AsyncMock(side_effect=NotFoundError("absent")),
    )
    monkeypatch.setattr("open_notebook.database.repository.repo_query", query)
    monkeypatch.setattr("open_notebook.database.repository.repo_relate", relate)
    await _ensure_native_source(
        "notebook:a", "source:web_test", "Title", "https://example.com/"
    )
    assert query.await_args_list[0].args[0].startswith("CREATE $source")
    relate.assert_awaited_once()


@pytest.mark.asyncio
async def test_web_import_timeout_retains_snapshot_without_retrying_unknown_queue():
    from api.web_discovery_service import WebDiscoveryService, _digest
    from open_notebook.exceptions import ExternalServiceError

    @asynccontextmanager
    async def lock(_identity):
        yield

    notebook_id = "notebook:a"
    url = "https://example.com/article"
    identity = _digest([notebook_id, url])
    version_id = "sv_web_" + identity
    source_id = "source:web_" + identity
    job_id = "job_web_" + identity
    rows = {("version", version_id): {"source_version_id": version_id}}

    async def get(kind, key):
        return rows.get((kind, key))

    async def put(kind, key, value, **_kwargs):
        rows[kind, key] = value

    store = SimpleNamespace(get=get, put=put, project_lock=lock)
    evidence = SimpleNamespace(resolve_file=AsyncMock(), ingest=AsyncMock())
    submit = AsyncMock(side_effect=TimeoutError("private worker diagnostics"))
    provider = AsyncMock()
    service = WebDiscoveryService(
        store=store,
        provider=provider,
        evidence=evidence,
        submit=submit,
        ensure_source=AsyncMock(),
        source_available=AsyncMock(return_value=True),
        validate=AsyncMock(),
        data_root="/synthetic-unused",
    )
    checkpoint = {"url": url, "title": "Article"}
    for _ in range(2):
        with pytest.raises(ExternalServiceError, match="^WEB_IMPORT_OUTCOME_UNKNOWN$"):
            await service._finish(notebook_id, "url", checkpoint)
    job = rows["job", job_id]
    assert job["submission_state"] == "unknown"
    assert job["state"] == "queued"
    assert job["source_id"] == source_id
    assert "private" not in str(job)

    rows["job", job_id] = job | {"state": "running"}
    recovered = await service._finish(notebook_id, "url", checkpoint)
    assert (recovered.state, recovered.job_id) == ("queued", job_id)
    submit.assert_awaited_once()
    evidence.ingest.assert_not_awaited()
    provider.scrape.assert_not_awaited()
