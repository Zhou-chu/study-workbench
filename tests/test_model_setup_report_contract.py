"""Import/report contracts without browser, preview subprocess or report writes."""

import ast
import importlib.util
import json
from pathlib import Path
from types import ModuleType
from unittest.mock import Mock

import pytest

SCRIPT = Path(__file__).parents[1] / "apps/web/scripts/model-setup-journey-review.py"


@pytest.fixture
def review(monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("Import must not launch a review")

    monkeypatch.setattr("subprocess.Popen", forbidden)
    monkeypatch.setattr("socket.socket", forbidden)
    spec = importlib.util.spec_from_file_location("review_report_contract", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def initial_report(review: ModuleType) -> dict[str, object]:
    """Evaluate only the exact existing report literal, never run_review."""
    tree = ast.parse(SCRIPT.read_text())
    function = next(
        n
        for n in tree.body
        if isinstance(n, ast.FunctionDef) and n.name == "run_review"
    )
    assignment = next(
        n
        for n in function.body
        if isinstance(n, ast.Assign)
        and any(isinstance(t, ast.Name) and t.id == "report" for t in n.targets)
    )
    value = eval(
        compile(ast.Expression(assignment.value), str(SCRIPT), "eval"), vars(review)
    )
    assert isinstance(value, dict)
    return value


def test_import_leaves_child_runtime_state_uninitialized(review: ModuleType) -> None:
    assert "report" not in vars(review)
    assert "OUT" not in vars(review)
    assert "expect" not in vars(review)
    assert "sync_playwright" not in vars(review)
    assert "report" in review.__annotations__ and "OUT" in review.__annotations__


def test_initial_report_keys_match_required_schema_and_json_shape(
    review: ModuleType,
) -> None:
    value = initial_report(review)
    assert set(value) == review.ReviewReport.__required_keys__
    assert not review.ReviewReport.__optional_keys__ & set(value)
    assert value["results"] == [] and value["network"] == []
    assert value["failures"] == [] and value["source_files"] == {}
    assert json.loads(json.dumps(value)) == value


def test_failure_appends_original_serializable_contract(
    review: ModuleType, monkeypatch: pytest.MonkeyPatch
) -> None:
    value = initial_report(review)
    monkeypatch.setattr(review, "report", value, raising=False)
    review.failure("synthetic-case", ValueError("synthetic detail"))
    assert value["failures"] == [
        {"case": "synthetic-case", "detail": "synthetic detail"}
    ]
    assert json.loads(json.dumps(value))["failures"] == value["failures"]


@pytest.mark.parametrize(
    ("focus", "failure_reason"),
    [
        ({"label": "target", "visibleFocus": True, "outlineWidth": "2px"}, None),
        ({"label": "other", "visibleFocus": True, "outlineWidth": "2px"}, "target"),
        ({"label": "target", "visibleFocus": False, "outlineWidth": "2px"}, "outline"),
        ({"label": "target", "visibleFocus": True, "outlineWidth": "1px"}, "outline"),
        ({"label": "target", "visibleFocus": True, "outlineWidth": "nanpx"}, "outline"),
    ],
)
def test_keyboard_focus_requires_expected_label_and_visible_outline(
    review: ModuleType, focus: dict[str, object], failure_reason: str | None
) -> None:
    if failure_reason is None:
        review.require_keyboard_focus(focus, "target")
    else:
        with pytest.raises(ValueError, match=failure_reason):
            review.require_keyboard_focus(focus, "target")


def test_keyboard_review_rejects_mutating_requests_only_in_its_own_case(
    review: ModuleType,
) -> None:
    records = [
        {"case": "keyboard", "method": "GET"},
        {"case": "other", "method": "POST"},
    ]
    review.require_read_only_case(records, "keyboard")
    with pytest.raises(ValueError, match="keyboard.*POST"):
        review.require_read_only_case(
            [*records, {"case": "keyboard", "method": "POST"}], "keyboard"
        )


def test_unconfirmed_result_review_rejects_rendered_internal_detail(
    review: ModuleType,
) -> None:
    review.require_suppressed_model_details("Model status has not been confirmed")
    with pytest.raises(ValueError, match="internal model details") as error:
        review.require_suppressed_model_details(
            "Model status is unknown: synthetic-private-response-details"
        )
    assert "synthetic-private-response-details" not in str(error.value)


@pytest.mark.parametrize("issue", [None, "overflow", "language"])
def test_capture_keeps_result_fields_and_failure_contract_without_files(
    review: ModuleType, monkeypatch: pytest.MonkeyPatch, issue: str | None
) -> None:
    value = initial_report(review)
    monkeypatch.setattr(review, "report", value, raising=False)
    monkeypatch.setattr(review, "OUT", review.ROOT / "synthetic-report", raising=False)
    monkeypatch.setattr(review, "BASELINE", True)
    metrics = {
        "width": 390,
        "documentWidth": 390,
        "overflow": issue == "overflow",
        "theme": "light",
        "language": "en" if issue == "language" else "zh-CN",
        "outliers": [],
    }
    page = Mock()
    page.evaluate.side_effect = [None, metrics]
    review.capture(page, "case", "empty", 390, "light")
    results = value["results"]
    assert isinstance(results, list) and len(results) == 1
    row = results[0]
    assert row["tag"] == "case" and row["scenario"] == "empty"
    assert row["full_screenshot"] == "synthetic-report/case-full.png"
    assert row["viewport_screenshot"] == "synthetic-report/case-viewport.png"
    assert row["guide_screenshot"] is None and row["guide_clip_note"] is None
    assert row["text_scale"] == 1 and row["width"] == 390
    assert page.screenshot.call_count == 2
    failures = value["failures"]
    assert isinstance(failures, list)
    assert len(failures) == (0 if issue is None else 1)
    assert json.loads(json.dumps(value)) == value


def test_model_setup_scenarios_do_not_share_mutable_browser_fixtures(
    review: ModuleType,
) -> None:
    saved = review.state_for("saved_unregistered")
    defaults = review.state_for("old_default")
    saved["credentials"][0]["modalities"].append("embedding")
    defaults["models"][0]["name"] = "Changed in another browser scenario"
    defaults["defaults"]["default_chat_model"] = None

    pending = review.state_for("multiple_pending")
    assert [row["modalities"] for row in pending["credentials"]] == [
        ["language"],
        ["language"],
    ]
    fresh = review.state_for("old_default")
    assert fresh["models"][0]["name"] == "OpenAI 原有聊天模型"
    assert fresh["defaults"]["default_chat_model"] == "model:openai"


@pytest.mark.parametrize(
    "violation", [None, "wrong_label", "wrong_link_count", "write"]
)
def test_model_setup_keyboard_navigation_checks_survive_optimization(
    review: ModuleType, tmp_path: Path, violation: str | None
) -> None:
    tree = ast.parse(SCRIPT.read_text())
    navigation = next(
        node
        for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == "check_navigation"
    )
    page = Mock()
    next_link = Mock()
    next_link.inner_text.return_value = (
        "错误操作" if violation == "wrong_label" else "查看待注册配置"
    )
    next_link.get_attribute.return_value = "#credentials"
    target = Mock()
    target.get_by_role.return_value.count.return_value = (
        1 if violation == "wrong_link_count" else 2
    )
    page.locator.side_effect = [Mock(first=next_link), target]
    data = {"network": [{"method": "GET"}]}
    if violation == "write":
        page.keyboard.press.side_effect = lambda _key: data["network"].append(
            {"method": "PUT"}
        )
    namespace = {**vars(review), "report": data, "OUT": tmp_path, "expect": Mock()}
    exec(
        compile(ast.Module([navigation], []), str(SCRIPT), "exec", optimize=2),
        namespace,
    )

    if violation is not None:
        with pytest.raises(
            ValueError,
            match={
                "wrong_label": "unexpected action",
                "wrong_link_count": "two pending links",
                "write": "unexpected write",
            }[violation],
        ):
            namespace["check_navigation"](page, "case", "multiple_pending")
        page.screenshot.assert_not_called()
    else:
        assert namespace["check_navigation"](page, "case", "multiple_pending") == {
            "label": "查看待注册配置",
            "href": "#credentials",
            "target_focus": True,
            "automatic_non_get": 0,
        }
        namespace["expect"].assert_called_once_with(target)
        page.screenshot.assert_called_once()


@pytest.mark.parametrize(
    "before,after", [("14px", "28px"), ("14px", "14px"), ("0px", "0px")]
)
def test_text_scaling_gate_survives_optimization(
    review: ModuleType, before: str, after: str
) -> None:
    function = next(
        node
        for node in ast.parse(SCRIPT.read_text()).body
        if isinstance(node, ast.FunctionDef) and node.name == "enlarge_text"
    )
    namespace = dict(vars(review))
    exec(
        compile(ast.Module([function], []), str(SCRIPT), "exec", optimize=2), namespace
    )
    page = Mock()
    page.locator.return_value.first.evaluate.side_effect = [before, after]

    if after == "28px":
        result = namespace["enlarge_text"](page)
        assert (result["before"], result["after"]) == (before, after)
    else:
        with pytest.raises(ValueError, match="200% text scaling"):
            namespace["enlarge_text"](page)


@pytest.mark.parametrize(
    ("scenario", "method", "path", "confirmed", "decision", "status"),
    [
        ("metadata_failure", "GET", "/api/models", False, "synthetic_api_503", 503),
        (
            "unknown_write",
            "PUT",
            "/api/models/defaults",
            True,
            "synthetic_uncertain_write",
            503,
        ),
        (
            "rate_limit_receipt",
            "POST",
            "/api/models/model:deepseek/test",
            True,
            "synthetic_api",
            200,
        ),
        (
            "unknown_write",
            "PUT",
            "/api/models/defaults",
            False,
            "unexpected_api_blocked",
            405,
        ),
        ("empty", "PUT", "/api/models/defaults", True, "unexpected_api_blocked", 405),
        ("empty", "POST", "/api/models", True, "unexpected_api_blocked", 405),
        ("empty", "GET", "/api/unregistered", False, "unexpected_api_blocked", 404),
    ],
)
def test_synthetic_model_review_admits_only_the_current_confirmed_action(
    review: ModuleType,
    scenario: str,
    method: str,
    path: str,
    confirmed: bool,
    decision: str,
    status: int,
) -> None:
    state = review.state_for(scenario)
    result = review.synthetic_model_api(path, method, scenario, state, confirmed)
    assert (result[0], result[1]) == (decision, status)
    assert state == review.state_for(scenario)


def test_synthetic_defaults_read_preserves_the_active_fixture(
    review: ModuleType,
) -> None:
    state = review.state_for("old_default")
    assert review.synthetic_model_api(
        "/api/models/defaults", "GET", "old_default", state, False
    ) == ("synthetic_api", 200, state["defaults"])
