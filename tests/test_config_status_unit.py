"""Runtime settings decisions with a fake clock, repository and release lookup."""

import asyncio
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from starlette.requests import Request

from api.routers import config as subject


@pytest.fixture
def clock(monkeypatch):
    state = SimpleNamespace(now=100.0)
    monkeypatch.setattr(subject, "time", SimpleNamespace(time=lambda: state.now))
    monkeypatch.setattr(
        subject,
        "_version_cache",
        {
            "latest_version": None,
            "has_update": False,
            "timestamp": 0,
            "check_failed": False,
        },
    )
    return state


@pytest.mark.asyncio
async def test_release_cache_refreshes_at_the_ttl_boundary(monkeypatch, clock):
    fetch = AsyncMock(side_effect=["2.0", "1.0"])
    monkeypatch.setattr(subject, "get_version_from_github_async", fetch)
    assert await subject.get_latest_version_cached("1.0") == ("2.0", True)
    clock.now += subject.VERSION_CACHE_TTL - 1
    assert await subject.get_latest_version_cached("1.0") == ("2.0", True)
    fetch.assert_awaited_once()
    clock.now += 1
    assert await subject.get_latest_version_cached("1.0") == ("1.0", False)
    assert fetch.await_count == 2


@pytest.mark.asyncio
async def test_release_lookup_failure_is_cached_then_recovers(monkeypatch, clock):
    fetch = AsyncMock(side_effect=[OSError("unavailable"), "1.2"])
    monkeypatch.setattr(subject, "get_version_from_github_async", fetch)
    assert await subject.get_latest_version_cached("1.0") == (None, False)
    assert await subject.get_latest_version_cached("1.0") == (None, False)
    fetch.assert_awaited_once()
    clock.now += subject.VERSION_CACHE_TTL
    assert await subject.get_latest_version_cached("1.0") == ("1.2", True)
    assert fetch.await_count == 2


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "query_result,expected",
    [
        ([{"result": 1}], {"status": "online"}),
        ([], {"status": "offline", "error": "Empty result"}),
    ],
)
async def test_database_health_distinguishes_empty_and_nonempty_query(
    monkeypatch, query_result, expected
):
    query = AsyncMock(return_value=query_result)
    monkeypatch.setattr(subject, "repo_query", query)
    assert await subject.check_database_health() == expected
    query.assert_awaited_once_with("RETURN 1")


@pytest.mark.asyncio
async def test_config_keeps_local_version_and_db_status_if_update_lookup_fails(
    monkeypatch,
):
    monkeypatch.setattr(subject, "get_version", lambda: "1.0")
    monkeypatch.setattr(
        subject,
        "get_latest_version_cached",
        AsyncMock(side_effect=OSError("unavailable")),
    )
    monkeypatch.setattr(subject, "repo_query", AsyncMock(return_value=[]))
    request = Request({"type": "http"})
    assert await subject.get_config(request) == {
        "version": "1.0",
        "latestVersion": None,
        "hasUpdate": False,
        "dbStatus": "offline",
    }


@pytest.mark.parametrize(
    "document,expected",
    [
        (b'[project]\nversion = "1.2"\n', "1.2"),
        (b"[project]\n", "unknown"),
        (b"[invalid", "unknown"),
    ],
)
def test_current_version_reads_local_metadata_without_network(
    monkeypatch, document, expected
):
    def open_project(path, mode):
        assert path.name == "pyproject.toml"
        assert mode == "rb"
        return BytesIO(document)

    monkeypatch.setattr(subject, "open", open_project, raising=False)
    assert subject.get_version() == expected


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure", [asyncio.TimeoutError(), ConnectionError("synthetic offline storage")]
)
async def test_config_stays_available_when_the_database_check_fails(
    monkeypatch, clock, failure
):
    monkeypatch.setattr(subject, "get_version", lambda: "1.0")
    monkeypatch.setattr(
        subject, "get_version_from_github_async", AsyncMock(return_value="1.2")
    )
    monkeypatch.setattr(subject, "repo_query", AsyncMock(side_effect=failure))
    assert await subject.get_config(Request({"type": "http"})) == {
        "version": "1.0",
        "latestVersion": "1.2",
        "hasUpdate": True,
        "dbStatus": "offline",
    }


@pytest.mark.asyncio
async def test_config_reports_online_without_inventing_an_update(monkeypatch, clock):
    monkeypatch.setattr(subject, "get_version", lambda: "1.0")
    monkeypatch.setattr(
        subject, "get_version_from_github_async", AsyncMock(return_value="1.0")
    )
    monkeypatch.setattr(subject, "repo_query", AsyncMock(return_value=[{"result": 1}]))
    assert await subject.get_config(Request({"type": "http"})) == {
        "version": "1.0",
        "latestVersion": "1.0",
        "hasUpdate": False,
        "dbStatus": "online",
    }
