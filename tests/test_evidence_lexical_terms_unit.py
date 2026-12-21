"""Deterministic search scoring for ordinary notebook evidence excerpts."""

import pytest

from api.evidence_service import _lexical_score, _terms


@pytest.mark.parametrize(
    ("question", "passage", "unrelated"),
    [
        (
            "ひずみはどうやってはかる",
            "実験ではセンサーでひずみを測る。",
            "温度の記録です。",
        ),
        (
            "センサーのお手入れ方法",
            "まずセンサーのほこりを除く。",
            "電源を確認し、電圧を記録した。",
        ),
        (
            "ｻｰﾎﾞをどうちょうせいする",
            "サーボはこの手順で調整できる。",
            "この節では熱の移動を説明します。",
        ),
    ],
)
def test_japanese_question_can_find_a_nonverbatim_passage(question, passage, unrelated):
    normalized, terms = _terms(question)
    assert normalized not in passage
    assert _lexical_score(normalized, terms, passage) > 0
    assert _lexical_score(normalized, terms, passage) > _lexical_score(
        normalized, terms, unrelated
    )


def test_existing_chinese_and_english_query_keeps_the_same_terms():
    normalized, terms = _terms("ＧＴＥＰ 电力系统")
    assert normalized == "gtep 电力系统"
    assert terms == {"gtep", "电力", "力系", "系统"}


def test_matching_the_whole_query_still_scores_above_a_paraphrase():
    normalized, terms = _terms("センサーの校正")
    assert _lexical_score(normalized, terms, "第2節 センサーの校正") > _lexical_score(
        normalized, terms, "センサーを校正する手順"
    )
