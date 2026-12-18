"""Podcast submission policy with all storage and queue operations replaced."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from api import podcast_service as service
from open_notebook.exceptions import CommandSubmissionUnknownError, NotFoundError


@pytest.fixture
def dependencies(monkeypatch):
    load_context = AsyncMock(return_value="## Source: Notes\n\nActual notebook text.")
    load_notebook = AsyncMock(return_value=SimpleNamespace(get_context=load_context))
    submit = AsyncMock(return_value="command:podcast")
    monkeypatch.setattr(service.Notebook, "get", load_notebook)
    monkeypatch.setattr(service, "submit_command", submit)
    monkeypatch.setattr(
        service.EpisodeProfile, "get_by_name", AsyncMock(return_value=object())
    )
    monkeypatch.setattr(
        service.SpeakerProfile,
        "resolve",
        AsyncMock(return_value=SimpleNamespace(id="speaker_profile:one")),
    )
    return load_notebook, load_context, submit


async def submit_podcast(**input_values):
    return await service.PodcastService.submit_generation_job(
        "Episode", "Speakers", "Example", **input_values
    )


@pytest.mark.asyncio
async def test_explicit_content_takes_precedence_and_is_not_rewritten(dependencies):
    load_notebook, _, submit = dependencies
    assert await submit_podcast(
        notebook_id="notebook:one", content="  Exact text  "
    ) == ("command:podcast")
    load_notebook.assert_not_awaited()
    assert submit.await_args.args[2]["content"] == "  Exact text  "


@pytest.mark.asyncio
async def test_blank_explicit_content_uses_actual_notebook_context(dependencies):
    load_notebook, load_context, submit = dependencies
    assert (
        await submit_podcast(notebook_id="notebook:one", content="  ")
        == "command:podcast"
    )
    load_notebook.assert_awaited_once_with("notebook:one")
    load_context.assert_awaited_once()
    assert submit.await_args.args[2]["content"] == load_context.return_value


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "stage,error,status",
    [
        ("lookup", NotFoundError("missing"), 404),
        ("lookup", RuntimeError("unavailable"), 503),
        ("context", RuntimeError("unavailable"), 503),
        ("empty", None, 422),
    ],
)
async def test_unavailable_or_empty_notebook_never_enqueues(
    dependencies, stage, error, status
):
    load_notebook, load_context, submit = dependencies
    if stage == "lookup":
        load_notebook.side_effect = error
    elif stage == "context":
        load_context.side_effect = error
    else:
        load_context.return_value = " \n "
    with pytest.raises(HTTPException) as failure:
        await submit_podcast(notebook_id="notebook:one")
    assert failure.value.status_code == status
    submit.assert_not_awaited()


@pytest.mark.asyncio
async def test_uncertain_dispatch_is_not_replayed(dependencies):
    _, _, submit = dependencies
    unknown = CommandSubmissionUnknownError(command_id="command:podcast")
    submit.side_effect = unknown
    with pytest.raises(CommandSubmissionUnknownError) as failure:
        await submit_podcast(content="Actual text")
    assert failure.value is unknown
    submit.assert_awaited_once()


@pytest.mark.asyncio
async def test_missing_text_and_notebook_reports_what_is_needed(dependencies):
    load_notebook, _, submit = dependencies
    with pytest.raises(HTTPException) as failure:
        await submit_podcast(content=" ")
    assert failure.value.status_code == 422
    load_notebook.assert_not_awaited()
    submit.assert_not_awaited()
