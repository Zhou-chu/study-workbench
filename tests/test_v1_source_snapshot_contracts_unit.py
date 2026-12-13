"""Pure source snapshot request/receipt contracts, with no router or storage."""

import hashlib

import pytest
from pydantic import TypeAdapter, ValidationError

from api.source_snapshot_contracts import (
    NoteSnapshotRequest,
    SnapshotCommitRejected,
    SnapshotCommitUnknown,
    SnapshotProblemResponse,
    SourceSnapshotRequest,
    SourceSnapshotResponse,
    TurnSnapshotRequest,
)
from open_notebook.exceptions import DatabaseOperationError

REQUEST: TypeAdapter[NoteSnapshotRequest | TurnSnapshotRequest] = TypeAdapter(
    SourceSnapshotRequest
)
NOTE = {
    "origin_kind": "note",
    "note_id": "note:field-notes",
    "expected_revision": 2,
    "idempotency_key": "save-once",
}
TURN = {"origin_kind": "turn", "turn_id": "turn:answer", "idempotency_key": "save-once"}


@pytest.mark.parametrize(
    ("payload", "request_class"),
    [(NOTE, NoteSnapshotRequest), (TURN, TurnSnapshotRequest)],
)
def test_sources_snapshot_request_selects_exact_origin(payload, request_class):
    request = REQUEST.validate_python(payload)
    assert type(request) is request_class
    assert request.model_dump() == payload


@pytest.mark.parametrize("revision", [True, 0, "2", 2.0])
def test_snapshot_never_coerces_a_stale_or_ambiguous_note_revision(revision):
    with pytest.raises(ValidationError) as error:
        REQUEST.validate_python({**NOTE, "expected_revision": revision})
    assert error.value.errors()[0]["loc"] == ("note", "expected_revision")


@pytest.mark.parametrize(
    "payload",
    [
        {**NOTE, "turn_id": "unrelated"},
        {**TURN, "expected_revision": 2},
        {**TURN, "idempotency_key": ""},
        {**TURN, "origin_kind": "notebook"},
    ],
)
def test_snapshot_rejects_conflicting_or_missing_identity(payload):
    with pytest.raises(ValidationError):
        REQUEST.validate_python(payload)


def test_snapshot_receipt_keeps_document_lineage_without_claiming_an_embedding():
    digest = hashlib.sha256("可核对的原文".encode()).hexdigest()
    receipt = SourceSnapshotResponse.model_validate(
        {
            "source_id": "source:one",
            "source_version_id": "version:one",
            "job_id": "job:one",
            "existing": True,
            "provenance": {
                "origin_kind": "note",
                "origin_id": NOTE["note_id"],
                "note_revision": NOTE["expected_revision"],
                "origin_title": "简报",
                "authorship": "human",
                "captured_at": "2026-12-13T07:00:00Z",
                "content_sha256": digest,
            },
        }
    )
    assert receipt.status == "ready" and receipt.existing
    assert receipt.embedding_status == "not_requested"
    assert receipt.provenance.content_sha256 == digest
    assert receipt.provenance.note_revision == NOTE["expected_revision"]
    assert (
        SourceSnapshotResponse.model_validate_json(receipt.model_dump_json()) == receipt
    )


def test_lost_snapshot_acknowledgement_is_not_a_definitive_rejection():
    unknown = SnapshotCommitUnknown()
    assert (unknown.code, unknown.status) == ("SNAPSHOT_COMMIT_UNKNOWN", 503)
    assert not isinstance(unknown, DatabaseOperationError)
    assert isinstance(SnapshotCommitRejected(), DatabaseOperationError)
    response = SnapshotProblemResponse.model_validate(
        {"detail": {"code": unknown.code}}
    )
    assert response.detail.code == "SNAPSHOT_COMMIT_UNKNOWN"
    with pytest.raises(ValidationError):
        SnapshotProblemResponse.model_validate({"detail": {"code": "UNRECOGNIZED"}})
