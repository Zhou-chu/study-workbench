"""Direct upload admission and dispatch decisions; all I/O boundaries replaced."""

from contextlib import asynccontextmanager
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from api.routers import evidence as route
from open_notebook.exceptions import InvalidInputError


@pytest.fixture
def boundary(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    rows: dict[str, dict[str, object]] = {}
    locks: list[str] = []
    notebook_id = "notebook:sample"
    source = SimpleNamespace(id="source:sample", save=AsyncMock())
    notebook_get = AsyncMock(
        return_value=SimpleNamespace(get_sources=AsyncMock(return_value=[source]))
    )

    async def get(kind, identity):
        assert kind == "job"
        return deepcopy(rows.get(identity))

    async def put(kind, identity, value, *, create_only=False):
        assert kind == "job"
        assert not create_only or identity not in rows
        rows[identity] = deepcopy(value)

    @asynccontextmanager
    async def lock(key):
        locks.append(key)
        try:
            yield
        finally:
            assert locks.pop() == key

    store = SimpleNamespace(
        get=AsyncMock(side_effect=get),
        put=AsyncMock(side_effect=put),
        project_lock=lock,
    )
    ingest = AsyncMock(return_value={"source_version_id": "sv_sample"})
    submit = AsyncMock(return_value="command:sample")
    delete, relate = AsyncMock(), AsyncMock()
    create = Mock(return_value=source)
    create.get = AsyncMock(return_value=source)
    monkeypatch.setattr(route, "Notebook", SimpleNamespace(get=notebook_get))
    monkeypatch.setattr(route, "Source", create)
    monkeypatch.setattr(
        route, "EvidenceService", lambda: SimpleNamespace(ingest=ingest)
    )
    monkeypatch.setattr(route, "get_store", lambda: store)
    monkeypatch.setattr(route, "get_source_upload_max_bytes", lambda: 32)
    monkeypatch.setattr(route, "submit_job", submit)
    monkeypatch.setattr(route, "repo_delete", delete)
    monkeypatch.setattr(route, "repo_relate", relate)
    file = SimpleNamespace(
        read=AsyncMock(return_value=b"sample"),
        filename="source.txt",
        content_type="text/plain; charset=utf-8",
    )
    return SimpleNamespace(
        rows=rows,
        locks=locks,
        notebook_id=notebook_id,
        source=source,
        store=store,
        ingest=ingest,
        submit=submit,
        delete=delete,
        relate=relate,
        create=create,
        file=file,
    )


async def upload(b, *, key="once", source_id="source:sample", title=None):
    return await route.upload(b.notebook_id, b.file, title, key, source_id)


@pytest.mark.asyncio
@pytest.mark.parametrize("key", ["", "x" * 201])
async def test_invalid_request_key_rejects_before_reading_original(boundary, key):
    b = boundary
    with pytest.raises(InvalidInputError, match="INVALID_IDEMPOTENCY_KEY"):
        await upload(b, key=key)
    b.file.read.assert_not_awaited()
    b.store.get.assert_not_awaited()


@pytest.mark.asyncio
async def test_size_cap_reads_one_extra_byte_and_stops_before_side_effects(boundary):
    b = boundary
    b.file.read.return_value = b"x" * 33
    with pytest.raises(InvalidInputError, match="FILE_TOO_LARGE"):
        await upload(b)
    b.file.read.assert_awaited_once_with(33)
    b.store.get.assert_not_awaited()
    b.submit.assert_not_awaited()


@pytest.mark.asyncio
async def test_upload_replay_does_not_ingest_or_queue_twice_and_conflicts_fail(
    boundary,
):
    b = boundary
    result = await upload(b)
    assert result == await upload(b)
    with pytest.raises(InvalidInputError, match="IDEMPOTENCY_CONFLICT"):
        await upload(b, title="new title")
    b.ingest.assert_awaited_once_with(
        b.notebook_id,
        b.source.id,
        "source.txt",
        b"sample",
        mime_type="text/plain; charset=utf-8",
        filename="source.txt",
    )
    b.submit.assert_awaited_once_with(
        "extract_evidence",
        {"source_version_id": "sv_sample", "job_id": result["job_id"]},
    )
    assert b.rows[result["job_id"]]["worker_job_id"] == "command:sample"
    b.create.assert_not_called()


@pytest.mark.asyncio
async def test_definite_validation_rejection_only_deletes_a_newly_created_source(
    boundary,
):
    b = boundary
    b.ingest.side_effect = InvalidInputError("Unsupported original")
    with pytest.raises(InvalidInputError, match="Unsupported original"):
        await upload(b)
    b.delete.assert_not_awaited()
    with pytest.raises(InvalidInputError, match="Unsupported original"):
        await upload(b, source_id=None)
    b.delete.assert_awaited_once_with(b.source.id)
    b.relate.assert_awaited_once_with(b.source.id, "reference", b.notebook_id)
    b.submit.assert_not_awaited()
    assert not b.rows


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "worker_change",
    [
        {},
        {"state": "running"},
        {"worker_job_id": "command:confirmed"},
        {"cancel_requested": True},
    ],
)
async def test_queue_response_failure_writes_only_to_an_untouched_job(
    boundary, worker_change
):
    b = boundary

    async def lost_ack(command, args):
        assert b.locks == ["upload:" + args["job_id"]]
        b.rows[args["job_id"]].update(worker_change)
        raise RuntimeError("synthetic response failure")

    b.submit.side_effect = lost_ack
    result = await upload(b)
    job = b.rows[result["job_id"]]
    if not worker_change:
        assert job["state"] == "failed"
        assert job["error"] == {
            "code": "WORKER_UNAVAILABLE",
            "message": "Original saved; extraction could not be queued",
        }
    else:
        assert all(job[key] == value for key, value in worker_change.items())
        assert "error" not in job
        assert b.store.put.await_count == 1
    b.submit.assert_awaited_once()
    assert not b.locks
