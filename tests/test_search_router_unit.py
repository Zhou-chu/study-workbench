import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from api.models import AskRequest
from api.routers import search

pytestmark = pytest.mark.asyncio


@pytest.fixture
def ask_request():
    return AskRequest(
        question="What is the main idea?",
        notebook_ids=["notebook:class"],
        strategy_model="model:strategy",
        answer_model="model:answer",
        final_answer_model="model:final",
    )


@pytest.fixture
def dependencies(monkeypatch):
    scope = AsyncMock(return_value=["notebook:class"])
    get = AsyncMock(side_effect=lambda model_id: SimpleNamespace(id=model_id))
    embedding = AsyncMock(return_value=object())
    monkeypatch.setattr(search, "resolve_notebook_scope", scope)
    monkeypatch.setattr(search.Model, "get", get)
    monkeypatch.setattr(search.model_manager, "get_embedding_model", embedding)
    return scope, get, embedding


async def test_shared_context_resolves_scope_before_models(ask_request, dependencies):
    scope, get, embedding = dependencies
    context = await search._resolve_ask_context(ask_request)
    notebook_ids, strategy, answer, final = context
    assert notebook_ids == ["notebook:class"]
    assert [strategy.id, answer.id, final.id] == [
        "model:strategy",
        "model:answer",
        "model:final",
    ]
    scope.assert_awaited_once_with(["notebook:class"])
    assert get.await_count == 3
    embedding.assert_awaited_once()


@pytest.mark.parametrize("handler", ["ask_knowledge_base", "ask_knowledge_base_simple"])
@pytest.mark.parametrize(
    "index,label", [(0, "Strategy"), (1, "Answer"), (2, "Final answer")]
)
async def test_both_routes_reject_missing_model_before_embedding(
    handler, index, label, ask_request, dependencies
):
    _, get, embedding = dependencies
    ids = [
        ask_request.strategy_model,
        ask_request.answer_model,
        ask_request.final_answer_model,
    ]
    missing = ids[index]
    get.side_effect = (
        lambda model_id: None if model_id == missing else SimpleNamespace(id=model_id)
    )
    with pytest.raises(search.HTTPException) as exc:
        await getattr(search, handler)(ask_request)
    assert exc.value.status_code == 400
    assert exc.value.detail == f"{label} model {missing} not found"
    embedding.assert_not_awaited()


@pytest.mark.parametrize("handler", ["ask_knowledge_base", "ask_knowledge_base_simple"])
async def test_unknown_scope_stops_before_model_work(
    handler, ask_request, dependencies
):
    scope, get, embedding = dependencies
    scope.side_effect = search.InvalidInputError("Unknown notebook")
    with pytest.raises(search.InvalidInputError, match="Unknown notebook"):
        await getattr(search, handler)(ask_request)
    get.assert_not_awaited()
    embedding.assert_not_awaited()


async def test_both_routes_pass_same_scoped_input_and_model_config(
    ask_request, dependencies, monkeypatch
):
    calls = []

    async def stream(**kwargs):
        calls.append(kwargs)
        yield {
            "agent": {
                "strategy": SimpleNamespace(
                    reasoning="Find the outline",
                    searches=[
                        SimpleNamespace(term="outline", instructions="Use notes")
                    ],
                )
            }
        }
        yield {"provide_answer": {"answers": ["First note", "Second note"]}}
        yield {"write_final_answer": {"final_answer": "The main idea."}}

    monkeypatch.setattr(search, "ask_graph", SimpleNamespace(astream=stream))
    value = await search.ask_knowledge_base_simple(ask_request)
    response = await search.ask_knowledge_base(ask_request)
    events = [
        json.loads(event.removeprefix("data: "))
        async for event in response.body_iterator
    ]
    assert value.model_dump() == {
        "answer": "The main idea.",
        "question": ask_request.question,
    }
    assert response.media_type == "text/event-stream"
    assert response.headers["x-accel-buffering"] == "no"
    assert [event["type"] for event in events] == [
        "strategy",
        "answer",
        "answer",
        "final_answer",
        "complete",
    ]
    assert events[0]["searches"] == [{"term": "outline", "instructions": "Use notes"}]
    assert events[-1]["final_answer"] == value.answer
    assert (
        calls
        == [
            dict(
                input={
                    "question": ask_request.question,
                    "notebook_ids": ["notebook:class"],
                },
                config={
                    "configurable": {
                        "strategy_model": "model:strategy",
                        "answer_model": "model:answer",
                        "final_answer_model": "model:final",
                    }
                },
                stream_mode="updates",
            )
        ]
        * 2
    )


@pytest.mark.parametrize("handler", ["ask_knowledge_base", "ask_knowledge_base_simple"])
async def test_both_routes_require_embedding_model(handler, ask_request, dependencies):
    _, _, embedding = dependencies
    embedding.return_value = None
    with pytest.raises(search.HTTPException) as exc:
        await getattr(search, handler)(ask_request)
    assert exc.value.status_code == 400
    assert "requires an embedding model" in exc.value.detail


async def test_simple_ask_with_no_final_answer_reports_failure(
    ask_request, dependencies, monkeypatch
):
    async def stream(**kwargs):
        yield {"provide_answer": {"answers": ["Only partial information"]}}

    monkeypatch.setattr(search, "ask_graph", SimpleNamespace(astream=stream))
    with pytest.raises(search.HTTPException) as exc:
        await search.ask_knowledge_base_simple(ask_request)
    assert exc.value.status_code == 500
    assert exc.value.detail == "No answer generated"
