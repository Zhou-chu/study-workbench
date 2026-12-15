import importlib

import pytest
from v1_notebooklm_helpers import FakeBridge, MemoryStore


def service(store=None, bridge=None, **kwargs):
    try:
        cls = importlib.import_module("api.notebooklm_service").NotebookLMService
    except ModuleNotFoundError:
        pytest.fail("Durable NotebookLM jobs not implemented")
    return cls(
        store=store or MemoryStore(),
        bridge=bridge or FakeBridge(),
        enqueue=None,
        **kwargs,
    )


def request(**changes):
    return {
        "remote_notebook_id": "remote",
        "remote_source_ids": ["a"],
        "language": "zh",
        **changes,
    }


@pytest.mark.asyncio
async def test_audio_completion_downloads_verified_asset_without_generating_again(
    tmp_path,
):
    import hashlib
    from pathlib import Path

    from open_notebook.integrations.notebooklm.contracts import DownloadedAsset

    class DownloadBridge(FakeBridge):
        async def download_artifact(self, request):
            assert request.remote_artifact_id == "audio-1"
            path = Path(request.output_path).with_suffix(".mp3")
            path.parent.mkdir(parents=True, exist_ok=True)
            body = b"ID3real audio fixture"
            path.write_bytes(body)
            return DownloadedAsset(
                path=str(path),
                mime_type="audio/mpeg",
                byte_size=len(body),
                sha256=hashlib.sha256(body).hexdigest(),
            )

    bridge = DownloadBridge()
    bridge.artifact_status = "ready"
    app = service(bridge=bridge, data_root=tmp_path)
    job = await app.create_job("notebook:local", "audio", request(), "download-ready")
    await app.run_job(job["job_id"])
    done = await app.poll_job(job["job_id"])
    assert done["state"] == "succeeded"
    assert done["result"]["downloaded"] is True
    asset = done["result"]["artifact"]
    assert asset["file_path"].endswith(".mp3")
    assert (tmp_path / asset["file_path"]).exists()
    assert bridge.audio_calls == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("receipt", ["valid", "shorter", "longer", "wrong digest"])
async def test_audio_download_verifies_disk_bytes_before_recording_artifact(
    tmp_path, monkeypatch, receipt
):
    import hashlib
    import threading
    from pathlib import Path
    from types import SimpleNamespace as NS
    from typing import Any
    from unittest.mock import AsyncMock

    from open_notebook.integrations.notebooklm.contracts import BridgeError

    bridge = FakeBridge()
    app = service(bridge=bridge, data_root=tmp_path)
    real_audio = b"ID3" + b"audio" * 440_000
    path = tmp_path / "artifacts" / "synthetic.mp3"
    path.parent.mkdir()
    path.write_bytes(real_audio)
    loop_thread = threading.get_ident()
    original_open = Path.open
    opened = []

    def checked_open(candidate, *args, **kwargs):
        if candidate == path:
            assert threading.get_ident() != loop_thread
            opened.append(candidate)
        return original_open(candidate, *args, **kwargs)

    def forbid_whole_read(candidate):
        pytest.fail("verification must not read a whole audio file into memory")

    monkeypatch.setattr(Path, "open", checked_open)
    monkeypatch.setattr(Path, "read_bytes", forbid_whole_read)
    size = len(real_audio) + {"shorter": -1, "longer": 1}.get(receipt, 0)
    digest = (
        "0" * 64
        if receipt == "wrong digest"
        else hashlib.sha256(real_audio).hexdigest()
    )
    bridge.download_artifact = AsyncMock(
        return_value=NS(
            path=str(path), byte_size=size, sha256=digest, mime_type="audio/mpeg"
        )
    )
    job: dict[str, Any] = {
        "job_id": "job:download-fixture",
        "provider": "notebooklm",
        "notebook_id": "notebook:local",
        "operation": "download",
        "remote_task_id": "audio-existing",
        "request_snapshot": {"remote_notebook_id": "remote"},
    }
    await app.store.put("job", job["job_id"], job)
    if receipt == "valid":
        await app._download(job)
        assert job["state"] == "succeeded"
        assert job["result"]["artifact"]["byte_size"] == size
        assert job["result"]["artifact"]["file_path"] == "artifacts/synthetic.mp3"
        assert len(opened) == 1
    else:
        with pytest.raises(BridgeError) as failure:
            await app._download(job)
        assert failure.value.code == "ARTIFACT_INTEGRITY"
        assert await app.store.list("artifact") == []


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["valid", "missing", "changed", "unsupported"])
async def test_worker_reuse_verifies_existing_local_asset(tmp_path, state):
    import hashlib
    from unittest.mock import AsyncMock
    from uuid import NAMESPACE_URL, uuid5

    from open_notebook.integrations.notebooklm.contracts import BridgeError

    bridge = FakeBridge()
    bridge.download_artifact = AsyncMock()
    app = service(bridge=bridge, data_root=tmp_path)
    job = await app.create_job("notebook:local", "audio", request(), "existing-audio")
    artifact_id = "artifact_" + str(uuid5(NAMESPACE_URL, job["job_id"]))
    path = tmp_path / "artifacts" / artifact_id / "audio.mp3"
    path.parent.mkdir(parents=True)
    audio = b"ID3synthetic"
    if state != "missing":
        path.write_bytes(audio if state != "changed" else b"x" * len(audio))
    record = {
        "artifact_id": artifact_id,
        "file_path": str(path.relative_to(tmp_path))
        if state != "unsupported"
        else None,
        "byte_size": len(audio),
        "sha256": hashlib.sha256(audio).hexdigest(),
    }
    await app.store.put("artifact", artifact_id, record)
    job["remote_task_id"] = "existing-remote"
    if state == "valid":
        await app._download(job)
        assert job["state"] == "succeeded"
        assert job["result"]["artifact"] == record
    else:
        with pytest.raises(BridgeError) as failure:
            await app._download(job)
        assert failure.value.code == "ARTIFACT_INTEGRITY"
        assert (await app.job(job["job_id"]))["state"] != "succeeded"
        assert await app.store.get("artifact", artifact_id) == record
    bridge.download_artifact.assert_not_called()
