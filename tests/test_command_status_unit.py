"""Job-status contracts at the command and podcast service boundaries."""

from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from api import command_service, podcast_service


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "module,read",
    [
        (command_service, command_service.CommandService.get_command_status),
        (podcast_service, podcast_service.PodcastService.get_job_status),
    ],
)
@pytest.mark.parametrize("scenario", ["missing", "minimal", "complete"])
async def test_read_job_status(monkeypatch, module, read, scenario):
    job_id = "command:synthetic"
    expected: dict[str, object] = {
        "job_id": job_id,
        "status": "unknown",
        "result": None,
        "error_message": None,
        "created": None,
        "updated": None,
        "progress": None,
    }
    status = None
    if scenario == "minimal":
        status = SimpleNamespace(status="running", result=None)
        expected.update(status="running")
    elif scenario == "complete":
        created = datetime(2026, 1, 1, tzinfo=timezone.utc)
        updated = datetime(2026, 1, 2, tzinfo=timezone.utc)
        status = SimpleNamespace(
            status="failed",
            result={"episode": "synthetic"},
            error_message="Synthetic error",
            created=created,
            updated=updated,
            progress=0,
        )
        expected.update(
            status="failed",
            result={"episode": "synthetic"},
            error_message="Synthetic error",
            created="2026-01-01 00:00:00+00:00",
            updated="2026-01-02 00:00:00+00:00",
            progress=0,
        )
    lookup = AsyncMock(return_value=status)
    monkeypatch.setattr(module, "get_command_status", lookup)

    assert await read(job_id) == expected
    lookup.assert_awaited_once_with(job_id)


@pytest.mark.asyncio
async def test_generic_status_preserves_backend_failure_for_global_mapping(monkeypatch):
    failure = RuntimeError("synthetic unavailable command backend")
    lookup = AsyncMock(side_effect=failure)
    monkeypatch.setattr(command_service, "get_command_status", lookup)

    with pytest.raises(RuntimeError) as result:
        await command_service.CommandService.get_command_status("command:synthetic")

    assert result.value is failure
    lookup.assert_awaited_once_with("command:synthetic")
