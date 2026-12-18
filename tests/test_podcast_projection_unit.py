"""Isolated podcast metadata projection with no persistence or HTTP."""

from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from api.routers import podcasts


def episode(**overrides):
    return SimpleNamespace(
        **(
            {
                "id": "podcast_episode:one",
                "name": "Synthetic episode",
                "episode_profile": None,
                "speaker_profile": None,
                "briefing": "A short briefing",
                "audio_file": None,
                "transcript": None,
                "outline": None,
                "created": None,
            }
            | overrides
        )
    )


def test_projection_enriches_a_copy_and_keeps_deleted_model_fallback():
    item = episode(
        episode_profile={
            "outline_llm": "model:current",
            "transcript_llm": "model:deleted",
            "transcript_model_name": "Historical transcript model",
        },
        speaker_profile={"voice_model": "model:voice"},
        created=datetime(2026, 1, 1, tzinfo=timezone.utc),
        audio_file="episodes/example/audio.mp3",
        outline={"title": "Example"},
        transcript={"parts": []},
    )
    before = dict(item.episode_profile)
    view = podcasts._project_episode(
        item,
        models_by_id={
            "model:current": {"provider": "local", "name": "Outline"},
            "model:voice": {"provider": "local", "name": "Voice"},
        },
        audio_url="/api/podcasts/one/audio",
        job_status="completed",
        error_message=None,
    )
    assert view.episode_profile == before | {
        "outline_model_provider": "local",
        "outline_model_name": "Outline",
    }
    assert view.speaker_profile["voice_model_name"] == "Voice"
    assert item.episode_profile == before
    assert item.speaker_profile == {"voice_model": "model:voice"}
    assert view.created == "2026-01-01 00:00:00+00:00"
    assert (view.audio_url, view.audio_file, view.transcript, view.outline) == (
        "/api/podcasts/one/audio",
        item.audio_file,
        item.transcript,
        item.outline,
    )


def test_legacy_episode_without_profiles_keeps_failure_state():
    view = podcasts._project_episode(
        episode(),
        models_by_id={},
        audio_url=None,
        job_status="failed",
        error_message="Generation did not finish",
    )
    assert (view.episode_profile, view.speaker_profile, view.created) == ({}, {}, None)
    assert view.audio_url is None
    assert (view.job_status, view.error_message) == (
        "failed",
        "Generation did not finish",
    )


@pytest.mark.asyncio
async def test_overlapping_profile_references_are_batched_and_fail_open(monkeypatch):
    items = [
        episode(
            episode_profile={"outline_llm": "model:z", "transcript_llm": "model:z"},
            speaker_profile={"voice_model": "model:a"},
        ),
        episode(episode_profile={"transcript_llm": "model:a"}),
        episode(),
    ]
    models = {"model:a": {"provider": "local", "name": "Example"}}
    failure = RuntimeError("lookup unavailable")
    fetch = AsyncMock(side_effect=[models, failure])
    report = Mock()
    monkeypatch.setattr(podcasts.Model, "get_display_info_for_ids", fetch)
    monkeypatch.setattr(podcasts, "log_boundary_failure", report)
    assert await podcasts._resolve_snapshot_models(items) == models
    assert await podcasts._resolve_snapshot_models(items) == {}
    assert [call.args for call in fetch.await_args_list] == [
        (["model:a", "model:z"],),
        (["model:a", "model:z"],),
    ]
    report.assert_called_once_with("podcast_snapshot_models", failure, level="WARNING")
