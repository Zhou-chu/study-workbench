"""Direct Ask admission and progress stream decisions with I/O seams replaced."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from api.routers import evidence as route
from open_notebook.exceptions import InvalidInputError


@pytest.fixture
def admission(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    job = {"job_id": "job_sample", "turn_id": "turn_sample", "state": "queued"}
    notebook = AsyncMock()
    personal = SimpleNamespace(
        turn_receipt=AsyncMock(return_value=None),
        submit_turn=AsyncMock(return_value=job),
    )
    local_version = AsyncMock(return_value={"notebook_id": "notebook:sample"})
    capture_scope = AsyncMock()
    resolve_profile = Mock()
    disclosure = Mock()
    monkeypatch.setattr(route, "Notebook", SimpleNamespace(get=notebook))
    monkeypatch.setattr(route, "PersonalService", lambda: personal)
    monkeypatch.setattr(
        route, "EvidenceService", lambda: SimpleNamespace(_version=local_version)
    )
    monkeypatch.setattr(
        route,
        "EvidenceRetrievalService",
        lambda: SimpleNamespace(
            repository=SimpleNamespace(capture_scope=capture_scope),
            embeddings=SimpleNamespace(resolve_profile=resolve_profile),
            _disclosure=disclosure,
        ),
    )
    return SimpleNamespace(
        job=job,
        notebook=notebook,
        personal=personal,
        local_version=local_version,
        capture_scope=capture_scope,
        resolve_profile=resolve_profile,
        disclosure=disclosure,
    )


def ask(**overrides):
    return route.TurnRequest.model_validate(
        {
            "notebook_id": "notebook:sample",
            "engine": "independent",
            "message": "请总结资料。",
            "source_version_ids": ["sv_sample"],
            "idempotency_key": "ask-once",
            **overrides,
        }
    )


def hybrid():
    return ask(
        retrieval_mode="hybrid",
        embedding_profile_id="profile:sample",
        disclosed_profile_fingerprint="disclosed-v1",
        destination_descriptor_version="descriptor-v1",
        acknowledge_query_processing=True,
    )


@pytest.mark.asyncio
async def test_legacy_admission_keeps_original_payload_and_validates_scope(admission):
    a = admission
    request = ask()
    assert await route.turn("chat:sample", request) == a.job
    a.notebook.assert_awaited_once_with("notebook:sample")
    a.local_version.assert_awaited_once_with("sv_sample")
    a.capture_scope.assert_not_awaited()
    received = a.personal.submit_turn.call_args.args[1]
    assert received == request.dispatch_payload()
    assert "retrieval_mode" not in received
    assert received["source_version_ids"] == ["sv_sample"]


@pytest.mark.asyncio
async def test_out_of_scope_admission_never_creates_or_dispatches_turn(admission):
    admission.local_version.return_value = {"notebook_id": "notebook:other"}
    with pytest.raises(InvalidInputError, match="SOURCE_OUT_OF_SCOPE"):
        await route.turn("chat:sample", ask())
    admission.personal.submit_turn.assert_not_awaited()
    admission.resolve_profile.assert_not_called()


@pytest.mark.asyncio
async def test_an_existing_receipt_does_not_recheck_current_profile_or_enqueue(
    admission,
):
    a = admission
    receipt = a.job | {"dispatch_receipt": {"retry_safe": False}}
    a.personal.turn_receipt.return_value = receipt
    assert await route.turn("chat:sample", hybrid()) == receipt
    a.personal.submit_turn.assert_not_awaited()
    a.local_version.assert_not_awaited()
    a.capture_scope.assert_not_awaited()
    a.resolve_profile.assert_not_called()


@pytest.mark.asyncio
async def test_explicit_lexical_admission_uses_scope_repository_without_embeddings(
    admission,
):
    a = admission
    assert await route.turn("chat:sample", ask(retrieval_mode="lexical")) == a.job
    a.capture_scope.assert_awaited_once_with("notebook:sample", ["sv_sample"])
    a.local_version.assert_not_awaited()
    a.resolve_profile.assert_not_called()
    assert a.personal.submit_turn.call_args.args[1]["retrieval_mode"] == "lexical"


@pytest.mark.asyncio
@pytest.mark.parametrize("configuration", ["valid", "unavailable", "changed"])
async def test_hybrid_admission_keeps_explicit_profile_and_disclosure(
    admission, configuration
):
    a = admission
    profile = object()
    a.resolve_profile.return_value = profile
    if configuration == "unavailable":
        a.resolve_profile.side_effect = route.EmbeddingUnavailable(
            "Synthetic unavailable"
        )
    if configuration == "changed":
        a.disclosure.side_effect = InvalidInputError("EXPLICIT_DISCLOSURE_CHANGED")
        with pytest.raises(InvalidInputError, match="EXPLICIT_DISCLOSURE_CHANGED"):
            await route.turn("chat:sample", hybrid())
        a.personal.submit_turn.assert_not_awaited()
    else:
        assert await route.turn("chat:sample", hybrid()) == a.job
        assert (
            a.personal.submit_turn.call_args.args[1]["embedding_profile_id"]
            == "profile:sample"
        )
    a.capture_scope.assert_awaited_once_with("notebook:sample", ["sv_sample"])
    a.resolve_profile.assert_called_once_with("profile:sample")
    if configuration == "unavailable":
        a.disclosure.assert_not_called()
    else:
        a.disclosure.assert_called_once_with(
            profile, "disclosed-v1", "descriptor-v1", True
        )


def fixture_stream(monkeypatch, jobs, turns):
    store = SimpleNamespace(
        list=AsyncMock(side_effect=jobs), get=AsyncMock(side_effect=turns)
    )
    pause = AsyncMock()
    monkeypatch.setattr(route, "get_store", lambda: store)
    monkeypatch.setattr(route, "asyncio", SimpleNamespace(sleep=pause))
    return store, pause


async def frames():
    response = await route.turn_events("turn:sample")
    assert response.headers["cache-control"] == "no-store"
    events = []
    async for frame in response.body_iterator:
        assert isinstance(frame, str)
        name, payload = frame.strip().split("\n", maxsplit=1)
        events.append(
            (name.removeprefix("event: "), json.loads(payload.removeprefix("data: ")))
        )
    return events


@pytest.mark.asyncio
async def test_stream_moves_from_pending_receipt_to_progress_to_final(monkeypatch):
    running = {"turn_id": "turn:sample", "status": "running"}
    final = {"turn_id": "turn:sample", "status": "succeeded", "answer": "资料摘要"}
    store, pause = fixture_stream(
        monkeypatch,
        [[{"state": "queued"}], [], [], []],
        [None, running, running.copy(), final],
    )
    assert await frames() == [
        ("stage", {"turn_id": "turn:sample", "state": "queued", "error": None}),
        ("stage", running),
        ("final", final),
    ]
    assert store.get.await_count == 4
    assert pause.await_count == 3


@pytest.mark.asyncio
async def test_stream_cancellation_beats_later_answer_and_keeps_remote_status(
    monkeypatch,
):
    cancelled = {
        "state": "cancelled_local",
        "remote_may_continue": True,
        "error": {"code": "CANCELLED"},
    }
    store, pause = fixture_stream(
        monkeypatch,
        [[cancelled]],
        [
            {"status": "succeeded", "answer": "Late result"},
        ],
    )
    assert await frames() == [("stage", {"turn_id": "turn:sample", **cancelled})]
    store.get.assert_not_awaited()
    pause.assert_not_awaited()
