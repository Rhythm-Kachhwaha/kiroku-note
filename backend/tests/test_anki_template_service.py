"""Tests for Anki card template compiler, persistence, and AnkiConnect model sync."""
from __future__ import annotations

from unittest.mock import MagicMock, patch

from app.services.anki_connect import AnkiConnectService, AnkiConnectionError
from app.services.anki_template_service import (
    KIROKU_FIELDS,
    KIROKU_MODEL_NAME,
    compile_template,
    default_template_config,
    sync_template_to_anki,
)


def test_compile_template_visual_mode_excludes_pitch_accent():
    cfg = default_template_config()
    compiled = compile_template(cfg)
    assert "kiroku-card" in compiled["front_html"]
    assert "kiroku-card" in compiled["back_html"]
    assert "--kiroku-accent" in compiled["css"]
    assert "PitchAccent" not in compiled["front_html"]
    assert "PitchAccent" not in compiled["back_html"]
    assert "PitchAccent" not in KIROKU_FIELDS


def test_compile_template_custom_mode_uses_raw_html_and_css():
    cfg = default_template_config()
    cfg["customMode"] = True
    cfg["customFrontHtml"] = "<div>{{Word}}</div>"
    cfg["customBackHtml"] = "<div>{{Meaning}}</div>"
    cfg["customCss"] = ".card { color: red; }"
    compiled = compile_template(cfg)
    assert compiled["front_html"] == "<div>{{Word}}</div>"
    assert compiled["back_html"] == "<div>{{Meaning}}</div>"
    assert compiled["css"] == ".card { color: red; }"


def test_ensure_kiroku_model_creates_when_missing():
    service = AnkiConnectService()
    with patch.object(service, "get_model_names", return_value=["Basic"]), patch.object(
        service, "create_model", return_value={"id": 1}
    ) as mock_create:
        action = service.ensure_kiroku_model(
            model_name=KIROKU_MODEL_NAME,
            fields=KIROKU_FIELDS,
            css=".card {}",
            front_html="<div>F</div>",
            back_html="<div>B</div>",
        )
    assert action == "created"
    mock_create.assert_called_once()


def test_ensure_kiroku_model_updates_when_exists():
    service = AnkiConnectService()
    with patch.object(service, "get_model_names", return_value=["Basic", KIROKU_MODEL_NAME]), patch.object(
        service, "update_model_templates"
    ) as mock_tpl, patch.object(service, "update_model_styling") as mock_css:
        action = service.ensure_kiroku_model(
            model_name=KIROKU_MODEL_NAME,
            fields=KIROKU_FIELDS,
            css=".card {}",
            front_html="<div>F</div>",
            back_html="<div>B</div>",
        )
    assert action == "updated"
    mock_tpl.assert_called_once()
    mock_css.assert_called_once()


def test_sync_template_to_anki_handles_offline_anki(tmp_path, monkeypatch):
    monkeypatch.setenv("KIROKU_DB_PATH", str(tmp_path / "kiroku.db"))
    mock_anki = MagicMock()
    mock_anki.ensure_kiroku_model.side_effect = AnkiConnectionError("AnkiConnect offline")
    with patch("app.services.anki_template_service.AnkiConnectService", return_value=mock_anki):
        result = sync_template_to_anki(default_template_config())
    assert result["synced"] is False
    assert "offline" in result["error"].lower()


def test_resolve_note_model_prefers_kiroku_when_present():
    service = AnkiConnectService()
    with patch.object(service, "get_model_names", return_value=["Basic", "Kiroku"]), patch.object(
        service, "get_model_field_names", return_value=KIROKU_FIELDS
    ):
        model_name, fields = service.resolve_note_model()
    assert model_name == "Kiroku"
    assert fields == KIROKU_FIELDS


def test_map_card_to_fields_populates_kiroku_fields():
    service = AnkiConnectService()
    sample_card = {
        "expression": "食べる",
        "reading": "たべる",
        "meaning": "to eat",
        "example_sentence": "毎日ご飯を食べる。",
        "example_translation": "I eat rice every day.",
        "notes": "Common N5 verb",
        "hint": "Daily action",
        "jlpt_level": "N5",
    }
    mapped = service.map_card_to_fields(sample_card, KIROKU_FIELDS)
    assert mapped.get("Word") == "食べる"
    assert mapped.get("Meaning")
    assert mapped.get("Sentence")
    assert mapped.get("SentenceTranslation") == "I eat rice every day."
    assert mapped.get("Notes") == "Common N5 verb"
