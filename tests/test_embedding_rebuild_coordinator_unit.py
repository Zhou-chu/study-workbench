"""Rebuild coordinator with synthetic query, model-lookup and queue boundaries."""

from unittest.mock import AsyncMock, call

import pytest

from commands import embedding_commands as rebuild


@pytest.fixture
def boundaries(monkeypatch):
    model = AsyncMock(return_value="synthetic-embedding-model")
    query = AsyncMock()
    submit = AsyncMock()
    monkeypatch.setattr(rebuild.model_manager, "get_embedding_model", model)
    monkeypatch.setattr(rebuild, "repo_query", query)
    monkeypatch.setattr(rebuild, "submit_command", submit)
    return model, query, submit


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["existing", "all"])
async def test_rebuild_dispatches_each_kind_and_keeps_submitting_after_failure(
    mode, boundaries
):
    _, query, submit = boundaries
    sources = ["source:one", "source:two"]
    content_rows = [{"id": row} for row in sources]
    source_rows = sources if mode == "existing" else content_rows
    query.side_effect = [
        source_rows,
        [{"id": "note:one"}],
        [{"id": "source_insight:one"}],
    ]
    submit.side_effect = [RuntimeError("synthetic queue failure"), None, None, None]

    result = await rebuild.rebuild_embeddings_command(
        rebuild.RebuildEmbeddingsInput(mode=mode)
    )

    assert result.success
    assert (result.total_items, result.jobs_submitted, result.failed_submissions) == (
        4,
        3,
        1,
    )
    assert (
        result.sources_submitted,
        result.notes_submitted,
        result.insights_submitted,
    ) == (
        1,
        1,
        1,
    )
    assert submit.await_args_list == [
        call("open_notebook", "embed_source", {"source_id": "source:one"}),
        call("open_notebook", "embed_source", {"source_id": "source:two"}),
        call("open_notebook", "embed_note", {"note_id": "note:one"}),
        call("open_notebook", "embed_insight", {"insight_id": "source_insight:one"}),
    ]
    queries = [str(item.args[0]) for item in query.await_args_list]
    if mode == "existing":
        assert "FROM source_embedding" in queries[0]
        assert all("array::len(embedding) > 0" in sql for sql in queries)
    else:
        assert "string::trim(full_text)" in queries[0]
        assert all("string::trim(content)" in sql for sql in queries[1:])


@pytest.mark.asyncio
async def test_rebuild_with_empty_selection_only_queries_enabled_kind(boundaries):
    _, query, submit = boundaries
    query.return_value = []

    result = await rebuild.rebuild_embeddings_command(
        rebuild.RebuildEmbeddingsInput(
            mode="existing", include_notes=False, include_insights=False
        )
    )

    assert result.success
    assert (result.total_items, result.jobs_submitted, result.failed_submissions) == (
        0,
        0,
        0,
    )
    query.assert_awaited_once()
    assert "FROM source_embedding" in query.await_args.args[0]
    submit.assert_not_awaited()


@pytest.mark.asyncio
async def test_rebuild_without_model_does_not_read_or_enqueue_items(boundaries):
    model, query, submit = boundaries
    model.return_value = None

    result = await rebuild.rebuild_embeddings_command(
        rebuild.RebuildEmbeddingsInput(mode="all")
    )

    assert not result.success
    assert "No embedding model configured" in result.error_message
    assert (result.total_items, result.jobs_submitted, result.failed_submissions) == (
        0,
        0,
        0,
    )
    query.assert_not_awaited()
    submit.assert_not_awaited()


@pytest.mark.asyncio
async def test_rebuild_that_cannot_enqueue_any_selected_item_reports_failure(
    boundaries,
):
    _, query, submit = boundaries
    query.side_effect = [
        [{"id": "source:one"}],
        [{"id": "note:one"}],
        [{"id": "source_insight:one"}],
    ]
    submit.side_effect = RuntimeError("synthetic queue unavailable")

    result = await rebuild.rebuild_embeddings_command(
        rebuild.RebuildEmbeddingsInput(mode="all")
    )

    assert not result.success
    assert (result.total_items, result.jobs_submitted, result.failed_submissions) == (
        3,
        0,
        3,
    )
    assert result.error_message == "Could not queue any embedding jobs."
    assert submit.await_count == 3
