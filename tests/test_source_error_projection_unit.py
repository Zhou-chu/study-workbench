"""Isolated route-function units; no ASGI app, database or provider integration."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from loguru import logger

from api.routers import sources

SECRET = "synthetic-secret /private/connection"


@pytest.mark.parametrize(
    "value", [None, {}, {"submission_unknown": True}, {"error": None}, {"error": ""}]
)
def test_progress_without_failure_is_preserved(value):
    assert sources._public_processing_info(value) == value


@pytest.mark.parametrize(
    "error", [SECRET, "permission denied " + SECRET, "timeout " + SECRET]
)
def test_failure_projection_retains_state_without_guessing_exception_class(error):
    value = {"error": error, "started_at": "2026-01-01", "submission_unknown": True}
    result = sources._public_processing_info(value)
    assert result == {
        **value,
        "error": "Source processing failed. Review the source and processing settings.",
    }
    assert value["error"] == error
    assert SECRET not in str(result)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "name",
    [
        "get_source",
        "check_source_file",
        "download_source_file",
        "get_source_status",
        "delete_source",
        "get_source_insights",
        "retry_source_processing",
    ],
)
async def test_unexpected_lookup_failure_has_safe_response_and_log(monkeypatch, name):
    monkeypatch.setattr(
        sources.Source, "get", AsyncMock(side_effect=RuntimeError(SECRET))
    )
    records = []
    sink = logger.add(lambda message: records.append(str(message)), level="DEBUG")
    try:
        with pytest.raises(HTTPException) as failure:
            await getattr(sources, name)("source:synthetic")
    finally:
        logger.remove(sink)
    assert failure.value.status_code == 500
    assert SECRET not in str(failure.value.detail)
    assert records
    assert SECRET not in "".join(records)
    assert "exception_type=RuntimeError" in "".join(records)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "state", ["failed", "running", "queued", "completed", "unknown", "canceled"]
)
async def test_status_preserves_state_and_safe_progress(monkeypatch, state):
    source = SimpleNamespace(
        processing_attempt=None,
        command="command:synthetic",
        get_status=AsyncMock(return_value=state),
        get_processing_progress=AsyncMock(
            return_value={"error": SECRET, "completed_at": None}
        ),
    )
    monkeypatch.setattr(sources.Source, "get", AsyncMock(return_value=source))
    result = await sources.get_source_status("source:synthetic")
    assert result.status == state
    assert result.command_id == "command:synthetic"
    assert SECRET not in str(result.processing_info)
    assert result.processing_info["completed_at"] is None


@pytest.mark.asyncio
async def test_list_projects_worker_error_without_changing_failed_status(monkeypatch):
    worker_result = {
        "id": "command:synthetic",
        "status": "failed",
        "error_message": SECRET,
    }
    row = {
        "id": "source:synthetic",
        "created": "2026-01-01",
        "updated": "2026-01-01",
        "processing_attempt": {
            "command": "command:synthetic",
            "phase": "failed",
            "owner": "synthetic-owner",
        },
        "command": worker_result,
    }
    monkeypatch.setattr(sources, "repo_query", AsyncMock(return_value=[row]))
    result = await sources.get_sources(
        notebook_id=None, limit=50, offset=0, sort_by="updated", sort_order="desc"
    )
    assert result[0].status == "failed"
    assert result[0].command_id == "command:synthetic"
    assert SECRET not in str(result[0].processing_info)
    assert worker_result["error_message"] == SECRET


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "name",
    [
        "get_source",
        "check_source_file",
        "download_source_file",
        "get_source_status",
        "delete_source",
        "get_source_insights",
        "retry_source_processing",
    ],
)
async def test_absent_source_remains_not_found(monkeypatch, name):
    monkeypatch.setattr(sources.Source, "get", AsyncMock(return_value=None))
    with pytest.raises(HTTPException) as failure:
        await getattr(sources, name)("source:missing")
    assert failure.value.status_code == 404
    assert failure.value.detail == "Source not found"


@pytest.mark.asyncio
async def test_unresolved_submission_refuses_retry_without_dispatch(monkeypatch):
    source = SimpleNamespace(processing_attempt={"command": None}, command=None)
    monkeypatch.setattr(sources.Source, "get", AsyncMock(return_value=source))
    reconcile = AsyncMock(return_value=source)
    monkeypatch.setattr(sources.source_attempts, "reconcile", reconcile)
    dispatch = AsyncMock(side_effect=AssertionError("must not dispatch"))
    monkeypatch.setattr(sources, "submit_command", dispatch)
    with pytest.raises(HTTPException) as failure:
        await sources.retry_source_processing("source:synthetic")
    assert failure.value.status_code == 409
    assert "unresolved" in failure.value.detail
    dispatch.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["completed", "failed", "running", "queued"])
async def test_source_status_survives_unavailable_progress_details(monkeypatch, state):
    source = SimpleNamespace(
        processing_attempt=None,
        command="command:synthetic",
        get_status=AsyncMock(return_value=state),
        get_processing_progress=AsyncMock(side_effect=RuntimeError(SECRET)),
    )
    monkeypatch.setattr(sources.Source, "get", AsyncMock(return_value=source))
    records = []
    sink = logger.add(lambda message: records.append(str(message)), level="DEBUG")
    try:
        result = await sources.get_source_status("source:synthetic")
    finally:
        logger.remove(sink)
    assert result.status == state
    assert result.command_id == "command:synthetic"
    assert result.processing_info is None
    assert records
    assert SECRET not in "".join(records)


@pytest.mark.asyncio
async def test_source_status_reports_unknown_when_the_state_read_itself_fails(
    monkeypatch,
):
    source = SimpleNamespace(
        processing_attempt=None,
        command="command:synthetic",
        get_status=AsyncMock(side_effect=RuntimeError(SECRET)),
        get_processing_progress=AsyncMock(),
    )
    monkeypatch.setattr(sources.Source, "get", AsyncMock(return_value=source))
    result = await sources.get_source_status("source:synthetic")
    assert result.status == "unknown"
    assert result.command_id == "command:synthetic"
    assert result.processing_info is None
    source.get_processing_progress.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("metadata", [None, [], "legacy format", 42])
async def test_sources_list_keeps_all_rows_if_optional_command_metadata_is_invalid(
    monkeypatch, metadata
):
    date = {"created": "2026-01-01", "updated": "2026-01-02"}
    rows = [
        {
            **date,
            "id": "source:finished",
            "title": "已处理的资料",
            "command": {
                "id": "command:finished",
                "status": "completed",
                "result": {"execution_metadata": metadata},
            },
            "processing_attempt": {
                "command": "command:finished",
                "phase": "succeeded",
                "owner": "synthetic-worker",
            },
        },
        {
            **date,
            "id": "source:queued",
            "title": "排队中的资料",
            "command": {"id": "command:queued", "status": "queued"},
        },
        {
            **date,
            "id": "source:old",
            "title": "原有资料",
            "asset": {"url": "https://example.org/paper"},
        },
    ]
    query = AsyncMock(return_value=rows)
    monkeypatch.setattr(sources, "repo_query", query)
    monkeypatch.setattr(sources.Notebook, "get", AsyncMock(return_value=object()))
    result = await sources.get_sources(
        notebook_id="notebook:demo",
        limit=3,
        offset=1,
        sort_by="title",
        sort_order="ASC",
    )
    assert [row.id for row in result] == [row["id"] for row in rows]
    assert [row.status for row in result] == ["completed", "queued", None]
    assert result[0].processing_info == {
        "started_at": None,
        "completed_at": None,
        "error": None,
    }
    assert result[0].command_id == "command:finished"
    assert result[2].asset is not None
    assert result[2].asset.url == "https://example.org/paper"
    assert query.await_args is not None
    sql, params = query.await_args.args
    assert "ORDER BY title_sort ASC, id ASC" in sql
    assert {**params, "notebook_id": str(params["notebook_id"])} == {
        "limit": 3,
        "offset": 1,
        "notebook_id": "notebook:demo",
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("attempt", "status"),
    [
        (["old", "format"], "completed"),
        ("legacy owner", "queued"),
        (17, "running"),
        (None, {"state": "running"}),
        (None, ["queued"]),
    ],
)
async def test_sources_list_keeps_healthy_rows_when_legacy_state_is_unreadable(
    monkeypatch, attempt, status
):
    date = {"created": "2026-01-01", "updated": "2026-01-02"}
    rows = [
        {
            **date,
            "id": "source:legacy",
            "command": {"id": "command:legacy", "status": status},
            "processing_attempt": attempt,
        },
        {
            **date,
            "id": "source:healthy",
            "command": {"id": "command:healthy", "status": "queued"},
        },
    ]
    monkeypatch.setattr(sources, "repo_query", AsyncMock(return_value=rows))
    result = await sources.get_sources(
        notebook_id=None, limit=20, offset=0, sort_by="created", sort_order="desc"
    )
    assert [row.id for row in result] == ["source:legacy", "source:healthy"]
    assert [row.status for row in result] == ["unknown", "queued"]
    assert result[0].command_id == "command:legacy"
    assert result[0].processing_info == {
        "status": "unknown",
        "submission_unknown": True,
    }


@pytest.mark.asyncio
async def test_notebook_source_list_binds_scope_and_paging_and_preserves_asset(
    monkeypatch,
):
    notebook = AsyncMock(return_value=object())
    query = AsyncMock(
        return_value=[
            {
                "id": "source:chapter-two",
                "title": "第二章",
                "topics": ["控制理论"],
                "asset": {"url": "https://example.invalid/chapter-two"},
                "created": "2026-01-01",
                "updated": "2026-01-02",
                "insights_count": 2,
                "embedded": True,
                "command": "command:retired",
            },
            {
                "id": "source:chapter-three",
                "title": "第三章",
                "asset": {"file_path": "uploads/chapter-three.pdf"},
                "created": "2026-01-03",
                "updated": "2026-01-03",
            },
        ]
    )
    monkeypatch.setattr(sources.Notebook, "get", notebook)
    monkeypatch.setattr(sources, "repo_query", query)

    rows = await sources.get_sources("notebook:course", 2, 7, "title", "aSc")

    notebook.assert_awaited_once_with("notebook:course")
    query.assert_awaited_once()
    call = query.await_args
    assert call is not None
    statement, params = call.args
    assert "from reference where out=$notebook_id" in statement.lower()
    assert "ORDER BY title_sort ASC, id ASC" in statement
    assert "LIMIT $limit START $offset" in statement
    assert params == {
        "limit": 2,
        "offset": 7,
        "notebook_id": sources.ensure_record_id("notebook:course"),
    }
    first, second = rows
    assert first.title == "第二章"
    assert first.topics == ["控制理论"]
    assert first.asset is not None
    assert first.asset.url == "https://example.invalid/chapter-two"
    assert first.insights_count == 2
    assert first.embedded is True
    assert first.status == "unknown"
    assert first.command_id == "command:retired"
    assert second.asset is not None
    assert second.asset.file_path == "uploads/chapter-three.pdf"
    assert second.topics == []
    assert second.status is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("notebook_id", "sort_by", "sort_order", "status", "detail"),
    [
        (None, "not-the-title", "asc", 400, "sort_by"),
        (None, "title", "upward", 400, "sort_order"),
        ("notebook:deleted", "title", "asc", 404, "Notebook not found"),
    ],
)
async def test_source_list_stops_before_query_on_invalid_options_or_removed_notebook(
    monkeypatch, notebook_id, sort_by, sort_order, status, detail
):
    notebook = AsyncMock(return_value=None)
    query = AsyncMock()
    monkeypatch.setattr(sources.Notebook, "get", notebook)
    monkeypatch.setattr(sources, "repo_query", query)

    with pytest.raises(HTTPException) as error:
        await sources.get_sources(notebook_id, 4, 0, sort_by, sort_order)

    assert error.value.status_code == status
    assert detail in error.value.detail
    query.assert_not_awaited()
    if notebook_id:
        notebook.assert_awaited_once_with(notebook_id)
    else:
        notebook.assert_not_awaited()


@pytest.mark.asyncio
async def test_source_list_database_failure_does_not_log_connection_detail(monkeypatch):
    monkeypatch.setattr(
        sources, "repo_query", AsyncMock(side_effect=RuntimeError(SECRET))
    )
    records = []
    sink = logger.add(lambda message: records.append(str(message)), level="DEBUG")
    try:
        with pytest.raises(HTTPException) as failure:
            await sources.get_sources(None, 20, 0, "title", "asc")
    finally:
        logger.remove(sink)

    assert failure.value.status_code == 500
    assert failure.value.detail == "Error fetching sources"
    assert "exception_type=RuntimeError" in "".join(records)
    assert SECRET not in "".join(records)


@pytest.mark.asyncio
@pytest.mark.parametrize("stage", ["lookup", "update", "embedding count"])
async def test_metadata_update_failure_logs_only_exception_type(monkeypatch, stage):
    from api.models import SourceUpdate

    record = sources.Source(id="source:synthetic")
    failure = RuntimeError(SECRET)
    monkeypatch.setattr(
        sources.Source,
        "get",
        AsyncMock(
            return_value=record, side_effect=failure if stage == "lookup" else None
        ),
    )
    monkeypatch.setattr(
        sources,
        "repo_update",
        AsyncMock(
            return_value=[{"id": "source:synthetic", "title": "Renamed"}],
            side_effect=failure if stage == "update" else None,
        ),
    )
    monkeypatch.setattr(
        sources.Source,
        "get_embedded_chunks",
        AsyncMock(
            return_value=0, side_effect=failure if stage == "embedding count" else None
        ),
    )
    records = []
    sink = logger.add(lambda message: records.append(str(message)), level="DEBUG")
    try:
        with pytest.raises(HTTPException) as error:
            await sources.update_source(
                "source:synthetic", SourceUpdate(title="Renamed")
            )
    finally:
        logger.remove(sink)
    assert error.value.status_code == 500
    assert error.value.detail == "Error updating source"
    output = "".join(records)
    assert SECRET not in output
    assert "source:synthetic" not in output
    assert "exception_type=RuntimeError" in output
    assert "operation=source_update" in output


@pytest.mark.asyncio
@pytest.mark.parametrize("command", [None, "command:previous"])
async def test_source_reads_do_not_treat_an_unmatched_command_as_current(
    monkeypatch, command
):
    source_id = "source:synthetic"
    source = sources.Source(
        id=source_id,
        full_text="Saved lecture notes",
        command=command,
        processing_attempt={
            "command": "command:current",
            "owner": "worker",
            "phase": "succeeded",
        },
    )
    status_read = AsyncMock(return_value="completed")
    progress_read = AsyncMock(return_value=None)
    reconcile = AsyncMock()
    monkeypatch.setattr(sources.Source, "get", AsyncMock(return_value=source))
    monkeypatch.setattr(sources.Source, "get_status", status_read)
    monkeypatch.setattr(sources.Source, "get_processing_progress", progress_read)
    monkeypatch.setattr(
        sources.Source, "get_embedded_chunks", AsyncMock(return_value=0)
    )
    monkeypatch.setattr(sources, "_stamp_source_view", AsyncMock())
    monkeypatch.setattr(sources.source_attempts, "reconcile", reconcile)
    monkeypatch.setattr(
        sources,
        "repo_query",
        AsyncMock(
            side_effect=[
                ["notebook:notes"],
                [
                    {
                        "id": source_id,
                        "created": "1",
                        "updated": "2",
                        "processing_attempt": source.processing_attempt,
                        "command": {"id": command, "status": "completed"}
                        if command
                        else None,
                    }
                ],
            ]
        ),
    )

    detail = await sources.get_source(source_id)
    status = await sources.get_source_status(source_id)
    [listed] = await sources.get_sources(None, 20, 0, "title", "asc")

    for result in (detail, status, listed):
        assert result.status == "unknown"
        assert result.command_id is None
        assert result.processing_info == {"submission_unknown": True}
    assert detail.full_text == "Saved lecture notes"
    assert detail.notebooks == ["notebook:notes"]
    status_read.assert_not_awaited()
    progress_read.assert_not_awaited()
    reconcile.assert_not_awaited()
