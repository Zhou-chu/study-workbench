"""NotebookLM bridge contracts with SDK context and filesystem replaced."""

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from open_notebook.integrations.notebooklm.contracts import (
    AudioRequest,
    BridgeError,
    CreateNotebookRequest,
    DownloadRequest,
    FetchTextRequest,
    UploadSourceRequest,
)
from open_notebook.integrations.notebooklm.sdk_adapter import (
    SDKNotebookLMBridge,
    _asset_file_operation,
    sdk_client,
)


@pytest.mark.asyncio
async def test_pinned_config_disables_hidden_mutation_retries(monkeypatch):
    from notebooklm import NotebookLMClient

    @asynccontextmanager
    async def construct(**kwargs):
        config = kwargs["config"]
        assert config.backend.kind == "web"
        assert config.retry.rate_limit_max_retries == 0
        assert config.retry.server_error_max_retries == 0
        yield "client"

    monkeypatch.setattr(NotebookLMClient, "from_storage", construct)
    async with sdk_client(Path("unused-synthetic-storage.json")) as client:
        assert client == "client"


@pytest.mark.asyncio
async def test_asset_file_cancel_drains_worker_and_preserves_initial_reason(
    monkeypatch,
):
    entered = asyncio.Event()
    release = asyncio.Event()
    finished = asyncio.Event()

    async def fake_disk(operation, *args):
        entered.set()
        await release.wait()
        try:
            operation(*args)
        finally:
            finished.set()

    def write():
        raise OSError("synthetic disk failure")

    monkeypatch.setattr(asyncio, "to_thread", fake_disk)
    task = asyncio.create_task(_asset_file_operation(write))
    try:
        await asyncio.wait_for(entered.wait(), 1)
        task.cancel("download cancelled")
        await asyncio.sleep(0)
        task.cancel("additional cancellation during drain")
        await asyncio.sleep(0)
        assert not task.done()
        assert not finished.is_set()
        release.set()
        with pytest.raises(asyncio.CancelledError, match="^download cancelled$"):
            await asyncio.wait_for(task, 1)
        assert finished.is_set()
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)


@pytest.fixture
def sdk_boundary():
    profile = Mock(spec=Path)
    profile.parent = Mock(spec=Path)
    profile.is_file.return_value = True
    profile.is_symlink.return_value = False
    profile.parent.is_symlink.return_value = False
    notebooks = SimpleNamespace(list=AsyncMock(), create=AsyncMock())
    sources = SimpleNamespace(
        list=AsyncMock(), add_file=AsyncMock(), get_fulltext=AsyncMock()
    )
    artifacts = SimpleNamespace(
        list=AsyncMock(),
        poll_status=AsyncMock(),
        generate_audio=AsyncMock(),
        get=AsyncMock(),
    )
    client = SimpleNamespace(notebooks=notebooks, sources=sources, artifacts=artifacts)
    activity = []

    @asynccontextmanager
    async def factory(path):
        assert path is profile
        activity.append("open")
        try:
            yield client
        finally:
            activity.append("close")

    return SDKNotebookLMBridge(profile, factory), profile, client, activity


@pytest.mark.asyncio
async def test_connection_proof_and_notebook_pagination_keep_distinct_completeness(
    sdk_boundary,
):
    bridge, profile, client, activity = sdk_boundary
    client.notebooks.list.return_value = [
        SimpleNamespace(id=f"n-{n}", title=f"Notebook {n}") for n in range(51)
    ]

    verified = await bridge.verify_connection()
    first = await bridge.list_notebooks()
    second = await bridge.list_notebooks(first.next_cursor)
    assert verified.state == "connected"
    assert verified.last_verified_at
    assert len(first.items) == 50 and first.next_cursor == "50"
    assert [(row.id, row.title) for row in second.items] == [("n-50", "Notebook 50")]
    assert second.next_cursor is None and not second.listing_complete
    assert "recently viewed" in second.completeness_note
    capabilities = {x.name: x for x in (await bridge.capabilities()).operations}
    assert capabilities["list_notebooks"].support == "available"
    assert capabilities["list_notebooks"].last_verified_at
    assert capabilities["list_sources"].support == "unverified"
    assert capabilities["ask"].support == "unsupported"
    assert activity == ["open", "close"] * 3
    profile.chmod.assert_called_with(0o600)
    profile.parent.chmod.assert_called_with(0o700)


@pytest.mark.asyncio
async def test_missing_profile_is_not_opened_and_disconnect_clears_verification(
    sdk_boundary,
):
    bridge, profile, client, activity = sdk_boundary
    client.notebooks.list.return_value = [SimpleNamespace(id="n", title="Study")]
    assert (await bridge.verify_connection()).state == "connected"
    profile.is_file.return_value = False
    assert (await bridge.verify_connection()).reason == "PROFILE_MISSING"
    capabilities = {x.name: x for x in (await bridge.capabilities()).operations}
    assert capabilities["list_notebooks"].support == "temporarily_unavailable"
    assert capabilities["list_notebooks"].last_verified_at
    assert (await bridge.disconnect()).state == "disconnected"
    capabilities = {x.name: x for x in (await bridge.capabilities()).operations}
    assert capabilities["list_notebooks"].last_verified_at is None
    assert activity == ["open", "close"]
    profile.unlink.assert_called_once_with(missing_ok=True)


@pytest.mark.asyncio
async def test_source_listing_and_text_contracts_preserve_identity_and_status(
    sdk_boundary,
):
    bridge, _, client, activity = sdk_boundary
    client.sources.list.return_value = [
        SimpleNamespace(id="s-1", title=None, is_ready=False),
        SimpleNamespace(id="s-2", title="Notes", is_ready=True, revision_id="r-1"),
    ]
    client.sources.get_fulltext.return_value = SimpleNamespace(
        source_id="s-2", title="Notes", content="First paragraph."
    )
    listed = await bridge.list_sources("n-1")
    fetched = await bridge.fetch_source_text(
        FetchTextRequest(remote_notebook_id="n-1", remote_source_id="s-2")
    )
    assert listed.listing_complete and listed.next_cursor is None
    assert [(r.id, r.title, r.status, r.revision_id) for r in listed.items] == [
        ("s-1", "Untitled source", "processing", None),
        ("s-2", "Notes", "ready", "r-1"),
    ]
    assert (fetched.remote_source_id, fetched.content, fetched.original_status) == (
        "s-2",
        "First paragraph.",
        "missing",
    )
    client.sources.list.assert_awaited_once_with("n-1", strict=True)
    client.sources.get_fulltext.assert_awaited_once_with(
        "n-1", "s-2", output_format="text"
    )
    assert activity == ["open", "close"] * 2


@pytest.mark.asyncio
async def test_sdk_submissions_mapping_and_unknown_artifact_status(sdk_boundary):
    bridge, _, client, _ = sdk_boundary
    client.notebooks.create.return_value = SimpleNamespace(id="n-1")
    client.sources.add_file.return_value = SimpleNamespace(id="s-1", is_ready=False)
    client.artifacts.generate_audio.return_value = SimpleNamespace(
        task_id="a-1", status="queued"
    )
    client.artifacts.list.return_value = [
        SimpleNamespace(
            id="a-1",
            title="Summary",
            kind=SimpleNamespace(value="audio"),
            status_str="completed",
            source_ids=("s-1",),
        ),
    ]
    client.artifacts.poll_status.return_value = SimpleNamespace(
        task_id="a-1", status="unfamiliar"
    )
    made = await bridge.create_notebook(CreateNotebookRequest(title="Study notes"))
    uploaded = await bridge.upload_source(
        UploadSourceRequest(
            remote_notebook_id="n-1",
            source_version_id="v-1",
            file_path="unused.txt",
            mime_type="text/plain",
            title="Notes",
        )
    )
    generated = await bridge.generate_audio(
        AudioRequest(remote_notebook_id="n-1", remote_source_ids=["s-1"], language="zh")
    )
    [listed] = await bridge.list_artifacts("n-1")
    polled = await bridge.get_artifact("n-1", "a-1")
    assert [(x.remote_id, x.status) for x in (made, uploaded, generated)] == [
        ("n-1", "ready"),
        ("s-1", "processing"),
        ("a-1", "processing"),
    ]
    assert (listed.title, listed.status, listed.remote_source_ids) == (
        "Summary",
        "ready",
        ["s-1"],
    )
    assert (polled.id, polled.status) == ("a-1", "unknown")
    client.notebooks.create.assert_awaited_once_with("Study notes")
    client.sources.add_file.assert_awaited_once_with(
        "n-1", "unused.txt", mime_type="text/plain", title="Notes", wait=False
    )
    client.artifacts.generate_audio.assert_awaited_once_with(
        "n-1", source_ids=["s-1"], language="zh"
    )


@pytest.mark.asyncio
async def test_invalid_cursor_and_remote_schema_remain_distinct(sdk_boundary):
    bridge, _, client, _ = sdk_boundary
    client.notebooks.list.return_value = []
    with pytest.raises(BridgeError) as bad_cursor:
        await bridge.list_notebooks("-1")
    assert bad_cursor.value.code == "INVALID_CURSOR"
    client.sources.list.return_value = [SimpleNamespace(id="s")]
    with pytest.raises(BridgeError) as bad_schema:
        await bridge.list_sources("n-1")
    assert bad_schema.value.code == "REMOTE_SCHEMA_CHANGED"
    assert bridge.connection_status().state == "unavailable"


@pytest.mark.asyncio
async def test_unconfirmed_remote_mutation_fails_safe_and_is_not_retried(sdk_boundary):
    bridge, _, client, activity = sdk_boundary
    client.notebooks.create.side_effect = TimeoutError("synthetic service failure")
    with pytest.raises(BridgeError) as failure:
        await bridge.create_notebook(CreateNotebookRequest(title="Draft"))
    assert failure.value.code == "REMOTE_UNAVAILABLE"
    assert failure.value.submission_state == "unknown"
    assert "synthetic service failure" not in str(failure.value)
    assert bridge.connection_status().reason == "REMOTE_UNAVAILABLE"
    client.notebooks.create.assert_awaited_once_with("Draft")
    assert activity == ["open", "close"]


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["upload", "audio"])
async def test_incomplete_mutation_receipt_preserves_unknown_outcome(
    sdk_boundary, operation
):
    bridge, _, client, activity = sdk_boundary
    if operation == "upload":
        submit = client.sources.add_file
        submit.return_value = SimpleNamespace(id="s-1")
        pending = bridge.upload_source(
            UploadSourceRequest(
                remote_notebook_id="n-1",
                source_version_id="v-1",
                file_path="unused.txt",
                mime_type="text/plain",
                title="Notes",
            )
        )
    else:
        submit = client.artifacts.generate_audio
        submit.return_value = SimpleNamespace(task_id="a-1")
        pending = bridge.generate_audio(
            AudioRequest(remote_notebook_id="n-1", remote_source_ids=["s-1"])
        )
    with pytest.raises(BridgeError) as failure:
        await pending
    assert failure.value.code == "REMOTE_SCHEMA_CHANGED"
    assert failure.value.submission_state == "unknown"
    assert bridge.connection_status().state == "unavailable"
    assert activity == ["open", "close"]
    assert submit.await_count == 1


@pytest.mark.asyncio
async def test_create_receipt_without_identity_marks_remote_schema_unavailable(
    sdk_boundary,
):
    bridge, _, client, activity = sdk_boundary
    client.notebooks.create.return_value = SimpleNamespace(id="")
    with pytest.raises(BridgeError) as failure:
        await bridge.create_notebook(CreateNotebookRequest(title="Synthetic notes"))
    assert failure.value.code == "REMOTE_SCHEMA_CHANGED"
    assert failure.value.submission_state == "unknown"
    assert bridge.connection_status().reason == "REMOTE_SCHEMA_CHANGED"
    assert activity == ["open", "close"]
    client.notebooks.create.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["poll", "download"])
async def test_artifact_schema_changes_surface_a_typed_unavailable_status(
    sdk_boundary, operation
):
    bridge, _, client, activity = sdk_boundary
    client.artifacts.poll_status.return_value = SimpleNamespace()
    client.artifacts.get.return_value = SimpleNamespace(id="audio-one")
    with pytest.raises(BridgeError) as failure:
        if operation == "poll":
            await bridge.get_artifact("notebook-one", "audio-one")
        else:
            await bridge.download_artifact(
                DownloadRequest(
                    remote_notebook_id="notebook-one",
                    remote_artifact_id="audio-one",
                    output_path="unused-audio.mp3",
                )
            )
    assert failure.value.code == "REMOTE_SCHEMA_CHANGED"
    assert failure.value.submission_state == "not_submitted"
    assert bridge.connection_status().reason == "REMOTE_SCHEMA_CHANGED"
    assert activity == ["open", "close"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("overrides", "code"),
    [
        ({"id": "another-audio"}, "ARTIFACT_NOT_READY"),
        ({"kind": SimpleNamespace(value="quiz")}, "ARTIFACT_NOT_READY"),
        ({"is_completed": False}, "ARTIFACT_NOT_READY"),
        ({"url": None}, "ARTIFACT_DOWNLOAD_UNAVAILABLE"),
    ],
)
async def test_download_distinguishes_ordinary_unready_artifacts_without_network(
    sdk_boundary, monkeypatch, overrides, code
):
    bridge, _, client, _ = sdk_boundary
    row = {
        "id": "audio-one",
        "kind": SimpleNamespace(value="audio"),
        "is_completed": True,
        "url": "https://example.invalid/overview.mp3",
        **overrides,
    }
    client.artifacts.get.return_value = SimpleNamespace(**row)
    download = AsyncMock()
    monkeypatch.setattr(
        "open_notebook.integrations.notebooklm.sdk_adapter.download_signed_asset",
        download,
    )
    with pytest.raises(BridgeError) as unavailable:
        await bridge.download_artifact(
            DownloadRequest(
                remote_notebook_id="notebook-one",
                remote_artifact_id="audio-one",
                output_path="unused-audio.mp3",
            )
        )
    assert unavailable.value.code == code
    download.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("cursor", ["", "-1", "050", "+50", "50.0"])
async def test_invalid_paging_cursor_is_rejected_without_contacting_provider(
    sdk_boundary, cursor
):
    bridge, _, client, activity = sdk_boundary
    client.notebooks.list.return_value = [
        SimpleNamespace(id="notebook-a", title="Study")
    ]
    assert (await bridge.verify_connection()).state == "connected"
    client.notebooks.list.reset_mock()
    client.notebooks.list.side_effect = TimeoutError("provider is slow")
    client.sources.list.side_effect = TimeoutError("provider is slow")

    for operation in (
        lambda: bridge.list_notebooks(cursor),
        lambda: bridge.list_sources("notebook-a", cursor),
    ):
        with pytest.raises(BridgeError) as rejected:
            await operation()
        assert rejected.value.code == "INVALID_CURSOR"

    client.notebooks.list.assert_not_awaited()
    client.sources.list.assert_not_awaited()
    assert activity == ["open", "close"]
    assert bridge.connection_status().state == "connected"


@pytest.mark.asyncio
async def test_canonical_source_cursor_advances_to_last_page(sdk_boundary):
    bridge, _, client, activity = sdk_boundary
    client.sources.list.return_value = [
        SimpleNamespace(id=f"s-{i}", title=f"Source {i}", is_ready=True)
        for i in range(51)
    ]
    first = await bridge.list_sources("notebook-a", "0")
    second = await bridge.list_sources("notebook-a", first.next_cursor)
    assert len(first.items) == 50 and first.next_cursor == "50"
    assert not first.listing_complete
    assert [row.id for row in second.items] == ["s-50"]
    assert second.listing_complete and second.next_cursor is None
    assert activity == ["open", "close"] * 2


@pytest.mark.asyncio
@pytest.mark.parametrize("returned_id", ["s-other", ""])
async def test_source_text_rejects_a_provider_response_for_a_different_source(
    sdk_boundary, returned_id
):
    bridge, _, client, activity = sdk_boundary
    client.sources.get_fulltext.return_value = SimpleNamespace(
        source_id=returned_id, title="Unmatched response", content="Synthetic text."
    )
    with pytest.raises(BridgeError) as failure:
        await bridge.fetch_source_text(
            FetchTextRequest(remote_notebook_id="n-1", remote_source_id="s-2")
        )
    assert failure.value.code == "REMOTE_SCHEMA_CHANGED"
    assert bridge.connection_status().reason == "REMOTE_SCHEMA_CHANGED"
    client.sources.get_fulltext.assert_awaited_once_with(
        "n-1", "s-2", output_format="text"
    )
    assert activity == ["open", "close"]


@pytest.mark.asyncio
async def test_artifact_listing_maps_progress_and_terminal_statuses_without_merging_sources(
    sdk_boundary,
):
    bridge, _, client, activity = sdk_boundary
    client.artifacts.list.return_value = [
        SimpleNamespace(
            id=f"overview-{index}",
            title=f"Overview {index}",
            kind=SimpleNamespace(value="audio"),
            status_str=status,
            source_ids=(f"source-{index}",),
        )
        for index, status in enumerate(("queued", "ready", "error", "new-status"))
    ]
    rows = await bridge.list_artifacts("notebook-one")
    assert [(row.id, row.status, row.remote_source_ids) for row in rows] == [
        ("overview-0", "processing", ["source-0"]),
        ("overview-1", "ready", ["source-1"]),
        ("overview-2", "failed", ["source-2"]),
        ("overview-3", "unknown", ["source-3"]),
    ]
    client.artifacts.list.assert_awaited_once_with("notebook-one")
    assert activity == ["open", "close"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error_class", "code", "connection"),
    [
        ("AuthExtractionError", "NEEDS_REAUTH", "needs_reauth"),
        ("RateLimitError", "QUOTA_LIMIT", "connected"),
        ("ResponseDecodeError", "REMOTE_SCHEMA_CHANGED", "unavailable"),
        ("NetworkError", "REMOTE_UNAVAILABLE", "unavailable"),
    ],
)
async def test_artifact_listing_distinguishes_provider_failures_and_connection_health(
    sdk_boundary, error_class, code, connection
):
    bridge, _, client, activity = sdk_boundary
    client.notebooks.list.return_value = [
        SimpleNamespace(id="notebook-one", title="Study")
    ]
    assert (await bridge.verify_connection()).state == "connected"
    private_message = "provider detail: synthetic-account@example.invalid"
    client.artifacts.list.side_effect = type(error_class, (Exception,), {})(
        private_message
    )

    with pytest.raises(BridgeError) as failure:
        await bridge.list_artifacts("notebook-one")
    assert failure.value.code == code
    assert failure.value.submission_state == "not_submitted"
    assert private_message not in str(failure.value)
    assert bridge.connection_status().state == connection
    assert activity == ["open", "close"] * 2


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["source-list", "source-text", "audio-list"])
async def test_invalid_provider_field_types_are_schema_errors(sdk_boundary, operation):
    bridge, _, client, activity = sdk_boundary
    client.sources.list.return_value = [
        SimpleNamespace(id="s-1", title=42, is_ready=True)
    ]
    client.sources.get_fulltext.return_value = SimpleNamespace(
        source_id="s-1", title="Notes", content={"unexpected": "shape"}
    )
    client.artifacts.list.return_value = [
        SimpleNamespace(
            id="audio-one",
            title=42,
            kind=SimpleNamespace(value="audio"),
            status_str="queued",
            source_ids=["s-1"],
        )
    ]

    with pytest.raises(BridgeError) as failure:
        if operation == "source-list":
            await bridge.list_sources("n-1")
        elif operation == "source-text":
            await bridge.fetch_source_text(
                FetchTextRequest(remote_notebook_id="n-1", remote_source_id="s-1")
            )
        else:
            await bridge.list_artifacts("n-1")
    assert failure.value.code == "REMOTE_SCHEMA_CHANGED"
    assert "unexpected" not in str(failure.value)
    assert bridge.connection_status().reason == "REMOTE_SCHEMA_CHANGED"
    assert activity == ["open", "close"]


@pytest.mark.asyncio
async def test_unreadable_notebook_titles_do_not_verify_connection(sdk_boundary):
    bridge, _, client, activity = sdk_boundary
    client.notebooks.list.return_value = [SimpleNamespace(id="n-1", title=42)]

    verified = await bridge.verify_connection()
    assert (verified.state, verified.reason) == ("unavailable", "REMOTE_SCHEMA_CHANGED")
    capabilities = {row.name: row for row in (await bridge.capabilities()).operations}
    assert capabilities["list_notebooks"].support == "temporarily_unavailable"
    assert capabilities["list_notebooks"].last_verified_at is None
    with pytest.raises(BridgeError) as exc:
        await bridge.list_notebooks()
    assert exc.value.code == "REMOTE_SCHEMA_CHANGED"

    client.notebooks.list.return_value = [SimpleNamespace(id="n-1", title="Study")]
    assert (await bridge.verify_connection()).state == "connected"
    assert (await bridge.list_notebooks()).items[0].title == "Study"
    assert activity == ["open", "close"] * 4


@pytest.mark.asyncio
async def test_audio_poll_waits_for_the_requested_task_receipt(sdk_boundary):
    bridge, _, client, activity = sdk_boundary
    client.artifacts.poll_status.side_effect = [
        SimpleNamespace(task_id="audio-older", status="completed"),
        SimpleNamespace(task_id="audio-new", status="processing"),
    ]

    with pytest.raises(BridgeError) as stale:
        await bridge.get_artifact("notebook-one", "audio-new")
    assert stale.value.code == "REMOTE_SCHEMA_CHANGED"
    assert bridge.connection_status().reason == "REMOTE_SCHEMA_CHANGED"
    row = await bridge.get_artifact("notebook-one", "audio-new")
    assert (row.id, row.status) == ("audio-new", "processing")
    assert client.artifacts.poll_status.await_count == 2
    assert activity == ["open", "close"] * 2


@pytest.mark.asyncio
async def test_duplicate_notebook_receipts_do_not_distort_pagination(sdk_boundary):
    bridge, _, client, _ = sdk_boundary
    rows = [SimpleNamespace(id=f"n-{i}", title=f"Notebook {i}") for i in range(50)]
    client.notebooks.list.return_value = [rows[0], *rows]
    result = await bridge.list_notebooks()
    assert [row.id for row in result.items] == [row.id for row in rows]
    assert result.next_cursor is None
    assert not result.listing_complete


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "row",
    [
        SimpleNamespace(id="n-1", title="Different title"),
        SimpleNamespace(id="  ", title="Missing identity"),
    ],
)
async def test_ambiguous_notebook_id_does_not_verify_connection(sdk_boundary, row):
    bridge, _, client, _ = sdk_boundary
    client.notebooks.list.return_value = [
        SimpleNamespace(id="n-1", title="Study"),
        row,
    ]
    result = await bridge.verify_connection()
    assert (result.state, result.reason) == ("unavailable", "REMOTE_SCHEMA_CHANGED")
    with pytest.raises(BridgeError) as exc:
        await bridge.list_notebooks()
    assert exc.value.code == "REMOTE_SCHEMA_CHANGED"


@pytest.mark.asyncio
async def test_duplicate_source_receipts_do_not_create_an_extra_page(sdk_boundary):
    bridge, _, client, _ = sdk_boundary
    rows = [
        SimpleNamespace(id=f"s-{i}", title=f"Source {i}", is_ready=True)
        for i in range(50)
    ]
    client.sources.list.return_value = [rows[0], *rows]
    page = await bridge.list_sources("n-1")

    assert [item.id for item in page.items] == [row.id for row in rows]
    assert page.next_cursor is None
    assert page.listing_complete


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "fields",
    [
        {"id": " "},
        {"title": False},
        {"is_ready": "false"},
        {"is_ready": False},
        {"revision_id": "new-revision"},
    ],
)
async def test_ambiguous_source_rows_never_become_a_partial_listing(
    sdk_boundary, fields
):
    bridge, _, client, activity = sdk_boundary
    source = {"id": "s-1", "title": "Notes", "is_ready": True, "revision_id": "r-1"}
    client.sources.list.return_value = [
        SimpleNamespace(**source),
        SimpleNamespace(**(source | fields)),
    ]

    with pytest.raises(BridgeError) as exc:
        await bridge.list_sources("n-1")
    assert exc.value.code == "REMOTE_SCHEMA_CHANGED"
    capabilities = {
        item.name: item for item in (await bridge.capabilities()).operations
    }
    assert capabilities["list_sources"].last_verified_at is None
    assert activity == ["open", "close"]


@pytest.mark.asyncio
async def test_source_with_no_title_keeps_fallback_and_processing_state(sdk_boundary):
    bridge, _, client, _ = sdk_boundary
    client.sources.list.return_value = [
        SimpleNamespace(id="s-1", title=None, is_ready=False),
    ]
    result = await bridge.list_sources("n-1")
    assert [
        (item.id, item.title, item.status, item.revision_id) for item in result.items
    ] == [("s-1", "Untitled source", "processing", None)]


@pytest.mark.asyncio
async def test_successful_source_text_and_audio_listing_publish_verified_capabilities(
    sdk_boundary,
):
    bridge, _, client, _ = sdk_boundary
    client.notebooks.list.return_value = [SimpleNamespace(id="n", title="Study")]
    await bridge.verify_connection()
    client.sources.get_fulltext.return_value = SimpleNamespace(
        source_id="s", title="Notes", content="Synthetic text"
    )
    client.artifacts.list.return_value = []

    async def capabilities():
        return {row.name: row for row in (await bridge.capabilities()).operations}

    operations = ("fetch_source_text", "list_artifacts")
    before = await capabilities()
    assert [before[name].support for name in operations] == ["unverified"] * 2
    await bridge.fetch_source_text(
        FetchTextRequest(remote_notebook_id="n", remote_source_id="s")
    )
    assert await bridge.list_artifacts("n") == []

    after = await capabilities()
    assert [after[name].support for name in operations] == ["available"] * 2
    assert all(after[name].last_verified_at for name in operations)
    assert after["download_artifact"].support == "unverified"
    assert after["ask"].support == "unsupported"

    auth_error = type("AuthError", (Exception,), {})
    client.sources.get_fulltext.side_effect = auth_error("synthetic failure")
    with pytest.raises(BridgeError) as reauth:
        await bridge.fetch_source_text(
            FetchTextRequest(remote_notebook_id="n", remote_source_id="s")
        )
    assert reauth.value.code == "NEEDS_REAUTH"
    unavailable = await capabilities()
    for name in operations:
        assert unavailable[name].support == "temporarily_unavailable"
        assert unavailable[name].last_verified_at == after[name].last_verified_at


@pytest.mark.asyncio
async def test_invalid_artifact_and_source_receipts_do_not_verify_operations(
    sdk_boundary,
):
    bridge, _, client, _ = sdk_boundary
    client.artifacts.list.return_value = SimpleNamespace()
    client.sources.get_fulltext.return_value = SimpleNamespace(
        source_id="not-the-selected-source", title="Notes", content="Synthetic text"
    )

    with pytest.raises(BridgeError) as invalid:
        await bridge.list_artifacts("n")
    assert invalid.value.code == "REMOTE_SCHEMA_CHANGED"
    with pytest.raises(BridgeError) as mismatch:
        await bridge.fetch_source_text(
            FetchTextRequest(remote_notebook_id="n", remote_source_id="s")
        )
    assert mismatch.value.code == "REMOTE_SCHEMA_CHANGED"
    capabilities = {row.name: row for row in (await bridge.capabilities()).operations}
    for name in ("fetch_source_text", "list_artifacts"):
        assert capabilities[name].last_verified_at is None
        assert capabilities[name].support == "temporarily_unavailable"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "overrides",
    [
        {"is_completed": "processing"},
        {"is_completed": None},
        {"url": 22},
        {"url": ["https://example.invalid/audio.mp3"]},
    ],
)
async def test_malformed_audio_metadata_never_hands_off_to_downloader(
    sdk_boundary,
    monkeypatch,
    overrides,
):
    bridge, _, client, _ = sdk_boundary
    client.artifacts.get.return_value = SimpleNamespace(
        **{
            "id": "a",
            "kind": SimpleNamespace(value="audio"),
            "is_completed": True,
            "url": "https://example.invalid/audio.mp3",
            **overrides,
        }
    )
    transport = AsyncMock()
    monkeypatch.setattr(
        "open_notebook.integrations.notebooklm.sdk_adapter.download_signed_asset",
        transport,
    )
    with pytest.raises(BridgeError) as problem:
        await bridge.download_artifact(
            DownloadRequest(
                remote_notebook_id="n",
                remote_artifact_id="a",
                output_path="unused.mp3",
            )
        )
    assert problem.value.code == "REMOTE_SCHEMA_CHANGED"
    assert bridge.connection_status().reason == "REMOTE_SCHEMA_CHANGED"
    transport.assert_not_awaited()


@pytest.mark.asyncio
async def test_audio_download_passes_validated_identity_and_budget_to_transport(
    sdk_boundary,
    monkeypatch,
):
    bridge, _, client, _ = sdk_boundary
    client.artifacts.get.return_value = SimpleNamespace(
        id="a",
        kind=SimpleNamespace(value="audio"),
        is_completed=True,
        url="https://example.invalid/audio.mp3",
    )
    result = SimpleNamespace(path="unused.mp3")
    transport = AsyncMock(return_value=result)
    monkeypatch.setattr(
        "open_notebook.integrations.notebooklm.sdk_adapter.download_signed_asset",
        transport,
    )
    assert (
        await bridge.download_artifact(
            DownloadRequest(
                remote_notebook_id="n",
                remote_artifact_id="a",
                output_path="unused.mp3",
                max_bytes=4096,
            )
        )
        is result
    )
    client.artifacts.get.assert_awaited_once_with("n", "a")
    transport.assert_awaited_once()
    receipt = transport.await_args
    assert receipt is not None
    url, path, max_bytes, _ = receipt.args
    assert (url, path, max_bytes) == (
        "https://example.invalid/audio.mp3",
        Path("unused.mp3"),
        4096,
    )


def overview_row(**patch):
    return SimpleNamespace(
        **(
            {
                "id": "overview-one",
                "title": "Study overview",
                "kind": SimpleNamespace(value="audio"),
                "status_str": "ready",
                "source_ids": ("source-one",),
            }
            | patch
        )
    )


@pytest.mark.asyncio
async def test_exact_duplicate_artifacts_appear_once_without_reordering(sdk_boundary):
    bridge, _, client, _ = sdk_boundary
    client.artifacts.list.return_value = [
        overview_row(),
        overview_row(id="overview-two"),
        overview_row(source_ids=["source-one"]),
    ]
    rows = await bridge.list_artifacts("notebook-one")
    assert [(row.id, row.remote_source_ids) for row in rows] == [
        ("overview-one", ["source-one"]),
        ("overview-two", ["source-one"]),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "patch",
    [
        {"id": "   "},
        {"source_ids": "source-two"},
        {"source_ids": [""]},
        {"title": "Conflicting overview"},
        {"source_ids": ["source-two"]},
        {"status_str": "failed"},
    ],
)
async def test_ambiguous_artifact_identity_and_source_membership_are_rejected(
    sdk_boundary, patch
):
    bridge, _, client, _ = sdk_boundary
    client.artifacts.list.return_value = [overview_row(), overview_row(**patch)]
    with pytest.raises(BridgeError) as failure:
        await bridge.list_artifacts("notebook-one")
    assert failure.value.code == "REMOTE_SCHEMA_CHANGED"
    matrix = {item.name: item for item in (await bridge.capabilities()).operations}
    assert matrix["list_artifacts"].last_verified_at is None


@pytest.mark.asyncio
@pytest.mark.parametrize("flag", ["false", "processing", 1, 0, None])
async def test_non_boolean_upload_readiness_is_not_a_confirmed_submission(
    sdk_boundary, flag
):
    bridge, _, client, activity = sdk_boundary
    client.sources.add_file.return_value = SimpleNamespace(
        id="source-one", is_ready=flag
    )
    with pytest.raises(BridgeError) as failure:
        await bridge.upload_source(
            UploadSourceRequest(
                remote_notebook_id="notebook-one",
                source_version_id="version-one",
                file_path="unused.txt",
                mime_type="text/plain",
                title="Notes",
            )
        )
    assert failure.value.code == "REMOTE_SCHEMA_CHANGED"
    assert failure.value.submission_state == "unknown"
    assert activity == ["open", "close"]
    client.sources.add_file.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["notebook", "upload", "audio"])
async def test_blank_remote_submission_identity_is_never_confirmed(
    sdk_boundary, operation
):
    bridge, _, client, activity = sdk_boundary
    if operation == "notebook":
        submit = client.notebooks.create
        submit.return_value = SimpleNamespace(id=" \t ")
        call = bridge.create_notebook(CreateNotebookRequest(title="Notes"))
    elif operation == "upload":
        submit = client.sources.add_file
        submit.return_value = SimpleNamespace(id=" \t ", is_ready=True)
        call = bridge.upload_source(
            UploadSourceRequest(
                remote_notebook_id="notebook-one",
                source_version_id="version-one",
                file_path="unused.txt",
                mime_type="text/plain",
                title="Notes",
            )
        )
    else:
        submit = client.artifacts.generate_audio
        submit.return_value = SimpleNamespace(task_id=" \t ", status="ready")
        call = bridge.generate_audio(
            AudioRequest(
                remote_notebook_id="notebook-one", remote_source_ids=["source-one"]
            )
        )
    with pytest.raises(BridgeError) as failure:
        await call
    assert failure.value.code == "REMOTE_SCHEMA_CHANGED"
    assert failure.value.submission_state == "unknown"
    assert activity == ["open", "close"]
    submit.assert_awaited_once()
