"""In-memory evidence record limit without ingestion or parser subprocess."""

import pytest


def test_evidence_record_limit_is_opt_in_and_never_truncates():
    from api.evidence_service import build_evidence_records, parse_text_bytes
    from open_notebook.exceptions import InvalidInputError

    version = {
        "origin": "derived_snapshot",
        "source_version_id": "sv_bounded",
        "notebook_id": "notebook:one",
        "source_title": "Small paragraphs",
    }
    blocks = parse_text_bytes("\n\n".join(["tiny"] * 1001).encode(), 1024 * 1024)[
        "blocks"
    ]
    assert len(build_evidence_records(version, "ex_bounded", blocks)) == 1001
    with pytest.raises(InvalidInputError, match="EVIDENCE_LIMIT"):
        build_evidence_records(version, "ex_bounded", blocks, max_records=1000)


@pytest.mark.parametrize(
    ("origin", "mime_type", "kind", "page"),
    [
        ("upload", "application/pdf", "pdf_text", 4),
        ("upload", "text/plain", "text", None),
        ("derived_snapshot", "application/pdf", "derived_snapshot", 0),
        ("web_snapshot", "text/plain", "remote_text_snapshot", None),
        ("remote_text_snapshot", "text/plain", "remote_text_snapshot", None),
    ],
)
def test_retained_source_quotes_are_stable_and_use_original_unicode_offsets(
    origin, mime_type, kind, page
):
    import hashlib

    from api.evidence_service import build_evidence_records

    version = {
        "origin": origin,
        "mime_type": mime_type,
        "source_version_id": "sv_chapter",
        "notebook_id": "notebook:course",
        "source_title": "控制实验",
    }
    text = "  校准🧪 ＡＣ。\n\n  " + "电" * 1602 + "  "
    blocks = [{"block_id": "section", "page_index": page, "text": text}]

    records = build_evidence_records(version, "ex_chapter", blocks, max_records=3)

    assert [r["quote"] for r in records] == ["校准🧪 ＡＣ。", "电" * 1600, "电" * 2]
    assert all(r["evidence_kind"] == kind for r in records)
    for record in records:
        locator = record["locator"]
        assert locator["page_index"] == page
        assert locator["block_id"] == "section"
        assert record["quote"] == text[locator["start_offset"] : locator["end_offset"]]
        assert (
            record["quote_hash"] == hashlib.sha256(record["quote"].encode()).hexdigest()
        )
        assert record["source_title"] == "控制实验"
    assert len({r["evidence_id"] for r in records}) == 3
    assert build_evidence_records(version, "ex_chapter", blocks) == records
    alternate = build_evidence_records(version, "ex_other", blocks)
    assert {r["evidence_id"] for r in records}.isdisjoint(
        r["evidence_id"] for r in alternate
    )
