"""Empty podcast values are rejected before resolving any file."""

from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from loguru import logger

from api.routers import podcasts
from open_notebook.podcasts.audio_paths import resolve_contained_audio_path


class TestResolveContainedAudioPath:
    def test_empty_and_none_are_rejected(self):
        assert resolve_contained_audio_path(None) is None
        assert resolve_contained_audio_path("") is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("route", "service", "args", "status", "detail", "operation"),
    [
        (
            "get_podcast_job_status",
            "get_job_status",
            ("command:sample",),
            500,
            "Failed to fetch job status",
            "podcast_job_status",
        ),
        (
            "list_podcast_episodes",
            "list_episodes",
            (),
            500,
            "Failed to list podcast episodes",
            "podcast_episode_list",
        ),
        (
            "get_podcast_episode",
            "get_episode",
            ("podcast_episode:sample",),
            404,
            "Episode not found",
            "podcast_episode_get",
        ),
        (
            "stream_podcast_episode_audio",
            "get_episode",
            ("podcast_episode:sample",),
            404,
            "Episode not found",
            "podcast_episode_audio",
        ),
    ],
)
async def test_podcast_read_errors_preserve_response_without_logging_backend_text(
    monkeypatch, route, service, args, status, detail, operation
):
    sample = "synthetic private backend detail"
    get = AsyncMock(side_effect=RuntimeError(sample))
    messages = []
    sink = logger.add(lambda entry: messages.append(str(entry)), format="{message}")
    monkeypatch.setattr(podcasts.PodcastService, service, get)
    try:
        with pytest.raises(HTTPException) as caught:
            await getattr(podcasts, route)(*args)
    finally:
        logger.remove(sink)
    assert (caught.value.status_code, caught.value.detail) == (status, detail)
    assert messages == [
        f"Boundary operation failed: operation={operation} exception_type=RuntimeError\n"
    ]
    get.assert_awaited_once_with(*args)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("route", "service", "args", "detail", "operation"),
    [
        (
            "generate_podcast",
            "submit_generation_job",
            (
                podcasts.PodcastGenerationRequest(
                    episode_profile="sample",
                    speaker_profile="sample",
                    episode_name="sample",
                    content="synthetic content",
                ),
            ),
            "Failed to generate podcast",
            "podcast_generate",
        ),
        (
            "retry_podcast_episode",
            "get_episode",
            ("podcast_episode:sample",),
            "Failed to retry episode",
            "podcast_episode_retry",
        ),
        (
            "delete_podcast_episode",
            "get_episode",
            ("podcast_episode:sample",),
            "Failed to delete episode",
            "podcast_episode_delete",
        ),
    ],
)
async def test_podcast_write_boundary_keeps_public_error_and_never_repeats(
    monkeypatch, route, service, args, detail, operation
):
    handler = AsyncMock(side_effect=RuntimeError("synthetic private backend detail"))
    messages = []
    sink = logger.add(lambda entry: messages.append(str(entry)), format="{message}")
    monkeypatch.setattr(podcasts.PodcastService, service, handler)
    try:
        with pytest.raises(HTTPException) as caught:
            await getattr(podcasts, route)(*args)
    finally:
        logger.remove(sink)
    assert (caught.value.status_code, caught.value.detail) == (500, detail)
    assert messages == [
        f"Boundary operation failed: operation={operation} exception_type=RuntimeError\n"
    ]
    handler.assert_awaited_once()


@pytest.mark.asyncio
async def test_podcast_list_retains_episode_when_optional_lookups_fail(monkeypatch):
    episode = podcasts.PodcastEpisode.model_construct(
        id="podcast_episode:sample",
        name="Sample",
        command="command:sample",
        episode_profile={},
        speaker_profile={},
        briefing="Synthetic",
        content="Synthetic content",
    )
    monkeypatch.setattr(
        podcasts.PodcastService, "list_episodes", AsyncMock(return_value=[episode])
    )
    for owner, method in (
        (podcasts.PodcastEpisode, "get_job_details_for_commands"),
        (podcasts.Model, "get_display_info_for_ids"),
    ):
        monkeypatch.setattr(
            owner,
            method,
            AsyncMock(side_effect=RuntimeError("synthetic private detail")),
        )
    messages = []
    sink = logger.add(lambda entry: messages.append(str(entry)), format="{message}")
    try:
        result = await podcasts.list_podcast_episodes()
    finally:
        logger.remove(sink)
    assert [(item.id, item.job_status, item.error_message) for item in result] == [
        ("podcast_episode:sample", "unknown", None)
    ]
    assert messages == [
        f"Boundary operation failed: operation={operation} exception_type=RuntimeError\n"
        for operation in ("podcast_job_status_batch", "podcast_snapshot_models")
    ]
