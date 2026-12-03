"""Dedicated Anki HTML formatting service for Kiroku Note.

Converts structured card, dictionary, and linguistic data into safe,
learner-friendly HTML for Anki notes.
"""
from __future__ import annotations

from dataclasses import is_dataclass
import html
import os
import re
from typing import Any

# Circled number mapping for Tokyo pitch downstep positions 0..10
PITCH_CIRCLES = ["⓪", "①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩"]

# Regex for matching bracket furigana: e.g. 朝[あさ]御[ご]飯[はん]を食[た]べる。
# Group 1: optional prefix (e.g. kana "お" in "お父[とう]")
# Group 2: base kanji or alphanumeric token
# Group 3: reading (rt) inside brackets
# Group 4: plain text outside brackets
RUBY_BRACKET_REGEX = re.compile(
    r'(?:([^\s\[\]]*?)([一-龠々〆ヶA-Za-z0-9]+)\[([^\]]+)\])|([^\[\]]+)'
)

# Allowed media file extensions
SAFE_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"}
SAFE_AUDIO_EXTS = {".wav", ".mp3", ".ogg", ".m4a", ".aac", ".flac", ".webm", ".opus"}
SAFE_MEDIA_FILENAME_REGEX = re.compile(r'^[a-zA-Z0-9_\-\.]+$')


def escape_html(text: Any) -> str:
    """Safely escape text for HTML insertion, converting &, <, >, ", and '."""
    if text is None:
        return ""
    return html.escape(str(text), quote=True)


def _format_notes_inline(text: str) -> str:
    """Render the small, deliberately safe Markdown subset used in AI notes."""
    rendered = escape_html(text)
    rendered = re.sub(r"`([^`\n]+)`", r'<code class="kn-inline-code">\1</code>', rendered)
    rendered = re.sub(r"\*\*([^*\n]+?)\*\*", r"<strong>\1</strong>", rendered)
    rendered = re.sub(r"(?<!\*)\*([^*\n]+?)\*(?!\*)", r"<em>\1</em>", rendered)
    return rendered


def convert_markdown_to_anki_html(text: str) -> str:
    """Convert conservative Markdown into safe, readable HTML for an Anki field.

    This intentionally does not accept source HTML.  Escaping happens before
    the small Markdown whitelist is applied, so AI output cannot inject markup.
    """
    if not text:
        return ""
    lines = str(text).replace("\r\n", "\n").replace("\r", "\n").split("\n")
    output: list[str] = []
    index = 0

    def parse_row(line: str) -> list[str]:
        value = line.strip()
        if value.startswith("|"):
            value = value[1:]
        if value.endswith("|"):
            value = value[:-1]
        return [cell.strip() for cell in value.split("|")]

    separator = re.compile(r"^\s*:?-{3,}:?\s*$")
    while index < len(lines):
        line = lines[index].strip()
        if not line:
            if output and not output[-1].endswith("<br>"):
                output.append("<br>")
            index += 1
            continue

        # A Markdown table is kept compact and readable in narrow Anki cards.
        if "|" in line and index + 1 < len(lines):
            header = parse_row(line)
            divider = parse_row(lines[index + 1])
            if len(header) >= 2 and len(divider) == len(header) and all(separator.match(c) for c in divider):
                rows: list[list[str]] = []
                index += 2
                while index < len(lines) and "|" in lines[index] and lines[index].strip():
                    rows.append(parse_row(lines[index]))
                    index += 1
                if len(header) == 2:
                    for row in rows:
                        if len(row) >= 2:
                            output.append(
                                f'<div class="kn-notes-row" aria-label="{escape_html(row[0])}: {escape_html(row[1])}">'
                                f'<span class="kn-notes-key">{_format_notes_inline(row[0])}:</span> '
                                f'<span class="kn-notes-val">{_format_notes_inline(row[1])}</span></div>'
                            )
                else:
                    cells = "".join(f"<th>{_format_notes_inline(cell)}</th>" for cell in header)
                    body = "".join(
                        "<tr>" + "".join(f"<td>{_format_notes_inline(cell)}</td>" for cell in row) + "</tr>"
                        for row in rows
                    )
                    output.append(f'<table class="kn-notes-table"><thead><tr>{cells}</tr></thead><tbody>{body}</tbody></table>')
                continue

        heading = re.match(r"^(#{1,3})\s+(.+)$", line)
        if heading:
            output.append(f'<div class="kn-notes-heading"><strong>{_format_notes_inline(heading.group(2))}</strong></div>')
        elif re.match(r"^[-*]\s+", line):
            items = []
            while index < len(lines) and re.match(r"^[-*]\s+", lines[index].strip()):
                item_text = re.sub(r"^[-*]\s+", "", lines[index].strip())
                items.append(f"<li>{_format_notes_inline(item_text)}</li>")
                index += 1
            output.append('<ul class="kn-notes-list">' + "".join(items) + "</ul>")
            continue
        else:
            output.append(_format_notes_inline(line) + "<br>")
        index += 1

    if output:
        output[-1] = output[-1].removesuffix("<br>")
    return "".join(output)


def _format_bracket_ruby(segment: str, furigana_mode: str = "all", jlpt_service: Any = None) -> str:
    """Helper to convert bracket notation [rt] into <ruby> markup within a text segment."""
    if not segment:
        return ""
    if "[" in segment and "]" in segment:
        parts = []
        for m in RUBY_BRACKET_REGEX.finditer(segment):
            prefix, base, rt, plain = m.group(1), m.group(2), m.group(3), m.group(4)
            if base and rt:
                if prefix:
                    parts.append(escape_html(prefix))
                if furigana_mode == "none":
                    parts.append(escape_html(base))
                elif furigana_mode in ("advanced_only", "advanced"):
                    kanji_chars = [ch for ch in base if '\u4e00' <= ch <= '\u9fff' or ch in '々〆ヶ']
                    if kanji_chars:
                        if jlpt_service is None:
                            try:
                                from app.services.jlpt_reference import JlptReferenceService
                                jlpt_service = JlptReferenceService()
                            except Exception:
                                jlpt_service = None
                        levels = [jlpt_service.lookup_kanji(ch) for ch in kanji_chars] if jlpt_service else []
                        if levels and all(lvl in ("N4", "N5") for lvl in levels):
                            parts.append(escape_html(base))
                        else:
                            parts.append(f"<ruby>{escape_html(base)}<rt>{escape_html(rt)}</rt></ruby>")
                    else:
                        parts.append(f"<ruby>{escape_html(base)}<rt>{escape_html(rt)}</rt></ruby>")
                else:
                    parts.append(f"<ruby>{escape_html(base)}<rt>{escape_html(rt)}</rt></ruby>")
            elif plain:
                parts.append(escape_html(plain))
            else:
                parts.append(escape_html(m.group(0)))
        return "".join(parts)
    return escape_html(segment)


def format_ruby_html(text: str = "", reading: str | None = None, furigana_mode: str = "all", jlpt_service: Any = None) -> str:
    """Safely convert Japanese text/reading with ruby or bracket furigana into <ruby> HTML.

    All base and rt tokens are strictly HTML-escaped to prevent script/markup injection.
    Supports furigana_mode: 'all', 'advanced_only', 'none'.
    """
    source = (reading or text or "").strip()
    if not source:
        return ""

    # 1. If source already contains <ruby> tags, parse them safely and process brackets in between
    if "<ruby>" in source.lower():
        parts: list[str] = []
        pos = 0
        ruby_pattern = re.compile(r'<ruby>(.*?)<rt>(.*?)</rt></ruby>', re.IGNORECASE | re.DOTALL)
        for m in ruby_pattern.finditer(source):
            start, end = m.span()
            if start > pos:
                parts.append(_format_bracket_ruby(source[pos:start], furigana_mode=furigana_mode, jlpt_service=jlpt_service))
            base = escape_html(re.sub(r'<[^>]+>', '', m.group(1)).strip())
            rt = escape_html(re.sub(r'<[^>]+>', '', m.group(2)).strip())
            if base and rt:
                if furigana_mode == "none":
                    parts.append(base)
                elif furigana_mode in ("advanced_only", "advanced"):
                    kanji_chars = [ch for ch in base if '\u4e00' <= ch <= '\u9fff' or ch in '々〆ヶ']
                    if kanji_chars:
                        if jlpt_service is None:
                            try:
                                from app.services.jlpt_reference import JlptReferenceService
                                jlpt_service = JlptReferenceService()
                            except Exception:
                                jlpt_service = None
                        levels = [jlpt_service.lookup_kanji(ch) for ch in kanji_chars] if jlpt_service else []
                        if levels and all(lvl in ("N4", "N5") for lvl in levels):
                            parts.append(base)
                        else:
                            parts.append(f"<ruby>{base}<rt>{rt}</rt></ruby>")
                    else:
                        parts.append(f"<ruby>{base}<rt>{rt}</rt></ruby>")
                else:
                    parts.append(f"<ruby>{base}<rt>{rt}</rt></ruby>")
            elif base:
                parts.append(base)
            pos = end
        if pos < len(source):
            parts.append(_format_bracket_ruby(source[pos:], furigana_mode=furigana_mode, jlpt_service=jlpt_service))
        return "".join(parts)

    # 2. Process bracket notation or plain text
    return _format_bracket_ruby(source, furigana_mode=furigana_mode, jlpt_service=jlpt_service)


def _get_field(obj: Any, key: str, default: Any = None) -> Any:
    """Extract a field from either a dict or an object/dataclass."""
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _extract_senses_from_entries(entries: list[Any]) -> list[dict[str, Any]]:
    """Flatten entries into a clean list of sense dictionaries for the target word, preserving ordering and POS."""
    if not entries:
        return []

    # If multiple entries exist, find the primary term/headword.
    # We want to include entries for the primary term (and any other dictionaries defining the same primary term),
    # but ignore sub-term / component kanji entries (where term != primary_term).
    primary_term = None
    for e in entries:
        if not e:
            continue
        term = _get_field(e, "term")
        is_primary = _get_field(e, "is_primary")
        if is_primary and term:
            primary_term = term
            break
    if not primary_term:
        for e in entries:
            if not e:
                continue
            term = _get_field(e, "term")
            if term:
                primary_term = term
                break

    target_entries = entries
    if primary_term:
        matching = [e for e in entries if e and (_get_field(e, "term") == primary_term or _get_field(e, "term") is None)]
        if matching:
            target_entries = matching

    extracted: list[dict[str, Any]] = []

    for entry in target_entries:
        if not entry:
            continue

        raw_senses = _get_field(entry, "senses")
        entry_pos = _get_field(entry, "parts_of_speech") or []

        # Case A: entry itself is a sense
        if raw_senses is None and _get_field(entry, "glosses") is not None:
            raw_senses = [entry]

        if not raw_senses or not isinstance(raw_senses, list):
            continue

        total_senses = len(raw_senses)
        for s_idx, s in enumerate(raw_senses, 1):
            if not s:
                continue

            glosses = _get_field(s, "glosses") or []
            if isinstance(glosses, str):
                glosses = [glosses]
            clean_glosses = [str(g).strip() for g in glosses if g and str(g).strip()]

            if not clean_glosses:
                continue

            sense_pos = _get_field(s, "parts_of_speech") or []
            if not sense_pos and total_senses == 1 and entry_pos:
                sense_pos = entry_pos

            extracted.append({
                "index": _get_field(s, "index") or s_idx,
                "glosses": clean_glosses,
                "parts_of_speech": [str(p).strip() for p in sense_pos if p and str(p).strip()],
            })

    return extracted


def format_meaning_html(
    meaning_text: str = "",
    entries: list[Any] | None = None,
) -> str:
    """Convert structured dictionary meanings into clean, learner-friendly Anki HTML.

    - Single sense: rendered inside <div class="kn-meaning">...</div> without <ol> list wrapper.
    - Multiple senses: rendered inside <ol class="kn-meanings"><li>...</li></ol>.
    - Preserves sense-bound POS ([noun], [v1], [adj-i]) without domain tag clutter.
    - Strictly HTML-escapes text to prevent XSS.
    - Preserves dictionary sense ordering.
    """
    # 1. Format from structured entries if provided and valid
    if entries and isinstance(entries, list):
        senses = _extract_senses_from_entries(entries)
        if senses:
            if len(senses) == 1:
                sense = senses[0]
                content_parts: list[str] = []
                if sense["parts_of_speech"]:
                    pos_str = escape_html(", ".join(sense["parts_of_speech"]))
                    content_parts.append(f'<span class="kn-pos">[{pos_str}]</span>')
                content_parts.append(escape_html(", ".join(sense["glosses"])))
                return f'<div class="kn-meaning">{" ".join(content_parts)}</div>'

            # Multiple senses -> numbered <ol> list
            li_items: list[str] = []
            for sense in senses:
                content_parts = []
                if sense["parts_of_speech"]:
                    pos_str = escape_html(", ".join(sense["parts_of_speech"]))
                    content_parts.append(f'<span class="kn-pos">[{pos_str}]</span>')
                content_parts.append(escape_html(", ".join(sense["glosses"])))
                li_items.append(f'  <li>{" ".join(content_parts)}</li>')

            return '<ol class="kn-meanings">\n' + "\n".join(li_items) + "\n</ol>"

    # 2. Fallback to formatting meaning_text (plain string or user-edited)
    clean_text = (meaning_text or "").strip()
    if not clean_text:
        return ""

    lines = [l.strip() for l in clean_text.split("\n") if l.strip()]
    if not lines:
        return ""

    if len(lines) == 1:
        clean_line = re.sub(r'^(?:\d+[\.\)]|\(\d+\))\s*', '', lines[0])
        return f'<div class="kn-meaning">{escape_html(clean_line)}</div>'

    li_items = []
    for line in lines:
        clean_line = re.sub(r'^(?:\d+[\.\)]|\(\d+\))\s*', '', line)
        li_items.append(f'  <li>{escape_html(clean_line)}</li>')

    return '<ol class="kn-meanings">\n' + "\n".join(li_items) + "\n</ol>"


def format_example_html(
    japanese: str | Any = "",
    translation: str | None = None,
    reading: str | None = None,
    *,
    example: Any = None,
    furigana_mode: str = "all",
    highlight_term: str | None = None,
    include_label: bool = True,
) -> str:
    """Convert example sentence and translation into clean Anki HTML.

    Preserves ruby furigana when reading is provided with bracket or ruby notation.
    HTML-escapes all text.
    """
    target = example or japanese
    ja_text = ""
    trans_text = translation or ""
    reading_text = reading

    if target and not isinstance(target, str):
        ja_text = str(_get_field(target, "japanese") or "").strip()
        trans_text = str(_get_field(target, "translation") or trans_text or "").strip()
        reading_text = _get_field(target, "reading") or reading_text
    elif isinstance(target, str):
        ja_text = target.strip()

    if reading_text:
        reading_text = str(reading_text).strip()
    if trans_text:
        trans_text = str(trans_text).strip()

    ja_html = format_ruby_html(text=ja_text, reading=reading_text, furigana_mode=furigana_mode)
    if ja_html and highlight_term and highlight_term.strip():
        raw_term = highlight_term.strip()
        if raw_term:
            # Allow ruby/rt tags between characters of the target word (e.g. <ruby>頭<rt>あたま</rt></ruby>がいい)
            # while skipping <rt>...</rt> contents and HTML tags as match starts.
            ruby_sep = r"(?:</?ruby>|<rt>[^<]*</rt>)*"
            term_pattern = ruby_sep.join(re.escape(escape_html(ch)) for ch in raw_term)
            full_re = re.compile(rf"(<rt>[^<]*</rt>|<(?!ruby\b)[^>]+>)|((?:<ruby>)?{term_pattern}(?:</ruby>)?)")

            def _hl_repl(m: re.Match[str]) -> str:
                if m.group(1) is not None:
                    return m.group(1)
                return f"<b>{m.group(2)}</b>"

            ja_html = full_re.sub(_hl_repl, ja_html)
    trans_html = escape_html(trans_text)

    if not ja_html and not trans_html:
        return ""

    if not include_label:
        if ja_html and trans_html:
            return f'<span class="kn-example-ja">{ja_html}</span><div class="kn-example-en">{trans_html}</div>'
        if ja_html:
            return f'<span class="kn-example-ja">{ja_html}</span>'
        return f'<span class="kn-example-en">{trans_html}</span>'

    parts = ['<div class="kn-example-block">', '  <p class="kn-example-label">Example:</p>']
    if ja_html:
        parts.append(f'  <p class="kn-example-ja">{ja_html}</p>')
    if trans_html:
        parts.append(f'  <p class="kn-example-en">{trans_html}</p>')
    parts.append('</div>')

    return "\n".join(parts)


def sanitize_media_tags(image: str = "", audio: str = "", img_class: str | None = "kn-image") -> tuple[str, str]:
    """Sanitize image and audio references to prevent HTML injection and attribute breakout.

    Returns (formatted_img_html, formatted_audio_tag).
    """
    raw_img = (image or "").strip()
    raw_aud = (audio or "").strip()

    formatted_img = ""
    if raw_img:
        candidate = raw_img
        if raw_img.lower().startswith("<img"):
            m = re.search(r'src=["\']?([^"\' >]+)', raw_img, re.IGNORECASE)
            candidate = m.group(1) if m else ""

        img_file = os.path.basename(candidate)
        ext = os.path.splitext(img_file)[1].lower()
        if ext in SAFE_IMAGE_EXTS and SAFE_MEDIA_FILENAME_REGEX.match(img_file):
            if img_class:
                formatted_img = f'<img src="{escape_html(img_file)}" class="{escape_html(img_class)}">'
            else:
                formatted_img = f'<img src="{escape_html(img_file)}">'

    formatted_aud = ""
    if raw_aud:
        candidate = raw_aud
        if raw_aud.startswith("[sound:"):
            m = re.search(r'\[sound:([^\]]+)\]', raw_aud)
            candidate = m.group(1) if m else ""

        aud_file = os.path.basename(candidate)
        ext = os.path.splitext(aud_file)[1].lower()
        if ext in SAFE_AUDIO_EXTS and SAFE_MEDIA_FILENAME_REGEX.match(aud_file):
            formatted_aud = f"[sound:{escape_html(aud_file)}]"

    return formatted_img, formatted_aud


def format_pitch_badge(pitch: Any) -> str:
    """Format a PitchAccent object or dict into a compact Tokyo pitch badge string."""
    if not pitch:
        return ""
    pos = _get_field(pitch, "position")
    if pos is None or not isinstance(pos, int):
        return ""

    pat_name = _get_field(pitch, "pattern_name") or ""
    pat_str = str(pat_name).strip().capitalize() if pat_name else ""

    circle = PITCH_CIRCLES[pos] if 0 <= pos < len(PITCH_CIRCLES) else str(pos)
    text = f"[{circle} {pat_str}]" if pat_str else f"[{circle}]"
    return text


_format_pitch_badge = format_pitch_badge


def format_kunyomi(kun_str: str) -> str:
    """Format kunyomi reading with okurigana dot into readable parentheses.
    e.g. 'あ.う' -> 'あ(う)', '-あ.わせる' -> '-あ(わせる)'
    """
    if not kun_str:
        return ""
    clean = str(kun_str).strip()
    if "." in clean:
        parts = clean.split(".", 1)
        return f"{parts[0]}({parts[1]})"
    return clean


def _ensure_anki_svg_inline_style(raw_svg: str, size: int = 64) -> str:
    """Ensure SVG has self-contained inline styling for Anki note rendering."""
    if not raw_svg or "<svg" not in raw_svg:
        return ""
    s = raw_svg.strip()

    # Style attribute for the root SVG element
    svg_style = f"width:{size}px;height:{size}px;display:inline-block;vertical-align:middle;max-width:100%;"

    # Replace or insert style on <svg>
    if re.search(r'<svg[^>]*\s+style="[^"]*"', s):
        s = re.sub(r'(<svg[^>]*?\s+)style="[^"]*"', rf'\1style="{svg_style}"', s, count=1)
    else:
        s = re.sub(r'(<svg\b)', rf'\1 style="{svg_style}"', s, count=1)

    # Set explicit width and height attributes on <svg>
    if 'width="' in s[:s.find(">")]:
        s = re.sub(r'(<svg[^>]*?\s+)width="[^"]*"', rf'\1width="{size}"', s, count=1)
    else:
        s = re.sub(r'(<svg\b)', rf'\1 width="{size}"', s, count=1)

    if 'height="' in s[:s.find(">")]:
        s = re.sub(r'(<svg[^>]*?\s+)height="[^"]*"', rf'\1height="{size}"', s, count=1)
    else:
        s = re.sub(r'(<svg\b)', rf'\1 height="{size}"', s, count=1)

    # Ensure stroke paths group has inline stroke styling
    if 'id="kvg:StrokePaths' in s and 'stroke:' not in s:
        s = re.sub(
            r'(<g\s+id="[^"]*StrokePaths[^"]*")',
            r'\1 style="fill:none;stroke:currentColor;stroke-width:3;stroke-linecap:round;stroke-linejoin:round;"',
            s,
            count=1,
        )
    # Ensure stroke numbers group has inline font-size and color
    if 'id="kvg:StrokeNumbers' in s and 'font-size' not in s:
        s = re.sub(
            r'(<g\s+id="[^"]*StrokeNumbers[^"]*")',
            r'\1 style="font-size:8px;fill:#888888;font-family:sans-serif;"',
            s,
            count=1,
        )

    return s


def format_kanji_html(
    kanji_entries: list[Any] | None,
    *,
    is_isolated: bool = False,
    show_jlpt: bool = True,
    show_strokes: bool = True,
    show_grade: bool = True,
    show_stroke_count: bool = True,
    show_freq: bool = True,
    show_dict_tag: bool = True,
    jlpt_prefix: bool = True,
    furigana_mode: str = "all",
    kanji_strokes_service: Any = None,
) -> str:
    """Format structured kanji entries into clean Anki card HTML.
    
    Includes character, dictionary attribution, Onyomi, Kunyomi (with okurigana formatting),
    Nanori, meanings/glosses, valid stats (strokes, grade, JLPT), and stroke order diagram.
    """
    if not kanji_entries or not isinstance(kanji_entries, list):
        return ""

    cards_html: list[str] = []

    for k in kanji_entries:
        if not k:
            continue
        char = str(_get_field(k, "character") or "").strip()
        dict_name = str(_get_field(k, "dictionary") or "KANJIDIC").strip()
        onyomi = [str(x).strip() for x in (_get_field(k, "onyomi") or []) if x and str(x).strip()]
        kunyomi = [str(x).strip() for x in (_get_field(k, "kunyomi") or []) if x and str(x).strip()]
        nanori = [str(x).strip() for x in (_get_field(k, "nanori") or []) if x and str(x).strip()]
        meanings = [str(x).strip() for x in (_get_field(k, "meanings") or []) if x and str(x).strip()]
        stats = _get_field(k, "stats") or {}
        tags = [str(x).strip() for x in (_get_field(k, "tags") or []) if x and str(x).strip()]

        # Header with character and tags/stats
        header_parts: list[str] = ['  <div class="kn-kanji-header">']
        if char:
            header_parts.append(f'    <span class="kn-kanji-char">{escape_html(char)}</span>')
        if show_dict_tag and dict_name:
            header_parts.append(f'    <span class="kn-tag">{escape_html(dict_name)}</span>')

        if isinstance(stats, dict):
            if show_stroke_count and (strokes := stats.get("strokes")):
                header_parts.append(f'    <span class="kn-tag">{escape_html(str(strokes))} strokes</span>')
            if show_grade and (grade := stats.get("grade")):
                header_parts.append(f'    <span class="kn-tag">Grade {escape_html(str(grade))}</span>')
            
            # JLPT check: check tags for modern jlpt-n*, else check stats
            modern_jlpt = None
            for t in tags:
                if m := re.match(r"^jlpt-n([1-5])$", t, re.IGNORECASE):
                    modern_jlpt = f"N{m.group(1)}"
                    break
                if m := re.match(r"^n([1-5])$", t, re.IGNORECASE):
                    modern_jlpt = f"N{m.group(1)}"
                    break
            
            if not modern_jlpt and (jlpt_raw := stats.get("jlpt")):
                jlpt_str = str(jlpt_raw).strip()
                if jlpt_str.upper().startswith("N"):
                    modern_jlpt = jlpt_str.upper()

            if show_jlpt and modern_jlpt:
                jlpt_label = f"JLPT {modern_jlpt}" if jlpt_prefix else modern_jlpt
                header_parts.append(f'    <span class="kn-tag kn-jlpt">{escape_html(jlpt_label)}</span>')
            
            if show_freq and (freq := stats.get("freq")):
                header_parts.append(f'    <span class="kn-tag">Freq #{escape_html(str(freq))}</span>')

        header_parts.append('  </div>')

        # Stroke order diagram lookup
        stroke_svg = ""
        if show_strokes and char:
            strokes_svc = kanji_strokes_service
            if strokes_svc is None:
                try:
                    from app.services.kanji_strokes import get_kanji_strokes_service
                    strokes_svc = get_kanji_strokes_service()
                except Exception:
                    strokes_svc = None
            if strokes_svc:
                raw_stroke = strokes_svc.get_stroke_svg(char)
                if raw_stroke:
                    stroke_svg = _ensure_anki_svg_inline_style(raw_stroke, size=64)

        # Readings
        readings_parts: list[str] = []
        if onyomi:
            on_str = ", ".join(escape_html(x) for x in onyomi)
            readings_parts.append(f'    <div class="kn-kanji-reading-row"><span class="kn-reading-lbl">Onyomi</span> <span class="kn-onyomi">{on_str}</span></div>')
        if kunyomi:
            formatted_kun = [format_kunyomi(x) for x in kunyomi]
            kun_str = ", ".join(escape_html(x) for x in formatted_kun)
            readings_parts.append(f'    <div class="kn-kanji-reading-row"><span class="kn-reading-lbl">Kunyomi</span> <span class="kn-kunyomi">{kun_str}</span></div>')
        if nanori:
            nan_str = ", ".join(escape_html(x) for x in nanori)
            readings_parts.append(f'    <div class="kn-kanji-reading-row"><span class="kn-reading-lbl">Nanori</span> <span class="kn-nanori">{nan_str}</span></div>')

        # Meanings
        meanings_html = ""
        if meanings:
            mean_str = escape_html(", ".join(meanings))
            meanings_html = f'  <div class="kn-kanji-meanings">{mean_str}</div>'

        card_lines = ['<div class="kn-kanji-card">']
        card_lines.extend(header_parts)
        if stroke_svg:
            card_lines.append('  <div class="kn-kanji-body-row" style="display:flex;align-items:flex-start;gap:12px;margin:6px 0;">')
            card_lines.append(f'    <div class="kn-kanji-stroke-col" style="flex-shrink:0;width:64px;height:64px;text-align:center;">\n      {stroke_svg}\n    </div>')
            card_lines.append('    <div class="kn-kanji-details-col" style="flex-grow:1;min-width:0;">')
            if readings_parts:
                card_lines.append('      <div class="kn-kanji-readings">')
                card_lines.extend(f'  {rp}' for rp in readings_parts)
                card_lines.append('      </div>')
            if meanings_html:
                card_lines.append(f'    {meanings_html}')
            card_lines.append('    </div>')
            card_lines.append('  </div>')
        else:
            if readings_parts:
                card_lines.append('  <div class="kn-kanji-readings">')
                card_lines.extend(readings_parts)
                card_lines.append('  </div>')
            if meanings_html:
                card_lines.append(meanings_html)
        card_lines.append('</div>')

        cards_html.append("\n".join(card_lines))

    return "\n\n".join(cards_html)



ANKI_CARD_CSS = """\
.kn-card {
  --kn-bg: #ffffff;
  --kn-text: #1f2937;
  --kn-muted: #6b7280;
  --kn-border: #e5e7eb;
  --kn-surface: #f9fafb;
  --kn-surface-border: #e5e7eb;
  --kn-badge-bg: #f3f4f6;
  --kn-badge-text: #4b5563;
  --kn-pitch-bg: #eff6ff;
  --kn-pitch-text: #2563eb;
  --kn-pitch-border: #bfdbfe;
  --kn-ruby: #6b7280;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", "Noto Sans JP", sans-serif;
  font-size: 15px;
  line-height: 1.5;
  color: var(--kn-text);
  text-align: left;
  max-width: 520px;
  margin: 0 auto;
  box-sizing: border-box;
}
.kn-card *, .kn-card *::before, .kn-card *::after {
  box-sizing: border-box;
}
.nightMode .kn-card,
.night_mode .kn-card,
body.nightMode .kn-card,
body.night_mode .kn-card {
  --kn-bg: #1e1e2e;
  --kn-text: #e0e0e0;
  --kn-muted: #9ca3af;
  --kn-border: #374151;
  --kn-surface: #181825;
  --kn-surface-border: #313244;
  --kn-badge-bg: #262738;
  --kn-badge-text: #a6adc8;
  --kn-pitch-bg: #1e293b;
  --kn-pitch-text: #60a5fa;
  --kn-pitch-border: #2563eb;
  --kn-ruby: #9ca3af;
}
@media (prefers-color-scheme: dark) {
  .kn-card {
    --kn-bg: #1e1e2e;
    --kn-text: #e0e0e0;
    --kn-muted: #9ca3af;
    --kn-border: #374151;
    --kn-surface: #181825;
    --kn-surface-border: #313244;
    --kn-badge-bg: #262738;
    --kn-badge-text: #a6adc8;
    --kn-pitch-bg: #1e293b;
    --kn-pitch-text: #60a5fa;
    --kn-pitch-border: #2563eb;
    --kn-ruby: #9ca3af;
  }
}
.kn-card .kn-reading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 4px;
}
.kn-card .kn-kana {
  font-size: 1.25em;
  font-weight: 600;
  color: var(--kn-text, #1f2937);
  letter-spacing: 0.02em;
}
.kn-card .kn-pitch {
  font-size: 0.78em;
  font-weight: 500;
  padding: 2px 7px;
  border-radius: 4px;
  background: var(--kn-pitch-bg, #eff6ff);
  color: var(--kn-pitch-text, #2563eb);
  border: 1px solid var(--kn-pitch-border, #bfdbfe);
  white-space: nowrap;
}
.kn-card .kn-divider {
  border: 0;
  height: 1px;
  background: var(--kn-border, #e5e7eb);
  margin: 8px 0 12px 0;
}
.kn-card .kn-meaning,
.kn-meaning {
  margin: 6px 0;
  font-size: 1em;
  line-height: 1.5;
}
.kn-card .kn-meanings,
.kn-meanings {
  margin: 6px 0 10px 0;
  padding-left: 20px;
  font-size: 1em;
  line-height: 1.5;
}
.kn-card .kn-meanings li,
.kn-meanings li {
  margin-bottom: 4px;
}
.kn-card .kn-pos,
.kn-pos {
  display: inline-block;
  font-size: 0.75em;
  font-weight: 500;
  padding: 1px 5px;
  margin-right: 5px;
  border-radius: 3px;
  background: var(--kn-badge-bg, #f3f4f6);
  color: var(--kn-badge-text, #4b5563);
  vertical-align: middle;
}
.kn-card .kn-tag,
.kn-tag {
  display: inline-block;
  font-size: 0.75em;
  font-weight: 500;
  padding: 1px 5px;
  margin-right: 5px;
  border-radius: 3px;
  background: var(--kn-badge-bg, #f3f4f6);
  color: var(--kn-muted, #6b7280);
  vertical-align: middle;
}
.kn-card .kn-tag.kn-jlpt,
.kn-tag.kn-jlpt {
  font-size: 0.82em;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 4px;
  background: rgba(59, 130, 246, 0.15);
  color: #1d4ed8;
  border: 1px solid rgba(59, 130, 246, 0.35);
  letter-spacing: 0.03em;
  display: inline-block;
  vertical-align: middle;
}
.nightMode .kn-card .kn-tag.kn-jlpt,
.night_mode .kn-card .kn-tag.kn-jlpt,
body.nightMode .kn-card .kn-tag.kn-jlpt,
body.night_mode .kn-card .kn-tag.kn-jlpt {
  background: rgba(122, 162, 247, 0.25);
  color: #93c5fd;
  border: 1px solid rgba(122, 162, 247, 0.45);
}
@media (prefers-color-scheme: dark) {
  .kn-card .kn-tag.kn-jlpt {
    background: rgba(122, 162, 247, 0.25);
    color: #93c5fd;
    border: 1px solid rgba(122, 162, 247, 0.45);
  }
}
.kn-card .kn-kanji-card,
.kn-kanji-card {
  margin: 10px 0;
  padding: 10px 12px;
  background: var(--kn-surface, #f9fafb);
  border: 1px solid var(--kn-surface-border, #e5e7eb);
  border-radius: 6px;
}
.kn-card .kn-kanji-header,
.kn-kanji-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
  border-bottom: 1px solid var(--kn-border, #e5e7eb);
  padding-bottom: 6px;
}
.kn-card .kn-kanji-char,
.kn-kanji-char {
  font-size: 1.3em;
  font-weight: 700;
  color: var(--kn-text, #1f2937);
  margin-right: 4px;
}
.kn-card .kn-kanji-readings,
.kn-kanji-readings {
  margin: 6px 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 0.92em;
}
.kn-card .kn-kanji-reading-row,
.kn-kanji-reading-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.kn-card .kn-reading-lbl,
.kn-reading-lbl {
  font-size: 0.75em;
  font-weight: 600;
  text-transform: uppercase;
  color: var(--kn-muted, #6b7280);
  min-width: 58px;
}
.kn-card .kn-onyomi,
.kn-onyomi {
  color: #b45309;
  font-weight: 500;
}
.nightMode .kn-card .kn-onyomi,
.night_mode .kn-card .kn-onyomi,
body.nightMode .kn-card .kn-onyomi,
body.night_mode .kn-card .kn-onyomi {
  color: #fbbf24;
}
@media (prefers-color-scheme: dark) {
  .kn-card .kn-onyomi {
    color: #fbbf24;
  }
}
.kn-card .kn-kunyomi,
.kn-kunyomi {
  color: #1d4ed8;
  font-weight: 500;
}
.nightMode .kn-card .kn-kunyomi,
.night_mode .kn-card .kn-kunyomi,
body.nightMode .kn-card .kn-kunyomi,
body.night_mode .kn-card .kn-kunyomi {
  color: #93c5fd;
}
@media (prefers-color-scheme: dark) {
  .kn-card .kn-kunyomi {
    color: #93c5fd;
  }
}
.kn-card .kn-nanori,
.kn-nanori {
  color: var(--kn-muted, #6b7280);
}
.kn-card .kn-kanji-meanings,
.kn-kanji-meanings {
  margin-top: 6px;
  font-size: 0.95em;
  line-height: 1.4;
  color: var(--kn-text, #1f2937);
  border-top: 1px solid var(--kn-border, #e5e7eb);
  padding-top: 6px;
}
.kn-card .kn-kanji-body-row,
.kn-kanji-body-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin: 6px 0;
}
.kn-card .kn-kanji-stroke-col,
.kn-kanji-stroke-col {
  flex-shrink: 0;
  width: 64px;
  height: 64px;
  text-align: center;
}
.kn-card .kn-kanji-details-col,
.kn-kanji-details-col {
  flex-grow: 1;
  min-width: 0;
}
.kn-card .stroke-order-svg,
.stroke-order-svg {
  width: 64px;
  height: 64px;
  display: inline-block;
  vertical-align: middle;
}
.kn-card .stroke-order-svg path,
.stroke-order-svg path {
  stroke: currentColor;
  fill: none;
}
.kn-card .stroke-order-svg text,
.stroke-order-svg text {
  font-size: 8px;
  fill: #888888;
}
.kn-card .kn-example-block,
.kn-example-block {
  margin: 12px 0;
  padding: 10px 14px;
  background: var(--kn-surface, #f9fafb);
  border: 1px solid var(--kn-surface-border, #e5e7eb);
  border-radius: 6px;
}
.kn-card .kn-example-ja,
.kn-example-ja {
  margin: 0 0 4px 0;
  font-size: 1.05em;
  line-height: 1.6;
  font-weight: 500;
  color: var(--kn-text, #1f2937);
}
.kn-card .kn-example-label,
.kn-example-label {
    margin: 0 0 4px 0;
    font-size: 0.78em;
    font-weight: 600;
    color: var(--kn-muted, #6b7280);
}
.kn-card .kn-video-context,
.kn-video-context {
    margin: 10px 0 24px 0;
    padding: 10px 12px;
    background: var(--kn-surface, #f9fafb);
    border: 1px solid var(--kn-surface-border, #e5e7eb);
    border-left: 3px solid var(--kn-pitch-border, #bfdbfe);
    border-radius: 6px;
    color: var(--kn-text, #1f2937);
}
.kn-card .kn-video-context-label,
.kn-video-context-label {
    margin-bottom: 4px;
    font-size: 0.75em;
    font-weight: 600;
    color: var(--kn-muted, #6b7280);
}
.kn-card .kn-example-ja ruby rt,
.kn-example-ja ruby rt {
  font-size: 0.58em;
  color: var(--kn-ruby, #6b7280);
  font-weight: normal;
}
.kn-card .kn-example-en,
.kn-example-en {
  margin: 0;
  font-size: 0.88em;
  line-height: 1.4;
  color: var(--kn-muted, #6b7280);
}
.kn-card .kn-hint,
.kn-card .kn-notes {
  margin: 6px 0;
  font-size: 0.85em;
  color: var(--kn-muted, #6b7280);
}
.kn-card .kn-media {
  margin-top: 12px;
  text-align: center;
}
.kn-card .kn-image,
.kn-image {
    max-width: 85%;
    max-height: 180px;
  height: auto;
  object-fit: contain;
  border-radius: 6px;
  display: block;
  margin: 6px auto;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
}"""


def get_anki_card_css() -> str:
    """Return the scoped CSS stylesheet used for Kiroku Anki cards."""
    return ANKI_CARD_CSS


def format_grammar_front(
    sentence: str = "",
    span: dict[str, Any] | None = None,
    *,
    pattern: str = "",
    card: Any = None,
) -> str:
    """Render a grammar card front with an escaped, optionally highlighted sentence."""
    sentence = sentence or str(_get_field(card, "example_sentence") or "")
    span = span or (_get_field(card, "card_settings") or {}).get("span", {})
    start = int(span.get("start", -1)) if isinstance(span, dict) else -1
    end = int(span.get("end", -1)) if isinstance(span, dict) else -1
    safe_sentence = escape_html(sentence)
    if 0 <= start < end <= len(sentence):
        safe_sentence = (
            escape_html(sentence[:start])
            + '<span class="kn-grammar-target">'
            + escape_html(sentence[start:end])
            + "</span>"
            + escape_html(sentence[end:])
        )
    return f'<div class="kn-grammar-front">{safe_sentence}</div>'


def format_grammar_back(
    card: Any = None,
    *,
    pattern: str = "",
    pattern_display: str = "",
    jlpt_level: str = "",
    meaning: str = "",
    explanation: str = "",
    english_breakdown: str = "",
    matched_formation: str = "",
    translation: str = "",
    examples: list[Any] | None = None,
    sentence: str = "",
) -> str:
    """Render safe grammar-card back HTML; all learner text is escaped/Markdown-rendered."""
    settings = _get_field(card, "card_settings") or {}
    pattern_display = pattern_display or pattern or str(settings.get("pattern_display", ""))
    jlpt_level = jlpt_level or str(_get_field(card, "jlpt_level") or settings.get("level", ""))
    meaning = meaning or str(_get_field(card, "meaning") or "")
    sentence = sentence or str(_get_field(card, "example_sentence") or "")
    explanation = explanation or english_breakdown or str(_get_field(card, "notes") or "")
    matched_formation = matched_formation or str(settings.get("matched_formation", ""))
    translation = translation or str(_get_field(card, "example_translation") or "")
    examples = examples if examples is not None else settings.get("examples", [])
    parts = ['<div class="kn-grammar-back">']
    if pattern_display:
        parts.append(f'<div class="kn-grammar-pattern">{escape_html(pattern_display)}</div>')
    if jlpt_level:
        parts.append(f'<span class="kn-grammar-pill">{escape_html(jlpt_level)}</span>')
    if meaning:
        parts.append(f'<div class="kn-grammar-meaning">{escape_html(meaning)}</div>')
    if matched_formation:
        parts.append(f'<div class="kn-grammar-formation"><strong>Formation:</strong> {escape_html(matched_formation)}</div>')
    if explanation:
        parts.append(f'<div class="kn-grammar-breakdown">{convert_markdown_to_anki_html(explanation)}</div>')
    if sentence:
        parts.append(f'<div class="kn-grammar-sentence">{escape_html(sentence)}</div>')
    if translation:
        parts.append(f'<div class="kn-grammar-translation">{escape_html(translation)}</div>')
    for example in examples[:3] if isinstance(examples, list) else []:
        if isinstance(example, dict):
            text = str(example.get("japanese") or example.get("sentence") or "")
            gloss = str(example.get("translation") or "")
        else:
            text, gloss = str(example), ""
        if text:
            parts.append(f'<div class="kn-grammar-example">{escape_html(text)}'
                         f'{(" — " + escape_html(gloss)) if gloss else ""}</div>')
    parts.append("</div>")
    return "".join(parts)


def format_basic_back(
    card: Any = None,
    *,
    expression: str = "",
    reading: str = "",
    meaning: str = "",
    entries: list[Any] | None = None,
    kanji_entries: list[Any] | None = None,
    example_sentence: str = "",
    example_reading: str | None = None,
    example_translation: str = "",
    hint: str = "",
    notes: str = "",
    image: str | None = None,
    audio: str | None = None,
    pitches: list[Any] | None = None,
    jlpt_level: str | None = None,
    verb_metadata: Any = None,
    furigana_mode: str = "all",
    show_reading: bool = True,
    show_meaning: bool = True,
    show_jlpt: bool = True,
    show_hint: bool = True,
    show_verb_type: bool = True,
    show_strokes: bool = True,
    section_order: list[str] | None = None,
) -> str:
    """Construct a clean, structured, learner-focused Back field for Anki Basic cards.

    Includes reading + pitch badge, divider, structured meanings, rich kanji information,
    stroke order diagram, ruby examples, optional hint/notes, sanitized media tags, and a self-contained scoped <style> block.
    """
    c_settings = _get_field(card, "card_settings") or {}
    c_furigana_mode = furigana_mode
    if c_furigana_mode == "all" and isinstance(c_settings, dict) and c_settings.get("furigana_mode"):
        c_furigana_mode = str(c_settings.get("furigana_mode"))
    c_show_strokes = show_strokes
    if isinstance(c_settings, dict) and "show_strokes" in c_settings:
        c_show_strokes = bool(c_settings.get("show_strokes"))
    c_expr = str(expression if expression else (_get_field(card, "expression") or "")).strip()
    c_reading = str(reading if reading else (_get_field(card, "reading") or "")).strip()
    c_meaning = str(meaning if meaning else (_get_field(card, "meaning") or "")).strip()
    c_jlpt = str(jlpt_level if jlpt_level else (_get_field(card, "jlpt_level") or "")).strip()
    c_verb_meta = verb_metadata if verb_metadata is not None else _get_field(card, "verb_metadata")
    c_entries = entries if entries is not None else _get_field(card, "entries")
    c_kanji_entries = kanji_entries if kanji_entries is not None else _get_field(card, "kanji_entries")
    c_ex_sentence = str(example_sentence if example_sentence else (_get_field(card, "example_sentence") or "")).strip()
    c_ex_trans = str(example_translation if example_translation else (_get_field(card, "example_translation") or "")).strip()
    c_hint = str(hint if hint else (_get_field(card, "hint") or "")).strip()
    c_notes = str(notes if notes else (_get_field(card, "notes") or "")).strip()
    presentation = c_settings.get("preview_presentation", {}) if isinstance(c_settings, dict) else {}
    back_presentation = presentation.get("back", {}) if isinstance(presentation, dict) else {}
    back_text = back_presentation.get("text", {}) if isinstance(back_presentation, dict) else {}
    if isinstance(back_text, dict):
        if "reading" in back_text:
            c_reading = str(back_text["reading"]).strip()
        if "meaning" in back_text:
            c_meaning = str(back_text["meaning"]).strip()
        if "example_sentence" in back_text:
            c_ex_sentence = str(back_text["example_sentence"]).strip()
        if "example_translation" in back_text:
            c_ex_trans = str(back_text["example_translation"]).strip()
        if "hint" in back_text:
            c_hint = str(back_text["hint"]).strip()
        if "notes" in back_text:
            c_notes = str(back_text["notes"]).strip()
    # Respect explicitly passed image/audio (e.g. empty string if dedicated fields exist)
    if image is not None:
        c_image = str(image).strip()
    elif card is not None:
        c_image = str(_get_field(card, "image") or "").strip()
    else:
        c_image = ""

    if audio is not None:
        c_audio = str(audio).strip()
    elif card is not None:
        c_audio = str(_get_field(card, "audio") or "").strip()
    else:
        c_audio = ""

    # 1. Pitch information
    c_pitches = pitches
    if c_pitches is None and c_entries and isinstance(c_entries, list):
        for e in c_entries:
            e_pitches = _get_field(e, "pitches")
            if e_pitches and isinstance(e_pitches, list):
                c_pitches = e_pitches
                break

    pitch_badge = ""
    if c_pitches and isinstance(c_pitches, list) and c_pitches[0]:
        pitch_badge = _format_pitch_badge(c_pitches[0])

    # 2. Example reading extraction from entries if not explicit
    c_ex_reading = example_reading
    if not c_ex_reading and c_entries and isinstance(c_entries, list):
        for e in c_entries:
            for s in _get_field(e, "senses") or []:
                for eg in _get_field(s, "examples") or []:
                    eg_ja = _get_field(eg, "japanese")
                    eg_rd = _get_field(eg, "reading")
                    if eg_rd and (not c_ex_sentence or eg_ja == c_ex_sentence):
                        c_ex_reading = eg_rd
                        break

    # 3. Verb metadata (verb type & transitivity)
    verb_parts: list[str] = []
    if show_verb_type and c_verb_meta:
        is_v = bool(_get_field(c_verb_meta, "is_verb"))
        if is_v:
            v_type = _get_field(c_verb_meta, "verb_type")
            trans_lbl = _get_field(c_verb_meta, "transitivity_label")
            if v_type:
                verb_parts.append(f'<span class="kn-pos kn-verb-type">{escape_html(str(v_type))}</span>')
            if trans_lbl and str(trans_lbl).strip() not in ("none", ""):
                verb_parts.append(f'<span class="kn-pos kn-transitivity">{escape_html(str(trans_lbl))}</span>')

    # Build sections
    sections: list[str] = []
    section_keys: list[str] = []

    def append_section(key: str, content: str) -> None:
        if content:
            section_keys.append(key)
            sections.append(content)

    img_tag, aud_tag = sanitize_media_tags(image=c_image, audio=c_audio)
    if img_tag:
        append_section("image", f'<div class="kn-media">\n  {img_tag}\n</div>')

    source_type = str(_get_field(card, "source_type") or "").strip().lower()
    video_context = str(_get_field(card, "source_text") or "").strip() if source_type == "video" else ""

    # Header: Reading, JLPT, Verb Type & Pitch (respected via show_reading, show_jlpt, show_verb_type)
    if (show_reading and c_reading) or pitch_badge or (show_jlpt and c_jlpt) or verb_parts:
        reading_parts = ['<div class="kn-reading">']
        if show_reading and c_reading:
            reading_parts.append(f'  <span class="kn-kana">{escape_html(c_reading)}</span>')
        if show_jlpt and c_jlpt:
            jlpt_badge_text = c_jlpt if c_jlpt.upper().startswith("JLPT") else f"JLPT {c_jlpt}"
            reading_parts.append(f'  <span class="kn-tag kn-jlpt">{escape_html(jlpt_badge_text)}</span>')
        for vp in verb_parts:
            reading_parts.append(f'  {vp}')
        if pitch_badge:
            reading_parts.append(f'  <span class="kn-pitch">{escape_html(pitch_badge)}</span>')
        reading_parts.append('</div>')
        reading_parts.append('<hr class="kn-divider">')
        append_section("header", "\n".join(reading_parts))

    # Determine if isolated single-kanji card vs vocabulary card
    source_expression = str(_get_field(card, "expression") or c_expr).strip()
    is_isolated_kanji = bool(c_kanji_entries and len(source_expression) == 1)

    kanji_section = ""
    if is_isolated_kanji:
        # Keep isolated kanji details in the final section as well.
        kanji_html = format_kanji_html(c_kanji_entries, is_isolated=True, show_jlpt=show_jlpt, show_strokes=c_show_strokes, furigana_mode=c_furigana_mode)
        if kanji_html:
            kanji_section = kanji_html

        # If secondary vocabulary senses or meaning exist, render them below if show_meaning
        if show_meaning:
            if c_entries and isinstance(c_entries, list):
                meanings_html = format_meaning_html(meaning_text=c_meaning, entries=c_entries)
                if meanings_html:
                    append_section("meaning", meanings_html)
            elif c_meaning:
                meanings_html = format_meaning_html(meaning_text=c_meaning, entries=None)
                if meanings_html:
                    append_section("meaning", meanings_html)
    else:
        # Normal vocabulary card: render vocabulary meanings first if show_meaning
        if show_meaning:
            meanings_html = format_meaning_html(meaning_text=c_meaning, entries=c_entries)
            if meanings_html:
                append_section("meaning", meanings_html)

        # If kanji entries exist, render compact kanji card below vocabulary senses
        if c_kanji_entries and isinstance(c_kanji_entries, list):
            kanji_html = format_kanji_html(c_kanji_entries, is_isolated=False, show_jlpt=show_jlpt, show_strokes=c_show_strokes, furigana_mode=c_furigana_mode)
            if kanji_html:
                kanji_section = kanji_html

    if video_context:
        append_section(
            "context",
            f'<div class="kn-video-context"><div class="kn-video-context-label">Video context</div>{escape_html(video_context)}</div>',
        )

    # Example block
    example_html = format_example_html(
        japanese=c_ex_sentence,
        translation=c_ex_trans,
        reading=c_ex_reading,
        furigana_mode=c_furigana_mode,
    )
    if example_html:
        append_section("example", example_html)

    # Hint & Notes
    if show_hint and c_hint:
        append_section("hint", f'<div class="kn-hint">Hint: {escape_html(c_hint)}</div>')
    if c_notes:
        append_section("notes", f'<div class="kn-notes">Notes: {convert_markdown_to_anki_html(c_notes)}</div>')

    # Media
    if aud_tag:
        media_parts = ['<div class="kn-media">']
        media_parts.append(f'  {aud_tag}')
        media_parts.append('</div>')
        append_section("media", "\n".join(media_parts))

    image_sections = [section for key, section in zip(section_keys, sections) if key == "image"]
    context_sections = [section for key, section in zip(section_keys, sections) if key == "context"]
    ordered_keys = [key for key in section_keys if key not in ("image", "context", "kanji")]
    ordered_sections = [section for key, section in zip(section_keys, sections) if key not in ("image", "context", "kanji")]
    if isinstance(section_order, list):
        sections_by_key: dict[str, list[str]] = {}
        for key, section in zip(ordered_keys, ordered_sections):
            sections_by_key.setdefault(key, []).append(section)
        custom_ordered_sections: list[str] = []
        custom_ordered_keys: list[str] = []
        for key in section_order:
            if isinstance(key, str) and key in sections_by_key:
                matching_sections = sections_by_key.pop(key)
                custom_ordered_sections.extend(matching_sections)
                custom_ordered_keys.extend([key] * len(matching_sections))
        for key in ordered_keys:
            if key in sections_by_key:
                matching_sections = sections_by_key.pop(key)
                custom_ordered_sections.extend(matching_sections)
                custom_ordered_keys.extend([key] * len(matching_sections))
        ordered_sections = custom_ordered_sections
        ordered_keys = custom_ordered_keys

    example_index = next(
        (index for index, key in enumerate(ordered_keys) if key == "example"),
        len(ordered_sections),
    )
    sections = image_sections + ordered_sections[:example_index] + context_sections + ordered_sections[example_index:]

    if kanji_section:
        sections.append(kanji_section)

    if not sections:
        return ""

    body_html = "\n\n".join(sections)
    return f'<div class="kn-card">\n<style>\n{ANKI_CARD_CSS}\n</style>\n\n{body_html}\n</div>'
