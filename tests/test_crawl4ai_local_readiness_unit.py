"""Optional web extractor readiness with isolated package and cache probes."""

import sys
from types import ModuleType

import pytest

from open_notebook.utils import runtime_capabilities as cap


def test_not_ready_when_package_missing(monkeypatch):
    monkeypatch.setattr(cap.importlib.util, "find_spec", lambda name: None)
    assert cap.crawl4ai_local_ready() is False


@pytest.mark.parametrize(
    ("cache_exists", "cache_entries", "ready"),
    [
        (False, [], False),
        (True, [], False),
        (True, ["firefox-123"], False),
        (True, ["chromium-123"], True),
        (True, OSError("Cache unavailable"), False),
    ],
)
def test_local_package_requires_a_readable_chromium_cache(
    monkeypatch, cache_exists, cache_entries, ready
):
    monkeypatch.setattr(cap.importlib.util, "find_spec", lambda name: object())
    cache = "/synthetic/browser-cache"
    monkeypatch.setenv("PLAYWRIGHT_BROWSERS_PATH", cache)
    original_isdir, original_listdir = cap.os.path.isdir, cap.os.listdir

    def isdir(path):
        return cache_exists if path == cache else original_isdir(path)

    looked_up = []

    def listdir(path):
        if path != cache:
            return original_listdir(path)
        looked_up.append(path)
        if isinstance(cache_entries, OSError):
            raise cache_entries
        return cache_entries

    monkeypatch.setattr(cap.os.path, "isdir", isdir)
    monkeypatch.setattr(cap.os, "listdir", listdir)
    assert cap.crawl4ai_local_ready() is ready
    assert looked_up == ([cache] if cache_exists else [])


@pytest.mark.parametrize(
    ("local", "remote", "expected"),
    [
        (True, False, None),
        (False, True, None),
        (False, False, "OPEN_NOTEBOOK_ENABLE_CRAWL4AI"),
    ],
)
def test_import_engine_available_from_local_or_remote_runtime(
    monkeypatch, local, remote, expected
):
    monkeypatch.setattr(cap, "crawl4ai_local_ready", lambda: local)
    monkeypatch.setattr(cap, "crawl4ai_remote_configured", lambda: remote)

    assert cap.engine_runtime_missing(" Crawl4AI ") == expected
    assert cap.engine_runtime_missing("simple") is None


@pytest.mark.parametrize("available", [False, True])
def test_docling_uses_the_extractor_report_before_its_package_spec(
    monkeypatch, available
):
    extraction = ModuleType("content_core.extraction")
    extraction.__dict__["DOCLING_AVAILABLE"] = available
    monkeypatch.setitem(sys.modules, extraction.__name__, extraction)
    monkeypatch.setattr(cap.importlib.util, "find_spec", lambda name: object())
    assert cap.docling_available() is available
    assert cap.engine_runtime_missing("docling") == (
        None if available else "OPEN_NOTEBOOK_ENABLE_DOCLING"
    )


@pytest.mark.parametrize("configured", [False, True])
def test_remote_extractor_falls_back_to_env_when_optional_config_is_missing(
    monkeypatch, configured
):
    monkeypatch.setitem(sys.modules, "content_core.config", None)
    monkeypatch.setenv(
        "CRAWL4AI_API_URL", "https://extractor.example.invalid" if configured else ""
    )
    assert cap.crawl4ai_remote_configured() is configured
