"""Language picker projection without HTTP or installed locale datasets."""

from types import SimpleNamespace

import pytest

from api.routers import languages as subject


@pytest.mark.asyncio
async def test_language_picker_deduplicates_defaults_and_sorts_regional_names(
    monkeypatch,
):
    countries = [
        SimpleNamespace(alpha_2="pt", name="Portuguese"),
        SimpleNamespace(alpha_2="en", name="English"),
        SimpleNamespace(alpha_2="en", name="Duplicate English"),
        SimpleNamespace(name="Three-letter language"),
        SimpleNamespace(alpha_2="cy", name="Welsh"),
    ]
    variants = {
        "pt_Latn_BR": ("pt", "BR", "Portuguese (Brazil)"),
        "en_Latn_US": ("en", "US", "English (United States)"),
        "pt_BR": ("pt", "BR", "Portuguese (Brazil)"),
        "pt_PT": ("pt", "PT", "Portuguese (Portugal)"),
        "en_GB": ("en", "GB", "English (United Kingdom)"),
    }

    def parse(locale):
        language, territory, label = variants[locale]
        return SimpleNamespace(
            language=language, territory=territory, get_display_name=lambda _lang: label
        )

    monkeypatch.setattr(subject, "pycountry", SimpleNamespace(languages=countries))
    monkeypatch.setattr(subject, "Locale", SimpleNamespace(parse=parse))
    monkeypatch.setattr(
        subject, "get_global", lambda _key: {"pt": "pt_Latn_BR", "en": "en_Latn_US"}
    )
    monkeypatch.setattr(subject, "_EXTRA_VARIANTS", ["pt_BR", "pt_PT", "en_GB"])
    assert [(item.code, item.name) for item in await subject.list_languages()] == [
        ("en-GB", "English (United Kingdom)"),
        ("en-US", "English (United States)"),
        ("pt-BR", "Portuguese (Brazil)"),
        ("pt-PT", "Portuguese (Portugal)"),
        ("cy", "Welsh"),
    ]


@pytest.mark.asyncio
async def test_language_picker_falls_back_when_locale_data_is_missing(monkeypatch):
    languages = [
        SimpleNamespace(alpha_2="fr", name="French"),
        SimpleNamespace(alpha_2="fr", name="Duplicate French"),
        SimpleNamespace(alpha_2="ja", name="Japanese"),
    ]

    def parse(locale):
        if locale == "fr_Latn":
            return SimpleNamespace(language="fr", territory=None)
        raise ValueError("invalid fixture locale")

    monkeypatch.setattr(subject, "pycountry", SimpleNamespace(languages=languages))
    monkeypatch.setattr(subject, "Locale", SimpleNamespace(parse=parse))
    monkeypatch.setattr(
        subject, "get_global", lambda _key: {"fr": "fr_Latn", "ja": "invalid"}
    )
    monkeypatch.setattr(subject, "_EXTRA_VARIANTS", ["invalid_variant"])
    assert [(item.code, item.name) for item in await subject.list_languages()] == [
        ("fr", "French"),
        ("ja", "Japanese"),
    ]
