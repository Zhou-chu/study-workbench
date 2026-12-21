from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from loguru import logger

from api.models import SettingsUpdate
from api.routers import settings

pytestmark = pytest.mark.asyncio


@pytest.fixture
def saved_settings(monkeypatch):
    stored = SimpleNamespace(
        default_content_processing_engine_doc="docling",
        default_content_processing_engine_url="simple",
        default_embedding_option="ask",
        auto_delete_files="no",
        docling_ocr=True,
        docling_formulas=True,
        docling_vision=False,
        youtube_preferred_languages=["zh"],
        update=AsyncMock(),
    )
    monkeypatch.setattr(
        settings.ContentSettings, "get_instance", AsyncMock(return_value=stored)
    )
    return stored


async def test_partial_update_preserves_untouched_settings_and_returns_saved_values(
    saved_settings,
):
    before = await settings.get_settings()
    after = await settings.update_settings(
        SettingsUpdate(
            docling_ocr=False,
            youtube_preferred_languages=[],
            default_embedding_option="always",
        )
    )
    readback = await settings.get_settings()
    saved_settings.update.assert_awaited_once_with()
    assert before.docling_ocr is True
    assert after == readback
    assert after.model_dump() == {
        **before.model_dump(),
        "docling_ocr": False,
        "youtube_preferred_languages": [],
        "default_embedding_option": "always",
    }


async def test_validation_error_retains_actionable_feedback(saved_settings):
    saved_settings.update.side_effect = settings.InvalidInputError(
        "Choose a supported processing engine."
    )
    with pytest.raises(settings.HTTPException) as exc:
        await settings.update_settings(
            SettingsUpdate(default_content_processing_engine_doc="other")
        )
    assert exc.value.status_code == 400
    assert exc.value.detail == "Choose a supported processing engine."


@pytest.mark.parametrize(
    ("name", "operation", "detail"),
    [
        ("read", "settings_read", "Error fetching settings"),
        ("update", "settings_update", "Error updating settings"),
    ],
)
async def test_settings_failures_report_only_operation_category(
    name, operation, detail, saved_settings, monkeypatch
):
    message = "internal test diagnostic"
    error = RuntimeError(message)
    if name == "read":
        monkeypatch.setattr(
            settings.ContentSettings, "get_instance", AsyncMock(side_effect=error)
        )
    else:
        saved_settings.update.side_effect = error
    logs: list[str] = []
    sink = logger.add(lambda entry: logs.append(str(entry)))
    try:
        with pytest.raises(settings.HTTPException) as exc:
            if name == "read":
                await settings.get_settings()
            else:
                await settings.update_settings(SettingsUpdate(docling_vision=True))
    finally:
        logger.remove(sink)
    assert exc.value.status_code == 500
    assert exc.value.detail == detail
    assert any(
        f"operation={operation}" in line and "RuntimeError" in line for line in logs
    )
    assert not any(message in line for line in logs)
