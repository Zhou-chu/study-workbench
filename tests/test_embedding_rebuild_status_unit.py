"""Embedding rebuild metadata with the command service replaced."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from api.routers import embedding_rebuild as rebuild

CREATED = "2026-12-15T00:00:00Z"
UPDATED = "2026-12-15T00:01:00Z"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "status", ["new", "queued", "running", "completed", "failed", "canceled"]
)
async def test_only_terminal_rebuild_status_reports_completion(monkeypatch, status):
    lookup = AsyncMock(
        return_value=SimpleNamespace(
            status=status, created=CREATED, updated=UPDATED, result=None
        )
    )
    monkeypatch.setattr(rebuild, "get_command_status", lookup)

    result = await rebuild.get_rebuild_status("command:rebuild")
    lookup.assert_awaited_once_with("command:rebuild")
    assert result.status == ("queued" if status == "new" else status)
    assert result.started_at == CREATED
    assert result.completed_at == (
        UPDATED if status in {"completed", "failed", "canceled"} else None
    )


@pytest.mark.asyncio
async def test_rebuild_keeps_submission_counts_distinct_from_success(monkeypatch):
    lookup = AsyncMock(
        return_value=SimpleNamespace(
            status="completed",
            result={
                "total_items": 3,
                "jobs_submitted": 2,
                "failed_submissions": 1,
                "notes_submitted": 1,
                "sources_submitted": 1,
            },
        )
    )
    monkeypatch.setattr(rebuild, "get_command_status", lookup)

    result = await rebuild.get_rebuild_status("command:partial")
    assert result.progress is not None
    assert (
        result.progress.processed,
        result.progress.total,
        result.progress.percentage,
    ) == (2, 3, 66.67)
    assert result.stats is not None
    assert (
        result.stats.sources,
        result.stats.notes,
        result.stats.insights,
        result.stats.failed,
    ) == (1, 1, 0, 1)
    assert result.completed_at is None


@pytest.mark.asyncio
async def test_rebuild_estimate_uses_same_content_filter_as_worker(monkeypatch):
    from api.models import RebuildRequest

    query = AsyncMock(side_effect=[[2], [{"count": 3}], []])
    submit = AsyncMock(return_value="command:rebuild")
    monkeypatch.setattr(rebuild, "repo_query", query)
    monkeypatch.setattr(rebuild.CommandService, "submit_command_job", submit)

    result = await rebuild.start_rebuild(RebuildRequest(mode="all"))

    filters = [call.args[0].partition(" WHERE ")[2] for call in query.await_args_list]
    assert filters == [
        "full_text != none AND string::trim(full_text) != '' GROUP ALL",
        "content != none AND string::trim(content) != '' GROUP ALL",
        "content != none AND string::trim(content) != '' GROUP ALL",
    ]
    assert result.total_items == 5
    submit.assert_awaited_once_with(
        "open_notebook",
        "rebuild_embeddings",
        {
            "mode": "all",
            "include_sources": True,
            "include_notes": True,
            "include_insights": True,
        },
    )


@pytest.mark.asyncio
async def test_worker_returning_failure_is_not_presented_as_success(monkeypatch):
    lookup = AsyncMock(
        return_value=SimpleNamespace(
            status="completed",
            created=CREATED,
            updated=UPDATED,
            result={
                "success": False,
                "total_items": 0,
                "jobs_submitted": 0,
                "error_message": "synthetic provider detail",
            },
        )
    )
    monkeypatch.setattr(rebuild, "get_command_status", lookup)

    result = await rebuild.get_rebuild_status("command:model-unavailable")

    assert result.status == "failed"
    assert result.completed_at == UPDATED
    assert result.error_message == "Rebuild did not start"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("category", "row", "count", "query_fragment"),
    [
        ("sources", [{"count": 3}], 3, "FROM source_embedding"),
        ("notes", [2], 2, "FROM note"),
        ("insights", [{"count": 1}], 1, "FROM source_insight"),
        ("insights", [], 0, "FROM source_insight"),
    ],
)
async def test_existing_rebuild_counts_and_dispatches_only_selected_kind(
    monkeypatch, category, row, count, query_fragment
):
    from api.models import RebuildRequest

    query = AsyncMock(return_value=row)
    submit = AsyncMock(return_value="command:subset")
    monkeypatch.setattr(rebuild, "repo_query", query)
    monkeypatch.setattr(rebuild.CommandService, "submit_command_job", submit)
    options = {
        f"include_{kind}": kind == category for kind in ("sources", "notes", "insights")
    }
    request = RebuildRequest.model_validate({"mode": "existing", **options})

    result = await rebuild.start_rebuild(request)

    query.assert_awaited_once()
    assert query_fragment in query.await_args_list[0].args[0]
    assert "array::len(embedding) > 0" in query.await_args_list[0].args[0]
    submit.assert_awaited_once_with(
        "open_notebook", "rebuild_embeddings", {"mode": "existing", **options}
    )
    assert result.command_id == "command:subset"
    assert result.total_items == count


@pytest.mark.asyncio
async def test_missing_rebuild_id_is_reported_as_not_found(monkeypatch):
    from fastapi import HTTPException

    lookup = AsyncMock(return_value=None)
    monkeypatch.setattr(rebuild, "get_command_status", lookup)
    with pytest.raises(HTTPException) as error:
        await rebuild.get_rebuild_status("command:removed")
    assert error.value.status_code == 404
    lookup.assert_awaited_once_with("command:removed")
