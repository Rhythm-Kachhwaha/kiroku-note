"""Anki card template compiler, presets, persistence, and AnkiConnect sync."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from app.config import get_db_path
from app.services.anki_connect import AnkiConnectService, AnkiError

KIROKU_MODEL_NAME = "Kiroku"
KIROKU_CARD_NAME = "Kiroku Card"
KIROKU_FIELDS = [
    "Word",
    "Reading",
    "Furigana",
    "WordType",
    "JLPT",
    "Hint",
    "Meaning",
    "Sentence",
    "SentenceFurigana",
    "SentenceTranslation",
    "KanjiBreakdown",
    "Audio",
    "SentenceAudio",
    "Image",
    "Notes",
    "Tags",
]

PRESETS: dict[str, dict[str, Any]] = {
    "neo_brutalist": {
        "label": "Kiroku Neo-Brutalist",
        "description": "Sumi ink black, warm paper, vermilion stamp, and hard tactile shadows.",
        "theme": "dark",
        "accentColor": "#D94B38",
        "bgColor": "#0E0D0C",
        "cardBgColor": "#1C1B19",
        "textColor": "#F5F1E8",
        "mutedColor": "#A8A29E",
        "fontFamily": "'Noto Sans JP', 'Yu Gothic UI', sans-serif",
        "pcWordSize": 44,
        "pcSentenceSize": 22,
        "pcMeaningSize": 15,
        "mobileWordSize": 34,
        "mobileSentenceSize": 18,
        "mobileMeaningSize": 14,
        "furiganaMode": "hover",
        "alignment": "center",
        "borderRadius": 8,
        "definitionMaxHeight": 240,
        "frontFields": ["Word", "WordType", "JLPT", "Hint", "Sentence"],
        "backFields": ["Word", "WordType", "JLPT", "Reading", "Sentence", "SentenceTranslation", "Meaning", "KanjiBreakdown", "Image", "Notes"],
    },
    "minimal": {
        "label": "Midnight Minimal",
        "description": "Pitch-black OLED minimal card with crisp typography and aqua accents.",
        "theme": "dark",
        "accentColor": "#4FBBBC",
        "bgColor": "#000000",
        "cardBgColor": "#0D0D0D",
        "textColor": "#F5F1E8",
        "mutedColor": "#78716C",
        "fontFamily": "'Hiragino Sans', 'Noto Sans JP', sans-serif",
        "pcWordSize": 42,
        "pcSentenceSize": 20,
        "pcMeaningSize": 15,
        "mobileWordSize": 32,
        "mobileSentenceSize": 17,
        "mobileMeaningSize": 14,
        "furiganaMode": "hover",
        "alignment": "center",
        "borderRadius": 4,
        "definitionMaxHeight": 220,
        "frontFields": ["Word"],
        "backFields": ["Word", "Reading", "Meaning", "Sentence", "Audio", "Image", "Notes"],
    },
    "lapis": {
        "label": "Lapis Dark",
        "description": "Japanese sentence-mining card with hover furigana and scrollable glossary.",
        "theme": "dark",
        "accentColor": "#FF79C6",
        "bgColor": "#161821",
        "cardBgColor": "#1E2130",
        "textColor": "#EEF1F7",
        "mutedColor": "#94A3B8",
        "fontFamily": "'Noto Sans JP', 'Yu Gothic UI', 'Hiragino Sans', sans-serif",
        "pcWordSize": 42,
        "pcSentenceSize": 22,
        "pcMeaningSize": 15,
        "mobileWordSize": 32,
        "mobileSentenceSize": 18,
        "mobileMeaningSize": 14,
        "furiganaMode": "hover",
        "alignment": "center",
        "borderRadius": 14,
        "definitionMaxHeight": 240,
        "frontFields": ["Word", "WordType", "JLPT", "Hint", "Sentence"],
        "backFields": ["Word", "WordType", "JLPT", "Reading", "Sentence", "SentenceTranslation", "Meaning", "KanjiBreakdown", "Image", "Notes"],
    },
    "terminal": {
        "label": "Terminal Mono",
        "description": "High-contrast phosphor green & obsidian study card.",
        "theme": "dark",
        "accentColor": "#13E872",
        "bgColor": "#070B09",
        "cardBgColor": "#0F1713",
        "textColor": "#E2F5EA",
        "mutedColor": "#6EE7B7",
        "fontFamily": "'Noto Sans JP', ui-monospace, monospace",
        "pcWordSize": 40,
        "pcSentenceSize": 20,
        "pcMeaningSize": 14,
        "mobileWordSize": 30,
        "mobileSentenceSize": 17,
        "mobileMeaningSize": 13,
        "furiganaMode": "always",
        "alignment": "left",
        "borderRadius": 2,
        "definitionMaxHeight": 250,
        "frontFields": ["Word", "Sentence"],
        "backFields": ["Word", "Reading", "Meaning", "Sentence", "Audio", "Image", "Notes", "Tags"],
    },
}


def default_template_config() -> dict[str, Any]:
    """Return default Kiroku card template configuration."""
    base = dict(PRESETS["neo_brutalist"])
    base.update({
        "preset": "neo_brutalist",
        "customMode": False,
        "customFrontHtml": "",
        "customBackHtml": "",
        "customCss": "",
        "ankiSyncPending": False,
    })
    return base


def _config_path() -> Path:
    db_path = Path(get_db_path())
    return db_path.parent / "anki_template_config.json"


def load_template_config() -> dict[str, Any]:
    """Load persisted card template config, falling back to defaults."""
    path = _config_path()
    defaults = default_template_config()
    if not path.exists():
        return defaults
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            defaults.update(raw)
    except (OSError, ValueError):
        pass
    return defaults


def save_template_config(config: dict[str, Any]) -> dict[str, Any]:
    """Persist card template config to disk."""
    merged = default_template_config()
    merged.update(config)
    path = _config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(merged, indent=2, ensure_ascii=False), encoding="utf-8")
    return merged


def _render_field_block(field: str, furigana_mode: str, is_front: bool) -> str:
    if field == "Word":
        if furigana_mode == "hover":
            return "{{#Furigana}}<div class='kiroku-word kiroku-furi-hover'>{{furigana:Furigana}}</div>{{/Furigana}}{{^Furigana}}<div class='kiroku-word'>{{Word}}</div>{{/Furigana}}"
        if furigana_mode == "always":
            return "{{#Furigana}}<div class='kiroku-word'>{{furigana:Furigana}}</div>{{/Furigana}}{{^Furigana}}<div class='kiroku-word'>{{Word}}</div>{{/Furigana}}"
        return "<div class='kiroku-word'>{{Word}}</div>"
    if field == "Reading":
        return "{{#Reading}}<div class='kiroku-reading'>{{Reading}}</div>{{/Reading}}"
    if field == "WordType":
        return "{{#WordType}}<span class='kiroku-badge kiroku-badge-pos'>{{WordType}}</span>{{/WordType}}"
    if field == "JLPT":
        return "{{#JLPT}}<span class='kiroku-badge kiroku-badge-jlpt'>{{JLPT}}</span>{{/JLPT}}"
    if field == "Hint":
        return "{{#Hint}}<div class='kiroku-hint'>{{Hint}}</div>{{/Hint}}"
    if field == "Sentence":
        trans_inner = "{{#SentenceTranslation}}<div class='kiroku-sentence-trans'>{{SentenceTranslation}}</div>{{/SentenceTranslation}}" if not is_front else ""
        if furigana_mode == "hover":
            return f"{{{{#SentenceFurigana}}}}<div class='kiroku-sentence kiroku-furi-hover'>{{{{furigana:SentenceFurigana}}}}{trans_inner}</div>{{{{/SentenceFurigana}}}}{{{{^SentenceFurigana}}}}{{{{#Sentence}}}}<div class='kiroku-sentence kiroku-furi-hover'>{{{{Sentence}}}}{trans_inner}</div>{{{{/Sentence}}}}{{{{/SentenceFurigana}}}}"
        if furigana_mode == "always":
            return f"{{{{#SentenceFurigana}}}}<div class='kiroku-sentence'>{{{{furigana:SentenceFurigana}}}}{trans_inner}</div>{{{{/SentenceFurigana}}}}{{{{^SentenceFurigana}}}}{{{{#Sentence}}}}<div class='kiroku-sentence'>{{{{Sentence}}}}{trans_inner}</div>{{{{/Sentence}}}}{{{{/SentenceFurigana}}}}"
        return f"{{{{#Sentence}}}}<div class='kiroku-sentence'>{{{{Sentence}}}}{trans_inner}</div>{{{{/Sentence}}}}"
    if field == "SentenceTranslation":
        return "{{#SentenceTranslation}}<div class='kiroku-sentence-trans'>{{SentenceTranslation}}</div>{{/SentenceTranslation}}"
    if field == "Meaning":
        return "{{#Meaning}}<div class='kiroku-meaning-box'>{{Meaning}}</div>{{/Meaning}}"
    if field == "KanjiBreakdown":
        return "{{#KanjiBreakdown}}<div class='kiroku-kanji-box'>{{KanjiBreakdown}}</div>{{/KanjiBreakdown}}"
    if field == "Audio":
        return "{{#Audio}}<div class='kiroku-audio'>{{Audio}}</div>{{/Audio}}"
    if field == "SentenceAudio":
        return "{{#SentenceAudio}}<div class='kiroku-audio kiroku-audio-sentence'>{{SentenceAudio}}</div>{{/SentenceAudio}}"
    if field == "Image":
        return "{{#Image}}<div class='kiroku-image'>{{Image}}</div>{{/Image}}"
    if field == "Notes":
        return "{{#Notes}}<div class='kiroku-notes'>{{Notes}}</div>{{/Notes}}"
    if field == "Tags":
        return "{{#Tags}}<div class='kiroku-tags'>{{Tags}}</div>{{/Tags}}"
    return f"{{{{#{field}}}}}<div class='kiroku-extra'>{{{{{field}}}}}</div>{{{{/{field}}}}}"


def compile_template(config: dict[str, Any]) -> dict[str, str]:
    """Compile visual config (or custom raw HTML/CSS) into Front, Back, and CSS."""
    if config.get("customMode") and config.get("customFrontHtml") and config.get("customBackHtml"):
        return {
            "front_html": str(config["customFrontHtml"]),
            "back_html": str(config["customBackHtml"]),
            "css": str(config.get("customCss", "")),
        }

    furigana_mode = str(config.get("furiganaMode", "hover"))
    front_fields = list(config.get("frontFields") or ["Word", "Sentence", "Audio"])
    back_fields = list(config.get("backFields") or ["Word", "Reading", "Sentence", "Meaning", "Image", "Audio", "Notes"])

    def _join_blocks(fields: list[str], is_front: bool) -> str:
        parts: list[str] = []
        meta_buf: list[str] = []
        has_sentence = "Sentence" in fields
        for f in fields:
            if f == "SentenceTranslation" and has_sentence and not is_front:
                continue
            if f in ("WordType", "JLPT"):
                meta_buf.append(_render_field_block(f, furigana_mode, is_front))
            else:
                if meta_buf:
                    parts.append(f"<div class='kiroku-meta-row'>{''.join(meta_buf)}</div>")
                    meta_buf.clear()
                parts.append(_render_field_block(f, furigana_mode, is_front))
        if meta_buf:
            parts.append(f"<div class='kiroku-meta-row'>{''.join(meta_buf)}</div>")
        return "\n  ".join(parts)

    front_inner = _join_blocks(front_fields, True)
    back_inner = _join_blocks(back_fields, False)

    front_html = f"<div class='kiroku-card kiroku-front'>\n  {front_inner}\n</div>"
    back_html = f"<div class='kiroku-card kiroku-back'>\n  {back_inner}\n</div>"

    accent = config.get("accentColor", "#ff79c6")
    bg = config.get("bgColor", "#161821")
    card_bg = config.get("cardBgColor", "#1e2130")
    text = config.get("textColor", "#eef1f7")
    muted = config.get("mutedColor", "#94a3b8")
    font = config.get("fontFamily", "'Noto Sans JP', sans-serif")
    align = config.get("alignment", "center")
    radius = int(config.get("borderRadius", 16))
    max_h = int(config.get("definitionMaxHeight", 240))

    css = f"""
:root {{
  --kiroku-accent: {accent};
  --kiroku-bg: {bg};
  --kiroku-card-bg: {card_bg};
  --kiroku-text: {text};
  --kiroku-muted: {muted};
  --kiroku-font: {font};
  --kiroku-pc-word: {int(config.get("pcWordSize", 42))}px;
  --kiroku-pc-sentence: {int(config.get("pcSentenceSize", 22))}px;
  --kiroku-pc-meaning: {int(config.get("pcMeaningSize", 15))}px;
  --kiroku-mobile-word: {int(config.get("mobileWordSize", 32))}px;
  --kiroku-mobile-sentence: {int(config.get("mobileSentenceSize", 18))}px;
  --kiroku-mobile-meaning: {int(config.get("mobileMeaningSize", 14))}px;
  --kiroku-radius: {radius}px;
  --kiroku-def-max-h: {max_h}px;
}}

.card {{
  margin: 0;
  min-height: 100vh;
  padding: 20px;
  box-sizing: border-box;
  background-color: var(--kiroku-bg);
  color: var(--kiroku-text);
  font-family: var(--kiroku-font);
  text-align: {align};
  line-height: 1.6;
}}

.kiroku-card {{
  max-width: 680px;
  margin: 0 auto;
  padding: 28px 24px;
  background-color: var(--kiroku-card-bg);
  border-radius: var(--kiroku-radius);
  border: 1px solid rgba(255, 255, 255, 0.08);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);
  display: flex;
  flex-direction: column;
  gap: 14px;
}}

.kiroku-word {{
  font-size: var(--kiroku-pc-word);
  font-weight: 700;
  letter-spacing: 0.02em;
  color: var(--kiroku-text);
}}

.kiroku-reading {{
  font-size: 18px;
  color: var(--kiroku-accent);
  font-weight: 500;
}}

.kiroku-sentence {{
  font-size: var(--kiroku-pc-sentence);
  color: var(--kiroku-text);
  padding: 12px 14px;
  border-radius: 10px;
  background: rgba(128, 128, 128, 0.08);
}}

.kiroku-sentence b,
.kiroku-sentence strong {{
  color: var(--kiroku-accent);
}}

.kiroku-meaning-box {{
  font-size: var(--kiroku-pc-meaning);
  text-align: left;
  max-height: var(--kiroku-def-max-h);
  overflow-y: auto;
  padding: 12px 14px;
  border-radius: 10px;
  background: rgba(128, 128, 128, 0.06);
  border-left: 3px solid var(--kiroku-accent);
}}

.kiroku-image img {{
  max-width: 100%;
  max-height: 260px;
  border-radius: 10px;
  object-fit: contain;
}}

.kiroku-notes {{
  font-size: 13px;
  color: var(--kiroku-muted);
}}

.kiroku-hint {{
  font-size: 13px;
  color: var(--kiroku-muted);
  font-style: italic;
}}

.kiroku-sentence-trans {{
  font-size: 14px;
  color: var(--kiroku-muted);
  margin-top: 6px;
}}

.kiroku-kanji-box {{
  font-size: 13px;
  text-align: left;
  padding: 12px 14px;
  border-radius: 8px;
  background: rgba(128, 128, 128, 0.06);
  border: 1px solid rgba(128, 128, 128, 0.22);
}}

.kn-kanji-card + .kn-kanji-card {{
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid rgba(128, 128, 128, 0.16);
}}

.kn-kanji-readings {{
  display: flex;
  flex-direction: column;
  gap: 3px;
}}

.kn-kanji-reading-row {{
  line-height: 1.5;
}}

.kn-reading-lbl {{
  display: inline-block;
  min-width: 62px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--kiroku-muted);
}}

.kn-onyomi {{
  color: #F59E0B;
  font-weight: 600;
}}

.kn-kunyomi {{
  color: #38BDF8;
  font-weight: 600;
}}

.kn-nanori {{
  color: #C084FC;
  font-weight: 600;
}}

.kn-kanji-meanings {{
  margin-top: 6px;
  color: var(--kiroku-text);
  opacity: 0.92;
}}

.kn-kanji-header {{
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}}

.kn-kanji-char {{
  font-size: 26px;
  font-weight: 700;
  color: var(--kiroku-accent);
  line-height: 1;
}}

.kiroku-meta-row {{
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: {"flex-start" if align == "left" else "center"};
  gap: 8px;
}}

.kn-tag, .kiroku-badge {{
  display: inline-block;
  width: fit-content;
  align-self: {"flex-start" if align == "left" else "center"};
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.03em;
  background: rgba(128, 128, 128, 0.16);
  border: 1px solid rgba(128, 128, 128, 0.3);
  color: var(--kiroku-text);
}}

.kiroku-badge-pos {{
  border-color: var(--kiroku-accent);
  color: var(--kiroku-accent);
}}

.kiroku-badge-jlpt {{
  background: var(--kiroku-accent);
  border-color: var(--kiroku-accent);
  color: #141311;
}}

.kiroku-tags {{
  font-size: 12px;
  color: var(--kiroku-muted);
}}

.kiroku-furi-hover ruby rt {{
  opacity: 0;
  transition: opacity 0.18s ease;
}}

.kiroku-furi-hover:hover ruby rt,
.kiroku-furi-hover:active ruby rt {{
  opacity: 1;
}}

.mobile .kiroku-word {{ font-size: var(--kiroku-mobile-word); }}
.mobile .kiroku-sentence {{ font-size: var(--kiroku-mobile-sentence); }}
.mobile .kiroku-meaning-box {{ font-size: var(--kiroku-mobile-meaning); }}
""".strip()

    return {"front_html": front_html, "back_html": back_html, "css": css}


def sync_template_to_anki(config: dict[str, Any] | None = None) -> dict[str, Any]:
    """Push compiled template & styling to AnkiConnect Kiroku model."""
    cfg = config if config is not None else load_template_config()
    compiled = compile_template(cfg)
    try:
        anki = AnkiConnectService()
        action = anki.ensure_kiroku_model(
            model_name=KIROKU_MODEL_NAME,
            fields=KIROKU_FIELDS,
            css=compiled["css"],
            front_html=compiled["front_html"],
            back_html=compiled["back_html"],
            card_name=KIROKU_CARD_NAME,
        )
        cfg["ankiSyncPending"] = False
        save_template_config(cfg)
        return {"synced": True, "action": action, "error": None}
    except AnkiError as exc:
        cfg["ankiSyncPending"] = True
        save_template_config(cfg)
        return {"synced": False, "action": None, "error": str(exc)}
