"""Direct connection-policy and request-mapping tests with in-memory ports."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from v1_notebooklm_helpers import MemoryStore

from api.routers import notebooklm as routes
from open_notebook.exceptions import InvalidInputError, NotFoundError
from open_notebook.integrations.notebooklm.contracts import ConnectionStatus

AT = "2026-10-01T12:00:00+00:00"


@pytest.fixture
def service(monkeypatch):
    monkeypatch.setattr(routes, "now", lambda: AT)
    return SimpleNamespace(
        store=MemoryStore(),
        bridge=SimpleNamespace(
            verify_connection=AsyncMock(
                return_value=ConnectionStatus(state="connected")
            ),
            start_login=AsyncMock(
                return_value={
                    "flow_id": "fresh",
                    "expires_at": "2026-10-01T12:30:00+00:00",
                    "state": "awaiting_user_login",
                }
            ),
            disconnect=AsyncMock(return_value=ConnectionStatus()),
        ),
        _save=AsyncMock(),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("expiry", "expected"),
    [
        ("2026-10-01T11:59:59+00:00", "unavailable"),
        (AT, "unavailable"),
        ("2026-10-01T12:00:01+00:00", "awaiting_user_login"),
    ],
)
async def test_login_poll_uses_same_expiry_boundary_as_reconnect(
    service, expiry, expected
):
    flow = {"flow_id": "old", "expires_at": expiry, "state": "awaiting_user_login"}
    await service.store.put("connection", "notebooklm", {"flow": flow})
    assert (await routes.login_flow("old", service))["state"] == expected
    current = await routes.connect(service)
    if expected == "unavailable":
        assert current["flow_id"] == "fresh"
        service.bridge.start_login.assert_awaited_once()
    else:
        assert current == flow
        service.bridge.start_login.assert_not_awaited()
    with pytest.raises(NotFoundError):
        await routes.login_flow("unknown", service)


@pytest.mark.asyncio
async def test_reauthentication_resumes_only_jobs_with_usable_confirmed_ids(service):
    rows = [
        ("valid", "confirmed", "remote-1"),
        ("unconfirmed", "unknown", "remote-2"),
        ("blank", "confirmed", "   "),
        ("empty", "confirmed", ""),
        ("wrong-type", "confirmed", 42),
        ("old-record", None, "remote-3"),
    ]
    for name, receipt, identity in rows:
        job = {
            "job_id": name,
            "provider": "notebooklm",
            "state": "needs_reauth",
            "remote_task_id": identity,
        }
        if receipt is not None:
            job["submission_state"] = receipt
        await service.store.put("job", name, job)

    assert (await routes.connection_status(service)).state == "connected"
    service._save.assert_awaited_once()
    assert service._save.await_args.args[0]["job_id"] == "valid"
    assert service._save.await_args.kwargs == {
        "state": "waiting_remote",
        "next_poll_at": AT,
    }


@pytest.mark.asyncio
async def test_disconnect_disables_remote_calls_and_preserves_unrelated_settings(
    service,
):
    await service.store.put(
        "connection",
        "capability_audio",
        {"connection_type": "capability", "name": "audio"},
    )
    await service.store.put("connection", "local", {"connection_type": "local"})

    assert (await routes.disconnect(service)).state == "disconnected"
    service.bridge.disconnect.assert_awaited_once()
    assert await service.store.get("connection", "capability_audio") is None
    assert await service.store.get("connection", "local") == {
        "connection_type": "local"
    }
    assert (await routes.connection_status(service))["state"] == "disconnected"
    service.bridge.verify_connection.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("selected", [["remote-a"], ["remote-b"]])
async def test_audio_job_binds_local_selection_to_exact_remote_scope(
    monkeypatch, selected
):
    monkeypatch.setattr(routes.Notebook, "get", AsyncMock())
    service = SimpleNamespace(
        resolve_scope=AsyncMock(
            return_value={"remote_source_ids": ["remote-a"], "scope_snapshot": {"v": 1}}
        ),
        create_job=AsyncMock(return_value={"state": "queued"}),
    )
    request = routes.AudioRequest(
        remote_notebook_id="linked",
        remote_source_ids=selected,
        source_version_ids=["version-a"],
        idempotency_key="receipt-1",
    )
    if selected != ["remote-a"]:
        with pytest.raises(InvalidInputError):
            await routes.generate_audio("notebook:local", request, service)
        service.create_job.assert_not_awaited()
    else:
        assert await routes.generate_audio("notebook:local", request, service) == {
            "state": "queued"
        }
        service.create_job.assert_awaited_once_with(
            "notebook:local",
            "audio",
            {
                "remote_notebook_id": "linked",
                "remote_source_ids": ["remote-a"],
                "source_version_ids": ["version-a"],
                "scope_snapshot": {"v": 1},
                "language": "zh",
            },
            "receipt-1",
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("disabled_when", ["waiting", "verifying"])
async def test_disconnect_wins_over_in_flight_status_check(service, disabled_when):
    async def mark_disconnected():
        await service.store.put("connection", "notebooklm", {"disabled": True})

    if disabled_when == "waiting":
        # The initial snapshot predates the disable, but the check must not
        # use that snapshot after it acquires the account-call lock.
        original = service.store.get

        async def stale_first_read(kind, identity):
            value = await original(kind, identity)
            if kind == "connection" and identity == "notebooklm" and value is None:
                await mark_disconnected()
            return value

        service.store.get = stale_first_read
    else:

        async def verify():
            await mark_disconnected()
            return ConnectionStatus(state="connected", account_label="stale account")

        service.bridge.verify_connection.side_effect = verify

    await service.store.put(
        "job",
        "retry",
        {
            "job_id": "retry",
            "provider": "notebooklm",
            "state": "needs_reauth",
            "submission_state": "confirmed",
            "remote_task_id": "remote-1",
        },
    )
    assert await routes.connection_status(service) == {
        "state": "disconnected",
        "reason": None,
        "last_verified_at": None,
        "account_label": None,
        "quota": None,
    }
    service._save.assert_not_awaited()
    if disabled_when == "waiting":
        service.bridge.verify_connection.assert_not_awaited()
