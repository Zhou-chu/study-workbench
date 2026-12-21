"""Evidence search, original response and note writes without HTTP or storage."""

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from api.routers import evidence as route
from open_notebook.exceptions import InvalidInputError


@pytest.mark.asyncio
async def test_legacy_search_uses_existing_hits_contract(monkeypatch):
    hits = [{"evidence_id": "e_sample", "quote": "原文"}]
    retrieve = AsyncMock(return_value=hits)
    current = Mock(
        side_effect=AssertionError("Legacy search cannot use scoped retrieval")
    )
    monkeypatch.setattr(
        route, "EvidenceService", lambda: SimpleNamespace(retrieve=retrieve)
    )
    monkeypatch.setattr(route, "EvidenceRetrievalService", current)
    value = {"query": "研究材料", "source_version_ids": ["sv_sample"]}
    assert await route.search(route.EvidenceSearchRequest.model_validate(value)) == {
        "hits": hits
    }
    retrieve.assert_awaited_once_with("研究材料", ["sv_sample"])
    current.assert_not_called()


@pytest.mark.asyncio
async def test_scoped_search_has_explicit_retrieval_metadata_separate_from_hits(
    monkeypatch,
):
    hits = [{"evidence_id": "e_sample", "quote": "原文"}]
    metadata = {"mode": "lexical", "partial": False}
    dump = Mock(return_value=metadata)
    retrieve = AsyncMock(return_value=SimpleNamespace(hits=hits, model_dump=dump))
    monkeypatch.setattr(
        route, "EvidenceRetrievalService", lambda: SimpleNamespace(retrieve=retrieve)
    )
    request = route.EvidenceSearchRequest(
        notebook_id="notebook:sample",
        query="原文",
        source_version_ids=["sv_sample"],
        limit=3,
        retrieval_mode="lexical",
    )
    assert await route.search(request) == {"hits": hits, "retrieval": metadata}
    retrieve.assert_awaited_once_with(
        "原文",
        "notebook:sample",
        ["sv_sample"],
        limit=3,
        **request.retrieval_arguments(),
    )
    dump.assert_called_once_with(mode="json", exclude={"hits"})


@pytest.mark.asyncio
async def test_empty_notebook_refuses_retrieval_before_constructing_services(
    monkeypatch,
):
    services = Mock(side_effect=AssertionError("No service should be constructed"))
    monkeypatch.setattr(route, "EvidenceService", services)
    monkeypatch.setattr(route, "EvidenceRetrievalService", services)
    with pytest.raises(InvalidInputError, match="RETRIEVAL_NOTEBOOK_REQUIRED"):
        await route.search(route.EvidenceSearchRequest(notebook_id=" ", query="原文"))
    services.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("mime", ["application/pdf", "text/markdown", "image/png"])
async def test_original_response_uses_saved_title_and_format_without_reading_bytes(
    monkeypatch, mime
):
    path = Path("/synthetic-never-opened/original")
    title = "课程材料.pdf" if mime == "application/pdf" else "课程材料.md"
    version = AsyncMock(return_value={"mime_type": mime, "source_title": title})
    resolve = AsyncMock(return_value=path)
    monkeypatch.setattr(
        route,
        "EvidenceService",
        lambda: SimpleNamespace(version=version, resolve_file=resolve),
    )
    if mime == "image/png":
        with pytest.raises(InvalidInputError, match="unsupported original MIME"):
            await route.download("sv_sample")
        resolve.assert_not_awaited()
    else:
        download = await route.download("sv_sample")
        assert download.path == path
        assert download.media_type == mime
        assert download.filename == title
        assert download.headers["content-disposition"].startswith("inline;")
        assert download.headers["cache-control"] == "no-store"
        resolve.assert_awaited_once_with("sv_sample")
    version.assert_awaited_once_with("sv_sample")


@pytest.mark.asyncio
async def test_note_create_and_edit_keep_exact_scope_and_expected_revision(monkeypatch):
    payload = {
        "title": "复习卡片",
        "content": "控制系统",
        "citations": [],
        "scope_snapshot": {"source_version_ids": ["sv_sample"]},
    }
    notebook = AsyncMock()
    save_note = AsyncMock(side_effect=[{"revision": 1}, {"revision": 2}])
    monkeypatch.setattr(route, "Notebook", SimpleNamespace(get=notebook))
    monkeypatch.setattr(
        route, "PersonalService", lambda: SimpleNamespace(save_note=save_note)
    )
    created = route.NoteCreateRequest.model_validate(payload)
    edited = route.NoteUpdateRequest.model_validate(payload | {"expected_revision": 1})
    assert await route.create_note("notebook:sample", created) == {"revision": 1}
    assert await route.update_note("notebook:sample", "note:sample", edited) == {
        "revision": 2
    }
    assert [item.args for item in notebook.await_args_list] == [
        ("notebook:sample",),
        ("notebook:sample",),
    ]
    assert [item.args for item in save_note.await_args_list] == [
        ("notebook:sample", payload),
        ("notebook:sample", payload | {"expected_revision": 1}, "note:sample"),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "mode,required", [("multiclient", True), ("legacy_single_web", False)]
)
async def test_note_capability_only_requires_revision_in_multiclient_mode(
    monkeypatch, mode, required
):
    monkeypatch.setenv("STUDY_WORKBENCH_NOTE_WRITE_MODE", mode)
    receipt = await route.note_capabilities()
    assert receipt.conditional_writes is True
    assert receipt.expected_revision_required is required
