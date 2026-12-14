"""Source-job status and uncertainty without queue, database or graph execution."""

import asyncio

import pytest

from open_notebook.exceptions import CommandSubmissionUnknownError
from open_notebook.utils.source_execution import (
    SourceExecutionSafety,
    source_execution_safety,
    source_owner_progress,
    source_processing_status,
    track_source_uncertainty,
)


@pytest.mark.parametrize(
    "attempt,command_status,expected",
    [
        (None, None, None),
        (None, "queued", "queued"),
        (None, "completed", "unknown"),
        ({}, "failed", "unknown"),
        ({"phase": "running"}, "running", "unknown"),
        ({"command": "command:a", "phase": "running"}, "running", "running"),
        ({"command": "command:a", "phase": "running"}, "completed", "unknown"),
        ({"command": "command:a", "phase": "succeeded"}, "completed", "unknown"),
        (
            {"command": "command:a", "phase": "succeeded", "owner": "a"},
            None,
            "completed",
        ),
        ({"command": "command:a", "phase": "failed", "owner": "a"}, "failed", "failed"),
        (
            {"command": "command:a", "phase": "failed", "owner": "a"},
            "completed",
            "unknown",
        ),
        ({"command": "command:a", "phase": "queued"}, "queued", "queued"),
        ({"command": "command:a", "phase": "queued"}, "cancelled", "unknown"),
    ],
)
def test_source_progress_never_infers_completion_from_an_unowned_result(
    attempt: dict[str, str] | None, command_status: str | None, expected: str | None
) -> None:
    status = source_processing_status(attempt, command_status)
    assert status == expected
    assert source_owner_progress(attempt, status) == {
        "status": expected,
        "owner_phase": (attempt or {}).get("phase"),
        "submission_unknown": expected == "unknown",
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure,uncertain",
    [
        (asyncio.CancelledError(), True),
        (CommandSubmissionUnknownError(), True),
        (ValueError("source title is required"), False),
    ],
)
async def test_child_failure_preserves_uncertainty_for_the_current_source_only(
    failure: BaseException, uncertain: bool
) -> None:
    @track_source_uncertainty
    async def read_source(source: str, *, fail: bool) -> str:
        if fail:
            raise failure
        return source

    safety = SourceExecutionSafety()
    context = source_execution_safety.set(safety)
    try:
        assert await read_source("source:fixture", fail=False) == "source:fixture"
        assert not safety.uncertain
        with pytest.raises(type(failure)) as caught:
            await asyncio.ensure_future(read_source("source:fixture", fail=True))
        assert caught.value is failure
        assert safety.uncertain is uncertain
    finally:
        source_execution_safety.reset(context)

    assert source_execution_safety.get() is None
    with pytest.raises(type(failure)):
        await read_source("source:other", fail=True)
    assert source_execution_safety.get() is None
