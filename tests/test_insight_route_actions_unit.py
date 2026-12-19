"""Insight route decisions with injected domain objects and no ASGI or database."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from loguru import logger

from api.models import SaveAsNoteRequest
from api.routers import insights
from open_notebook.exceptions import InvalidInputError, NotFoundError


@pytest.fixture
def record(monkeypatch):
    note = SimpleNamespace(
        id="note:new",
        revision=3,
        title="Summary",
        content="Conclusion",
        note_type="ai",
        created="2026-12-18",
        updated="2026-12-19",
    )
    value = SimpleNamespace(
        id="insight:one",
        insight_type="summary",
        content="Conclusion",
        created=None,
        updated=None,
        delete=AsyncMock(),
        get_source=AsyncMock(return_value=SimpleNamespace(id="source:one")),
        save_as_note=AsyncMock(return_value=note),
    )
    lookup = AsyncMock(return_value=value)
    monkeypatch.setattr(insights.SourceInsight, "get", lookup)
    return value, lookup


async def invoke(operation):
    if operation is insights.save_insight_as_note:
        return await operation(
            "insight:one", SaveAsNoteRequest(notebook_id="notebook:one")
        )
    return await operation("insight:one")


@pytest.mark.asyncio
async def test_insight_can_be_saved_as_note_and_deleted(record):
    value, lookup = record
    original = await invoke(insights.get_insight)
    assert (original.id, original.source_id, original.created) == (
        "insight:one",
        "source:one",
        None,
    )
    note = await invoke(insights.save_insight_as_note)
    value.save_as_note.assert_awaited_once_with("notebook:one")
    assert (note.id, note.revision, note.content) == ("note:new", 3, "Conclusion")
    assert await invoke(insights.delete_insight) == {
        "message": "Insight deleted successfully"
    }
    value.delete.assert_awaited_once_with()
    assert [call.args for call in lookup.await_args_list] == [("insight:one",)] * 3


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "operation",
    [insights.get_insight, insights.delete_insight, insights.save_insight_as_note],
)
async def test_missing_insight_is_reported_before_domain_mutation(record, operation):
    value, lookup = record
    lookup.return_value = None
    with pytest.raises(HTTPException) as failure:
        await invoke(operation)
    assert (failure.value.status_code, failure.value.detail) == (
        404,
        "Insight not found",
    )
    value.delete.assert_not_awaited()
    value.save_as_note.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error,status,detail",
    [
        (NotFoundError("gone"), 404, "Notebook not found"),
        (InvalidInputError("Invalid notebook"), 400, "Invalid notebook"),
    ],
)
async def test_save_as_note_preserves_typed_domain_outcomes(
    record, error, status, detail
):
    value, _ = record
    value.save_as_note.side_effect = error
    with pytest.raises(HTTPException) as failure:
        await invoke(insights.save_insight_as_note)
    assert (failure.value.status_code, failure.value.detail) == (status, detail)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "operation,label,detail",
    [
        (insights.get_insight, "insight_get", "Error fetching insight"),
        (insights.delete_insight, "insight_delete", "Error deleting insight"),
        (
            insights.save_insight_as_note,
            "insight_save_as_note",
            "Error saving insight as note",
        ),
    ],
)
async def test_unexpected_storage_failure_uses_boundary_logger(
    record, operation, label, detail
):
    _, lookup = record
    synthetic_provider_message = "private database context"
    lookup.side_effect = RuntimeError(synthetic_provider_message)
    records = []
    sink = logger.add(lambda message: records.append(str(message)))
    try:
        with pytest.raises(HTTPException) as failure:
            await invoke(operation)
    finally:
        logger.remove(sink)
    assert (failure.value.status_code, failure.value.detail) == (500, detail)
    assert len(records) == 1
    assert label in records[0] and "RuntimeError" in records[0]
    assert synthetic_provider_message not in records[0]
