from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from loguru import logger

from api.models import EmbedRequest
from api.routers import embedding

pytestmark = pytest.mark.asyncio


@pytest.fixture
def dependencies(monkeypatch):
    model = AsyncMock(return_value=object())
    submit = AsyncMock(return_value="command:1")
    vectorize = AsyncMock(return_value="command:2")
    submit_note = AsyncMock(return_value="command:3")
    monkeypatch.setattr(embedding.model_manager, "get_embedding_model", model)
    monkeypatch.setattr(embedding.CommandService, "submit_command_job", submit)
    monkeypatch.setattr(
        embedding.Source,
        "get",
        AsyncMock(return_value=SimpleNamespace(vectorize=vectorize)),
    )
    monkeypatch.setattr(
        embedding.Note,
        "get",
        AsyncMock(
            return_value=SimpleNamespace(content="Note", submit_embedding=submit_note)
        ),
    )
    return SimpleNamespace(
        model=model, submit=submit, vectorize=vectorize, submit_note=submit_note
    )


@pytest.mark.parametrize("kind", ["source", "note"])
async def test_explicit_background_submission_carries_the_original_item(
    kind, dependencies
):
    item_id = f"{kind}:sample"
    result = await embedding.embed_content(
        EmbedRequest(item_id=item_id, item_type=kind, async_processing=True)
    )
    dependencies.submit.assert_awaited_once_with(
        "open_notebook", f"embed_{kind}", {f"{kind}_id": item_id}
    )
    assert result.command_id == "command:1"
    assert result.item_id == item_id
    assert result.item_type == kind
    assert result.success


@pytest.mark.parametrize(
    ("kind", "expected"), [("source", "command:2"), ("note", "command:3")]
)
async def test_domain_path_returns_only_the_domain_receipt(
    kind, expected, dependencies
):
    result = await embedding.embed_content(
        EmbedRequest(item_id=f"{kind}:sample", item_type=kind)
    )
    dependencies.submit.assert_not_awaited()
    assert result.command_id == expected
    if kind == "note":
        dependencies.submit_note.assert_awaited_once_with(strict=True)
    else:
        dependencies.vectorize.assert_awaited_once_with()


async def test_nonempty_note_without_receipt_is_not_reported_as_submitted(dependencies):
    dependencies.submit_note.return_value = None
    with pytest.raises(embedding.HTTPException) as exc:
        await embedding.embed_content(
            EmbedRequest(item_id="note:sample", item_type="note")
        )
    assert exc.value.status_code == 500
    assert exc.value.detail == "Failed to submit note embedding job"


async def test_uncertain_ack_remains_uncertain_and_is_not_resubmitted(dependencies):
    unknown = embedding.CommandSubmissionUnknownError()
    dependencies.submit.side_effect = unknown
    with pytest.raises(embedding.CommandSubmissionUnknownError) as exc:
        await embedding.embed_content(
            EmbedRequest(item_id="note:sample", item_type="note", async_processing=True)
        )
    assert exc.value is unknown
    assert (unknown.resource_id, unknown.resource_type) == ("note:sample", "note")
    assert dependencies.submit.await_count == 1


@pytest.mark.parametrize(
    ("background", "operation", "detail"),
    [
        (True, "embedding_queue", "Could not queue embedding."),
        (False, "embedding_submit", "Could not submit embedding."),
    ],
)
async def test_failure_keeps_internal_details_out_of_the_response_and_log(
    background, operation, detail, dependencies
):
    secret = "internal sample diagnostic"
    if background:
        dependencies.submit.side_effect = RuntimeError(secret)
    else:
        dependencies.vectorize.side_effect = RuntimeError(secret)
    logs: list[str] = []
    sink = logger.add(lambda line: logs.append(str(line)))
    try:
        with pytest.raises(embedding.HTTPException) as exc:
            await embedding.embed_content(
                EmbedRequest(
                    item_id="source:sample",
                    item_type="source",
                    async_processing=background,
                )
            )
    finally:
        logger.remove(sink)
    assert exc.value.status_code == 500
    assert exc.value.detail == detail
    assert any(
        f"operation={operation}" in line and "RuntimeError" in line for line in logs
    )
    assert not any(secret in line for line in logs)
