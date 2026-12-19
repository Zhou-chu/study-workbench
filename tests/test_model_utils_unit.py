from pydantic import BaseModel

from open_notebook.utils.model_utils import full_model_dump


class Segment(BaseModel):
    speaker: str
    text: str


class Transcript(BaseModel):
    segments: list[Segment]
    summary: str | None = None


def test_podcast_transcript_projects_nested_speaker_models_to_plain_fields():
    segment = Segment(speaker="主持人", text="第一段")
    receipt = full_model_dump(Transcript(segments=[segment]))

    assert receipt == {
        "segments": [{"speaker": "主持人", "text": "第一段"}],
        "summary": None,
    }
    segment.text = "重新录制"
    assert receipt["segments"][0]["text"] == "第一段"


def test_mixed_podcast_payload_keeps_dictionaries_lists_and_scalars():
    source_notes: list[str] = []
    payload = {
        "outline": [
            Segment(speaker="Host", text="Introduction"),
            {"notes": source_notes},
        ],
        "duration": 12,
        "title": "回顾",
        "audio": None,
    }

    result = full_model_dump(payload)
    assert result == {
        "outline": [{"speaker": "Host", "text": "Introduction"}, {"notes": []}],
        "duration": 12,
        "title": "回顾",
        "audio": None,
    }
    result["outline"][1]["notes"].append("only in receipt")
    assert source_notes == []
