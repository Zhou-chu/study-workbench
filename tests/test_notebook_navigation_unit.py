"""Navigation and editing decisions with persistence replaced, no ASGI or DB."""

import asyncio
from datetime import datetime, timezone
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException
from loguru import logger

from api.models import NotebookCreate, NotebookUpdate
from api.routers import notebooks as target
from open_notebook.domain.notebook import Notebook
from open_notebook.exceptions import (
    DatabaseOperationError,
    InvalidInputError,
    NotFoundError,
)

pytestmark = pytest.mark.asyncio


@pytest.fixture
def query(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    stub = AsyncMock(side_effect=AssertionError("Unexpected repository operation"))
    monkeypatch.setattr(target, "repo_query", stub)
    return stub


async def test_create_projects_real_domain_after_persistence_ack(
    monkeypatch: pytest.MonkeyPatch, query: AsyncMock
) -> None:
    saved: list[Notebook] = []
    stamp = datetime(2026, 11, 15, tzinfo=timezone.utc)

    async def save(item: Notebook) -> None:
        assert item.id is None
        assert (item.name, item.description, item.archived) == (
            "计算机系统",
            "课程资料",
            False,
        )
        saved.append(item)
        item.id = "notebook:created"
        item.created = stamp
        item.updated = stamp

    monkeypatch.setattr(Notebook, "save", save)
    request = NotebookCreate(name="计算机系统", description="课程资料")
    result = await target.create_notebook(request)
    assert len(saved) == 1
    assert result.model_dump() == {
        "id": "notebook:created",
        "name": "计算机系统",
        "description": "课程资料",
        "archived": False,
        "created": str(stamp),
        "updated": str(stamp),
        "source_count": 0,
        "note_count": 0,
    }
    assert request.model_dump() == {"name": "计算机系统", "description": "课程资料"}
    query.assert_not_awaited()


@pytest.mark.parametrize("name", ["", " \t\n"])
async def test_create_domain_rejects_blank_name_before_save(
    monkeypatch: pytest.MonkeyPatch, query: AsyncMock, name: str
) -> None:
    save = AsyncMock()
    monkeypatch.setattr(Notebook, "save", save)
    with pytest.raises(HTTPException) as caught:
        await target.create_notebook(NotebookCreate(name=name))
    assert caught.value.status_code == 400
    save.assert_not_awaited()
    query.assert_not_awaited()


@pytest.mark.parametrize("operation", ["create", "update"])
@pytest.mark.parametrize("kind", ["invalid", "http", "domain", "unknown", "cancel"])
async def test_save_failure_never_refreshes_or_reports_success(
    monkeypatch: pytest.MonkeyPatch, query: AsyncMock, operation: str, kind: str
) -> None:
    errors: dict[str, BaseException] = {
        "invalid": InvalidInputError("Invalid synthetic edit"),
        "http": HTTPException(status_code=409, detail="Synthetic conflict"),
        "domain": DatabaseOperationError("Synthetic storage failure"),
        "unknown": RuntimeError("Synthetic internal failure"),
        "cancel": asyncio.CancelledError(),
    }
    error = errors[kind]
    save = AsyncMock(side_effect=error)
    monkeypatch.setattr(Notebook, "save", save)
    get = AsyncMock(
        return_value=Notebook(id="notebook:one", name="Before", description="Keep")
    )
    monkeypatch.setattr(Notebook, "get", get)
    expected = type(error) if kind in {"domain", "cancel"} else HTTPException
    with pytest.raises(expected) as caught:
        if operation == "create":
            await target.create_notebook(NotebookCreate(name="New"))
        else:
            await target.update_notebook("notebook:one", NotebookUpdate(archived=True))
    if kind in {"http", "domain", "cancel"}:
        assert caught.value is error
    else:
        assert isinstance(caught.value, HTTPException)
        assert caught.value.status_code == (400 if kind == "invalid" else 500)
    save.assert_awaited_once()
    query.assert_not_awaited()
    if operation == "create":
        get.assert_not_awaited()
    else:
        get.assert_awaited_once_with("notebook:one")


@pytest.mark.parametrize("kind", ["missing", "cancel"])
async def test_update_lookup_failure_never_saves(
    monkeypatch: pytest.MonkeyPatch, query: AsyncMock, kind: str
) -> None:
    error = NotFoundError("Missing") if kind == "missing" else asyncio.CancelledError()
    get = AsyncMock(side_effect=error)
    save = AsyncMock()
    monkeypatch.setattr(Notebook, "get", get)
    monkeypatch.setattr(Notebook, "save", save)
    with pytest.raises(
        HTTPException if kind == "missing" else asyncio.CancelledError
    ) as caught:
        await target.update_notebook("notebook:missing", NotebookUpdate(name="New"))
    if kind == "missing":
        assert isinstance(caught.value, HTTPException)
        assert caught.value.status_code == 404
    else:
        assert caught.value is error
    save.assert_not_awaited()
    query.assert_not_awaited()


async def test_archive_ack_precedes_refresh_and_response_uses_persisted_projection(
    monkeypatch: pytest.MonkeyPatch, query: AsyncMock
) -> None:
    item = Notebook(id="notebook:one", name="Unchanged", description="Keep")
    monkeypatch.setattr(Notebook, "get", AsyncMock(return_value=item))
    events: list[str] = []

    async def save(current: Notebook) -> None:
        assert current is item
        assert current.archived is True
        assert (current.name, current.description) == ("Unchanged", "Keep")
        events.append("saved")

    async def read(sql: str, params: dict[str, object]) -> list[dict[str, object]]:
        assert events == ["saved"]
        assert str(params["notebook_id"]) == "notebook:one"
        assert "FROM $notebook_id" in sql
        return [
            {
                "id": "notebook:one",
                "name": "Persisted title",
                "archived": True,
                "source_count": 9,
                "note_count": 4,
            }
        ]

    monkeypatch.setattr(Notebook, "save", save)
    query.side_effect = read
    result = await target.update_notebook("notebook:one", NotebookUpdate(archived=True))
    assert (result.name, result.archived, result.source_count, result.note_count) == (
        "Persisted title",
        True,
        9,
        4,
    )
    query.assert_awaited_once()


@pytest.mark.parametrize("operation", ["list", "detail", "recent"])
@pytest.mark.parametrize("kind", ["http", "unknown"])
async def test_navigation_query_failure_preserves_http_or_returns_server_failure(
    query: AsyncMock, operation: str, kind: str
) -> None:
    error = (
        HTTPException(status_code=503, detail="Synthetic unavailable")
        if kind == "http"
        else RuntimeError("Synthetic private failure")
    )
    query.side_effect = error
    messages: list[str] = []
    sink = logger.add(
        messages.append, format="{message}", backtrace=False, diagnose=False
    )
    try:
        with pytest.raises(HTTPException) as caught:
            if operation == "list":
                await target.get_notebooks(archived=None, order_by="name asc")
            elif operation == "detail":
                await target.get_notebook("notebook:one")
            else:
                await target.get_recently_viewed(limit=3)
    finally:
        logger.remove(sink)
    if kind == "http":
        assert caught.value is error
    else:
        assert caught.value.status_code == 500
        assert (
            caught.value.detail
            == {
                "list": "Error fetching notebooks",
                "detail": "Error fetching notebook",
                "recent": "Error fetching recently viewed items",
            }[operation]
        )
        assert f"operation=notebook_{operation}_read" in "".join(messages)
        assert "Synthetic private failure" not in "".join(messages)
        assert "notebook:one" not in "".join(messages)
    query.assert_awaited_once()


async def test_delete_preview_counts_shared_sources_without_mutation(
    monkeypatch: pytest.MonkeyPatch, query: AsyncMock
) -> None:
    notebook = Notebook(id="notebook:course", name="控制原理", description="")
    lookup = AsyncMock(return_value=notebook)
    preview = AsyncMock(
        return_value={
            "note_count": 4,
            "exclusive_source_count": 2,
            "shared_source_count": 3,
        }
    )
    monkeypatch.setattr(Notebook, "get", lookup)
    monkeypatch.setattr(Notebook, "get_delete_preview", preview)
    result = await target.get_notebook_delete_preview("notebook:course")
    assert result.model_dump() == {
        "notebook_id": "notebook:course",
        "notebook_name": "控制原理",
        "note_count": 4,
        "exclusive_source_count": 2,
        "shared_source_count": 3,
    }
    lookup.assert_awaited_once_with("notebook:course")
    preview.assert_awaited_once()
    query.assert_not_awaited()


async def test_delete_preview_sanitizes_an_unexpected_storage_error(
    monkeypatch: pytest.MonkeyPatch, query: AsyncMock
) -> None:
    monkeypatch.setattr(
        Notebook, "get", AsyncMock(side_effect=RuntimeError("internal diagnostic"))
    )
    log_failure = Mock()
    monkeypatch.setattr(target, "log_boundary_failure", log_failure)
    with pytest.raises(HTTPException) as caught:
        await target.get_notebook_delete_preview("notebook:course")
    assert caught.value.status_code == 500
    assert caught.value.detail == "Error fetching notebook deletion preview"
    assert log_failure.call_count == 1
    query.assert_not_awaited()


async def test_linking_an_existing_source_twice_creates_only_one_reference(
    monkeypatch: pytest.MonkeyPatch, query: AsyncMock
) -> None:
    notebook_id, source_id = "notebook:course", "source:lecture"
    monkeypatch.setattr(Notebook, "get", AsyncMock())
    monkeypatch.setattr(target.Source, "get", AsyncMock())
    references: list[tuple[str, str]] = []

    async def relation_query(
        statement: str, params: dict[str, object]
    ) -> list[tuple[str, str]]:
        source, notebook = str(params["source_id"]), str(params["notebook_id"])
        assert (source, notebook) == (source_id, notebook_id)
        if statement.startswith("SELECT"):
            assert "in = $source_id" in statement
            assert "out = $notebook_id" in statement
            return [edge for edge in references if edge == (source, notebook)]
        assert statement == "RELATE $source_id->reference->$notebook_id"
        references.append((source, notebook))
        return []

    query.side_effect = relation_query
    for _ in range(2):
        assert await target.add_source_to_notebook(notebook_id, source_id) == {
            "message": "Source linked to notebook successfully"
        }

    assert references == [(source_id, notebook_id)]
    assert query.await_count == 3


async def test_linking_a_missing_source_does_not_write_a_reference(
    monkeypatch: pytest.MonkeyPatch, query: AsyncMock
) -> None:
    monkeypatch.setattr(Notebook, "get", AsyncMock())
    monkeypatch.setattr(
        target.Source, "get", AsyncMock(side_effect=NotFoundError("Source not found"))
    )
    with pytest.raises(HTTPException) as caught:
        await target.add_source_to_notebook("notebook:course", "source:missing")
    assert caught.value.status_code == 404
    query.assert_not_awaited()


@pytest.mark.parametrize("delete_exclusive", [False, True])
async def test_delete_notebook_passes_the_source_choice_and_returns_persisted_counts(
    monkeypatch: pytest.MonkeyPatch, query: AsyncMock, delete_exclusive: bool
) -> None:
    notebook = Notebook(id="notebook:course", name="控制原理", description="")
    monkeypatch.setattr(Notebook, "get", AsyncMock(return_value=notebook))
    counts = {
        "deleted_notes": 4,
        "deleted_sources": 2 if delete_exclusive else 0,
        "unlinked_sources": 3,
        "deleted_chat_sessions": 1,
    }
    delete = AsyncMock(return_value=counts)
    monkeypatch.setattr(Notebook, "delete", delete)

    result = await target.delete_notebook(
        "notebook:course", delete_exclusive_sources=delete_exclusive
    )

    delete.assert_awaited_once_with(delete_exclusive_sources=delete_exclusive)
    assert result.model_dump() == {"message": "Notebook deleted successfully", **counts}
    query.assert_not_awaited()


async def test_delete_notebook_failure_does_not_expose_internal_details_or_retry(
    monkeypatch: pytest.MonkeyPatch, query: AsyncMock
) -> None:
    notebook = Notebook(id="notebook:course", name="控制原理", description="")
    monkeypatch.setattr(Notebook, "get", AsyncMock(return_value=notebook))
    delete = AsyncMock(side_effect=RuntimeError("internal diagnostic"))
    monkeypatch.setattr(Notebook, "delete", delete)
    logging = Mock()
    monkeypatch.setattr(target, "log_boundary_failure", logging)

    with pytest.raises(HTTPException) as caught:
        await target.delete_notebook("notebook:course", delete_exclusive_sources=False)

    assert caught.value.status_code == 500
    assert caught.value.detail == "Error deleting notebook"
    assert logging.call_count == 1
    delete.assert_awaited_once_with(delete_exclusive_sources=False)
    query.assert_not_awaited()


@pytest.mark.parametrize("operation", ["list", "detail", "update"])
async def test_notebook_endpoints_project_identical_persisted_counts_and_defaults(
    monkeypatch: pytest.MonkeyPatch, query: AsyncMock, operation: str
) -> None:
    notebook = Notebook(id="notebook:course", name="控制原理", description="")
    monkeypatch.setattr(Notebook, "get", AsyncMock(return_value=notebook))
    monkeypatch.setattr(Notebook, "save", AsyncMock())
    row = {"id": "notebook:course", "name": "控制原理", "source_count": 7}
    query.side_effect = [[row], []] if operation == "detail" else [[row]]

    if operation == "list":
        (result,) = await target.get_notebooks(archived=None, order_by="updated desc")
    elif operation == "detail":
        result = await target.get_notebook("notebook:course")
    else:
        result = await target.update_notebook(
            "notebook:course", NotebookUpdate(name="控制原理")
        )

    assert result.model_dump() == {
        "id": "notebook:course",
        "name": "控制原理",
        "description": "",
        "archived": False,
        "created": "",
        "updated": "",
        "source_count": 7,
        "note_count": 0,
    }
