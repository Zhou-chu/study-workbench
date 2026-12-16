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
