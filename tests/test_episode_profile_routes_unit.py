"""Direct episode profile routes with mocked persistence and speaker lookup."""

from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from api.routers import episode_profiles as routes
from open_notebook.exceptions import InvalidInputError
from open_notebook.podcasts.models import EpisodeProfile, SpeakerProfile

FIELDS = {
    "name": "Exam review",
    "default_briefing": "Discuss the lecture",
    "speaker_config": "Host",
}


@pytest.mark.parametrize("num_segments", [0, 2, 21, 1000])
def test_write_input_rejects_out_of_range_segments(num_segments):
    with pytest.raises(ValidationError) as exc:
        routes.EpisodeProfileCreate(**{**FIELDS, "num_segments": num_segments})
    assert exc.value.errors()[0]["loc"] == ("num_segments",)


@pytest.fixture
def model(monkeypatch):
    profile = EpisodeProfile(
        id="episode_profile:existing",
        name="Existing",
        default_briefing="Existing briefing",
        speaker_config="speaker_profile:missing",
        num_segments=12,
        outline_llm="model:outline",
        transcript_llm="model:transcript",
    )
    for method in ("get", "get_by_name"):
        monkeypatch.setattr(EpisodeProfile, method, AsyncMock(return_value=profile))
    for method in ("save", "delete"):
        monkeypatch.setattr(EpisodeProfile, method, AsyncMock())
    monkeypatch.setattr(
        SpeakerProfile,
        "resolve",
        AsyncMock(
            side_effect=lambda value: (
                SimpleNamespace(id="speaker_profile:host", name="Host")
                if value in ("Host", "speaker_profile:host")
                else None
            )
        ),
    )
    return profile


@pytest.mark.asyncio
@pytest.mark.parametrize("segments", [3, 20])
async def test_episode_create_and_update_accept_both_bounds(model, segments):
    data = routes.EpisodeProfileCreate(**{**FIELDS, "num_segments": segments})
    created = await routes.create_episode_profile(data)
    updated = await routes.update_episode_profile(model.id, data)
    for response in (created, updated):
        assert response.num_segments == segments
        assert response.speaker_config == "speaker_profile:host"
        assert response.speaker_config_name == "Host"
    assert updated.outline_llm == "model:outline"
    assert cast(AsyncMock, EpisodeProfile.save).await_count == 2


@pytest.mark.asyncio
async def test_update_omitting_segments_preserves_configuration(model):
    result = await routes.update_episode_profile(
        model.id, routes.EpisodeProfileCreate(**FIELDS)
    )
    assert result.num_segments == 12
    assert result.transcript_llm == "model:transcript"


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ["create", "update"])
async def test_unknown_speaker_is_rejected_before_save_or_mutation(model, route):
    data = routes.EpisodeProfileCreate(**{**FIELDS, "speaker_config": "Unknown"})
    with pytest.raises(InvalidInputError):
        if route == "create":
            await routes.create_episode_profile(data)
        else:
            await routes.update_episode_profile(model.id, data)
    cast(AsyncMock, EpisodeProfile.save).assert_not_awaited()
    assert model.name == "Existing"


@pytest.mark.asyncio
async def test_list_resolves_known_speaker_and_keeps_orphan_visible(model, monkeypatch):
    other = model.model_copy(
        update={"id": "episode_profile:other", "speaker_config": "speaker_profile:host"}
    )
    monkeypatch.setattr(
        EpisodeProfile, "get_all", AsyncMock(return_value=[model, other])
    )
    monkeypatch.setattr(
        SpeakerProfile,
        "get_all",
        AsyncMock(
            return_value=[SimpleNamespace(id="speaker_profile:host", name="Host")]
        ),
    )
    orphan, configured = await routes.list_episode_profiles()
    assert orphan.description == ""
    assert orphan.speaker_config_name is None
    assert configured.speaker_config_name == "Host"
    cast(AsyncMock, SpeakerProfile.resolve).assert_not_awaited()


@pytest.mark.asyncio
async def test_duplicate_preserves_models_and_orphan_without_mutating_original(model):
    result = await routes.duplicate_episode_profile(model.id)
    assert result.name == "Existing - Copy"
    assert result.num_segments == 12
    assert result.speaker_config_name is None
    assert result.outline_llm == model.outline_llm
    assert result.transcript_llm == model.transcript_llm
    assert model.name == "Existing"
    cast(AsyncMock, EpisodeProfile.save).assert_awaited_once()


@pytest.mark.asyncio
async def test_delete_awaits_persistence(model):
    assert await routes.delete_episode_profile(model.id) == {
        "message": "Episode profile deleted successfully"
    }
    cast(AsyncMock, EpisodeProfile.delete).assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "route",
    ["get_episode_profile", "delete_episode_profile", "duplicate_episode_profile"],
)
async def test_missing_episode_profile_preserves_not_found(model, monkeypatch, route):
    for method in ("get", "get_by_name"):
        monkeypatch.setattr(EpisodeProfile, method, AsyncMock(return_value=None))
    with pytest.raises(HTTPException) as exc:
        await getattr(routes, route)(model.id)
    assert exc.value.status_code == 404
    cast(AsyncMock, EpisodeProfile.save).assert_not_awaited()
    cast(AsyncMock, EpisodeProfile.delete).assert_not_awaited()
