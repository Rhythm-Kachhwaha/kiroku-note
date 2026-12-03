"""AnkiConnect service encapsulating all HTTP/JSON-RPC operations."""
from __future__ import annotations

import html
import json
import logging
import os
import re
import socket
from typing import Any
import urllib.error
import urllib.request

logger = logging.getLogger(__name__)

from app.services.anki_formatter import (
    escape_html,
    convert_markdown_to_anki_html,
    format_basic_back,
    format_grammar_back,
    format_grammar_front,
    format_example_html,
    format_kanji_html,
    format_meaning_html,
    format_pitch_badge,
    format_ruby_html,
    sanitize_media_tags,
)
from app.services.card_normalizer import (
    is_same_deck,
    match_deck_in_list,
    normalize_deck,
    normalize_expression,
    normalize_reading,
)


def _clean_field_text(raw: str) -> str:
    """Strip HTML tags and unescape HTML entities from Anki field values."""
    if not raw:
        return ""
    cleaned = re.sub(r"<[^>]+>", "", raw)
    return html.unescape(cleaned).strip()


def _get_field(obj: Any, field_name: str) -> Any:
    if isinstance(obj, dict):
        return obj.get(field_name)
    return getattr(obj, field_name, None)


_POS_LABELS: dict[str, str] = {
    "v1": "Ichidan verb",
    "1-dan": "Ichidan verb",
    "ichidan": "Ichidan verb",
    "ichidan verb": "Ichidan verb",
    "5-dan": "Godan verb",
    "godan": "Godan verb",
    "godan verb": "Godan verb",
    "vs": "Suru verb",
    "suru": "Suru verb",
    "suru verb": "Suru verb",
    "vk": "Kuru verb",
    "kuru": "Kuru verb",
    "adj-i": "i-adjective",
    "i-adj": "i-adjective",
    "i-adjective": "i-adjective",
    "adj-na": "na-adjective",
    "na-adj": "na-adjective",
    "na-adjective": "na-adjective",
    "adj-no": "no-adjective",
    "no-adj": "no-adjective",
    "n": "Noun",
    "noun": "Noun",
    "adv": "Adverb",
    "adv-to": "Adverb",
    "adverb": "Adverb",
    "ctr": "Counter",
    "counter": "Counter",
    "exp": "Expression",
    "conj": "Conjunction",
    "pn": "Pronoun",
    "prt": "Particle",
}


def _extract_word_type(card: dict[str, Any], entries: Any, verb_metadata: Any) -> str:
    explicit = str(_get_field(card, "word_type") or "").strip()
    if explicit:
        return explicit

    if entries and isinstance(entries, list):
        for entry in entries:
            pos_list = list(_get_field(entry, "parts_of_speech") or [])
            if not pos_list:
                for sense in (_get_field(entry, "senses") or []):
                    pos_list.extend(_get_field(sense, "parts_of_speech") or _get_field(sense, "pos") or [])
            for raw_pos in pos_list:
                pos_str = str(raw_pos or "").strip()
                if not pos_str:
                    continue
                low = pos_str.lower()
                if low in _POS_LABELS:
                    return _POS_LABELS[low]
                if low.startswith("v5") or low.startswith("5-dan"):
                    return "Godan verb"
                if low.startswith("v1") or low.startswith("1-dan"):
                    return "Ichidan verb"
                if low.startswith("vs-"):
                    return "Suru verb"
                if low.startswith("godan"):
                    return "Godan verb"
                if low.startswith("ichidan"):
                    return "Ichidan verb"
                if "adverb" in low:
                    return "Adverb"
                return pos_str[:1].upper() + pos_str[1:]

    if verb_metadata and _get_field(verb_metadata, "is_verb"):
        vtype = str(_get_field(verb_metadata, "verb_type") or "").strip()
        if vtype:
            low = vtype.lower()
            if low in _POS_LABELS:
                return _POS_LABELS[low]
            return f"{vtype.capitalize()} verb" if "verb" not in low else vtype
        return "Verb"
    return ""


def _extract_raw_expression_and_reading(fields: dict[str, Any]) -> tuple[str, str]:
    """Extract raw cleaned expression and reading text from an AnkiConnect fields dict."""
    if not isinstance(fields, dict):
        return "", ""
    found_expr = ""
    found_read = ""
    for field_name, field_dict in fields.items():
        raw_val = field_dict.get("value", "") if isinstance(field_dict, dict) else str(field_dict)
        val = _clean_field_text(raw_val)
        lower_name = field_name.lower().replace(" ", "").replace("_", "")
        if lower_name in ("expression", "japanese", "word", "front", "kanji"):
            if not found_expr or lower_name in ("expression", "japanese", "word"):
                found_expr = val
        elif lower_name in ("reading", "furigana", "kana"):
            found_read = val
    return found_expr, found_read


def _parse_clean_expression_and_reading(fields: dict[str, Any]) -> tuple[str, str]:
    """Extract clean base expression and reading (including bracketed furigana) from Anki fields."""
    found_expr, found_read = _extract_raw_expression_and_reading(fields)
    if not found_expr:
        return "", found_read
    base_expr = re.sub(r"\[[^\]]+\]", "", found_expr).strip()
    if found_read:
        return base_expr or found_expr, found_read
    brackets = re.findall(r"\[([^\]]+)\]", found_expr)
    extracted_reading = "".join(brackets).strip()
    return base_expr or found_expr, extracted_reading


class AnkiError(Exception):
    """Base exception for AnkiConnect operations."""
    pass


class AnkiConnectionError(AnkiError):
    """Raised when AnkiConnect cannot be reached (e.g. connection refused)."""
    pass


class AnkiTimeoutError(AnkiError):
    """Raised when an AnkiConnect request times out."""
    pass


class AnkiResponseError(AnkiError):
    """Raised when AnkiConnect returns invalid or unparseable JSON/shape."""
    pass


class AnkiActionError(AnkiError):
    """Raised when AnkiConnect returns an error field in the JSON-RPC response."""
    pass


DEFAULT_ANKICONNECT_URL = "http://127.0.0.1:8765"

# Canonical media field keywords recognized across standard and community note models
IMAGE_FIELD_KEYWORDS: tuple[str, ...] = (
    "image", "picture", "sentenceimage", "sentencepicture",
    "vocabimage", "vocabpicture", "screenshot", "photo",
    "snapshot", "illustration", "images", "pictures"
)

AUDIO_FIELD_KEYWORDS: tuple[str, ...] = (
    "sentenceaudio", "sentencesound", "sentenceaudiofile", "sentence audio", "sentence sound",
    "audio", "sound", "vocabaudio", "vocabsound", "vocab audio", "vocab sound",
    "wordaudio", "word audio", "targetaudio", "targetwordaudio", "kanaaudio", "readingaudio",
    "voice", "pronunciation", "audios", "sounds"
)


class AnkiConnectService:
    """Encapsulates all AnkiConnect HTTP communication and note mapping."""

    @staticmethod
    def _is_loopback_url(url: str) -> bool:
        from urllib.parse import urlparse
        parsed = urlparse(url)
        return parsed.scheme in ("http", "https") and (parsed.hostname or "").lower() in ("127.0.0.1", "localhost", "::1")

    def __init__(self, endpoint_url: str | None = None, timeout_seconds: float = 5.0):
        raw_url = endpoint_url or os.getenv("ANKICONNECT_URL", DEFAULT_ANKICONNECT_URL)
        if not self._is_loopback_url(raw_url):
            raise AnkiError(f"Security violation: AnkiConnect URL must target loopback (localhost/127.0.0.1), got '{raw_url}'")
        self.endpoint_url = raw_url
        self.timeout_seconds = timeout_seconds

    def _invoke(self, action: str, **params: Any) -> Any:
        """Send a JSON-RPC request to AnkiConnect."""
        payload = {
            "action": action,
            "version": 6,
            "params": params,
        }
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            self.endpoint_url,
            data=data,
            headers={
                "Content-Type": "application/json; charset=utf-8",
                "Origin": "http://localhost",
            },
            method="POST",
        )

        try:
            with urllib.request.urlopen(req, timeout=self.timeout_seconds) as response:
                raw_bytes = response.read()
        except urllib.error.HTTPError as error:
            try:
                body = error.read().decode("utf-8")
                parsed = json.loads(body)
                if isinstance(parsed, dict) and parsed.get("error"):
                    raise AnkiActionError(f"AnkiConnect error on '{action}': {parsed['error']}") from error
            except (ValueError, UnicodeDecodeError):
                pass
            raise AnkiResponseError(f"HTTP {error.code} error from AnkiConnect: {error.reason}") from error
        except (urllib.error.URLError, socket.error) as error:
            reason = getattr(error, "reason", error)
            if isinstance(reason, socket.timeout) or "timed out" in str(reason).lower():
                raise AnkiTimeoutError(f"AnkiConnect timed out on '{action}': {reason}") from error
            raise AnkiConnectionError(f"Cannot connect to AnkiConnect at {self.endpoint_url}: {reason}") from error
        except TimeoutError as error:
            raise AnkiTimeoutError(f"AnkiConnect timed out on '{action}': {error}") from error
        except Exception as error:
            raise AnkiError(f"Unexpected error communicating with AnkiConnect: {error}") from error

        try:
            body_text = raw_bytes.decode("utf-8")
            parsed = json.loads(body_text)
        except (ValueError, UnicodeDecodeError) as error:
            raise AnkiResponseError(f"Malformed JSON response from AnkiConnect: {error}") from error

        if not isinstance(parsed, dict):
            raise AnkiResponseError(f"Unexpected response shape from AnkiConnect: expected dict, got {type(parsed).__name__}")

        if "error" not in parsed:
            raise AnkiResponseError("AnkiConnect response missing 'error' field.")

        if parsed["error"] is not None:
            raise AnkiActionError(f"AnkiConnect error on '{action}': {parsed['error']}")

        return parsed.get("result")

    def get_version(self) -> int | str:
        """Return the AnkiConnect API version."""
        result = self._invoke("version")
        if result is None:
            raise AnkiResponseError("AnkiConnect returned empty version.")
        return result

    def is_connected(self) -> tuple[bool, str | None]:
        """Check if AnkiConnect is reachable. Returns (connected, error_message)."""
        try:
            self.get_version()
            return True, None
        except Exception as error:
            return False, str(error)

    def is_available(self) -> bool:
        """Check if AnkiConnect is reachable (disabled during automated test runs)."""
        if os.getenv("PYTEST_CURRENT_TEST") and not os.getenv("KIROKU_ALLOW_LIVE_ANKI"):
            return False
        connected, _ = self.is_connected()
        return connected

    def sync_with_ankiweb(self) -> None:
        """Trigger Anki desktop to synchronize with AnkiWeb."""
        prev_timeout = self.timeout_seconds
        try:
            self.timeout_seconds = 60.0
            self._invoke("sync")
        except Exception:
            pass
        finally:
            self.timeout_seconds = prev_timeout

    def list_decks(self) -> list[str]:
        """Retrieve the list of existing deck names."""
        result = self._invoke("deckNames")
        if not isinstance(result, list):
            raise AnkiResponseError(f"Expected list of deck names, got {type(result).__name__}")
        return [str(d) for d in result]

    def get_deck_stats(self, decks: list[str] | None = None) -> dict[str, Any]:
        """Retrieve deck statistics including card counts from Anki."""
        try:
            target_decks = decks if decks is not None else self.list_decks()
            result = self._invoke("getDeckStats", decks=target_decks)
            if isinstance(result, dict):
                return result
            return {}
        except Exception:
            return {}

    def resolve_deck_name(self, deck_name: str | None) -> str:
        """
        Resolve a requested deck name against existing decks in Anki.
        Reuses existing deck identities (exact, case-insensitive, or hierarchical leaf match)
        to prevent duplicate deck creation.
        """
        if not deck_name or not deck_name.strip():
            return ""
        clean_deck = deck_name.strip()
        try:
            anki_decks = self.list_decks()
            matched = match_deck_in_list(clean_deck, anki_decks)
            if matched:
                return matched
        except Exception:
            pass
        return clean_deck

    def create_deck(self, deck_name: str) -> str:
        """
        Create a deck in Anki if it does not already exist.
        Reuses existing deck matching the intended identity without creating duplicates.
        Returns the canonical deck name.
        """
        clean_deck = (deck_name or "").strip() or "Default"
        resolved_deck = self.resolve_deck_name(clean_deck) or clean_deck
        try:
            existing_decks = self.list_decks()
            if resolved_deck in existing_decks:
                return resolved_deck
        except Exception:
            existing_decks = []

        self._invoke("createDeck", deck=resolved_deck)
        return resolved_deck

    def get_model_names(self) -> list[str]:
        """Retrieve all note model names in Anki."""
        result = self._invoke("modelNames")
        if not isinstance(result, list):
            raise AnkiResponseError(f"Expected list of model names, got {type(result).__name__}")
        return [str(m) for m in result]

    def get_model_field_names(self, model_name: str) -> list[str]:
        """Retrieve field names for a specific note model."""
        result = self._invoke("modelFieldNames", modelName=model_name)
        if not isinstance(result, list):
            raise AnkiResponseError(f"Expected list of field names for model '{model_name}', got {type(result).__name__}")
        return [str(f) for f in result]

    def store_media_file(self, filename: str, data_bytes: bytes | None = None, base64_data: str | None = None) -> str:
        """
        Store a media file in Anki's media collection using storeMediaFile action.
        Accepts raw data bytes or base64 encoded string.
        """
        import base64 as b64_mod
        clean_name = os.path.basename(filename)
        if base64_data is not None:
            b64_payload = base64_data
        elif data_bytes is not None:
            b64_payload = b64_mod.b64encode(data_bytes).decode("ascii")
        else:
            raise AnkiActionError("No media data provided to store_media_file.")

        result = self._invoke("storeMediaFile", filename=clean_name, data=b64_payload, deleteExisting=False)
        return str(result or clean_name)

    def find_existing_note(self, deck_name: str, expression: str, reading: str = "") -> int | None:
        """
        Query AnkiConnect for notes in the deck matching normalized expression and reading.
        Uses findNotes to retrieve candidates, then notesInfo to inspect actual fields.
        Safely escapes user input to avoid query injection.
        """
        norm_target_expr = normalize_expression(expression)
        norm_target_read = normalize_reading(reading)

        # Sanitize deck and expression for query: safely escape double quotes
        resolved_deck = self.resolve_deck_name(deck_name) if (deck_name and deck_name.strip()) else ""
        safe_deck = (resolved_deck or (deck_name or "").strip()).replace('"', '\\"')
        # Search candidates in deck with expression token
        safe_term = expression.strip().replace('"', '\\"').replace("'", "").replace("*", "")

        # Guard: if expression is empty after sanitization, we cannot identify any
        # specific note. Issuing a bare deck query would match every note in the deck
        # and could produce false positives. Return None immediately.
        if not safe_term:
            return None

        if safe_deck:
            query = f'deck:"{safe_deck}" "{safe_term}"'
        else:
            query = f'"{safe_term}"'

        candidate_ids = self._invoke("findNotes", query=query)
        if not isinstance(candidate_ids, list) or not candidate_ids:
            return None

        # Inspect candidates in chunks (max 50)
        note_infos = self._invoke("notesInfo", notes=candidate_ids[:50])
        if not isinstance(note_infos, list):
            return None

        for note in note_infos:
            if not isinstance(note, dict):
                continue

            # Optional deck validation if note includes deckName and deck_name was explicitly specified
            if safe_deck and "deckName" in note and note["deckName"]:
                if not is_same_deck(note["deckName"], deck_name) and not is_same_deck(note["deckName"], resolved_deck):
                    continue

            fields = note.get("fields", {})
            found_expr, found_read = _extract_raw_expression_and_reading(fields)

            if not found_expr:
                continue

            # Check matching expression: direct match or bracketed reading (e.g. Basic model "映画 [えいが]")
            expr_matched = False
            extracted_reading = ""

            if normalize_expression(found_expr) == norm_target_expr:
                expr_matched = True
            else:
                base_expr = re.sub(r"\[[^\]]+\]", "", found_expr).strip()
                if normalize_expression(base_expr) == norm_target_expr:
                    expr_matched = True
                    brackets = re.findall(r"\[([^\]]+)\]", found_expr)
                    extracted_reading = "".join(brackets).strip()

            if not expr_matched:
                continue

            effective_read = found_read or extracted_reading
            # If reading is present in both, compare reading
            if norm_target_read and effective_read:
                if normalize_reading(effective_read) == norm_target_read:
                    return int(note["noteId"])
            else:
                return int(note["noteId"])

        return None

    def note_matches_card(self, note_id: int, expression: str, reading: str = "", deck_name: str | None = None) -> bool:
        """Check whether a stored Anki note still matches the local card identity."""
        try:
            note_infos = self._invoke("notesInfo", notes=[int(note_id)])
        except AnkiConnectionError:
            raise
        except Exception:
            return False
        if not isinstance(note_infos, list) or not note_infos:
            return False

        note = note_infos[0]
        if not isinstance(note, dict):
            return False

        # We intentionally do not reject solely on deck mismatch:
        # A note ID in Anki is a unique primary key. If a user moved the card in Anki
        # or local card was assigned 'Default', the note identity still matches.

        fields = note.get("fields", {})
        found_expr, found_read = _extract_raw_expression_and_reading(fields)

        if not found_expr:
            return False

        norm_target_expr = normalize_expression(expression)
        norm_target_read = normalize_reading(reading)
        if normalize_expression(found_expr) == norm_target_expr:
            expr_match = True
        else:
            base_expr = re.sub(r"\[[^\]]+\]", "", found_expr).strip()
            expr_match = normalize_expression(base_expr) == norm_target_expr
        if not expr_match:
            return False

        if norm_target_read:
            effective_read = found_read or ""
            if not effective_read:
                brackets = re.findall(r"\[([^\]]+)\]", found_expr)
                effective_read = "".join(brackets).strip()
            if effective_read:
                return normalize_reading(effective_read) == norm_target_read

        return True

    def get_note_deck(self, note_id: int) -> str | None:
        """Retrieve the deck name of an existing note by ID."""
        try:
            note_infos = self._invoke("notesInfo", notes=[int(note_id)])
            if isinstance(note_infos, list) and note_infos and isinstance(note_infos[0], dict):
                deck = note_infos[0].get("deckName")
                if deck:
                    return str(deck)
                # In standard AnkiConnect notesInfo does not contain deckName; inspect its first card
                cards = note_infos[0].get("cards") or []
                if cards:
                    card_infos = self._invoke("cardsInfo", cards=[int(cards[0])])
                    if isinstance(card_infos, list) and card_infos and isinstance(card_infos[0], dict):
                        cdeck = card_infos[0].get("deckName")
                        return str(cdeck) if cdeck else None
        except Exception:
            return None
        return None

    def update_note_fields(self, note_id: int, fields: dict[str, str]) -> None:
        """Update fields on an existing note via AnkiConnect updateNoteFields."""
        if not fields:
            return
        self._invoke("updateNoteFields", note={"id": int(note_id), "fields": fields})

    def find_cards(self, query: str = "") -> list[int]:
        """Return Anki card IDs matching an Anki search query."""
        result = self._invoke("findCards", query=query)
        if not isinstance(result, list):
            raise AnkiResponseError(f"Expected list of card IDs, got {type(result).__name__}")
        return [int(cid) for cid in result if cid is not None]

    def get_notes_info(self, note_ids: list[int]) -> list[dict[str, Any]]:
        """Retrieve note metadata for note IDs via AnkiConnect notesInfo."""
        clean_ids = [int(nid) for nid in note_ids if nid is not None]
        if not clean_ids:
            return []
        notes: list[dict[str, Any]] = []
        for idx in range(0, len(clean_ids), 100):
            chunk = clean_ids[idx : idx + 100]
            result = self._invoke("notesInfo", notes=chunk)
            if not isinstance(result, list):
                raise AnkiResponseError(f"Expected list from notesInfo, got {type(result).__name__}")
            for item in result:
                if isinstance(item, dict) and item.get("noteId") is not None:
                    notes.append(item)
        return notes

    def get_cards_info(self, card_ids: list[int]) -> list[dict[str, Any]]:
        """Retrieve per-card FSRS/SM-2 review metrics via AnkiConnect cardsInfo."""
        clean_ids = [int(cid) for cid in card_ids if cid is not None]
        if not clean_ids:
            return []

        cards: list[dict[str, Any]] = []
        for idx in range(0, len(clean_ids), 100):
            chunk = clean_ids[idx : idx + 100]
            result = self._invoke("cardsInfo", cards=chunk)
            if not isinstance(result, list):
                raise AnkiResponseError(f"Expected list from cardsInfo, got {type(result).__name__}")
            for raw in result:
                if not isinstance(raw, dict):
                    continue
                queue_val = int(raw.get("queue") or 0)
                note_raw = raw.get("note") if raw.get("note") is not None else raw.get("noteId")
                cid_val = int(raw.get("cardId") if raw.get("cardId") is not None else raw.get("card_id") or 0)
                fields = raw.get("fields") if isinstance(raw.get("fields"), dict) else {}
                expr, reading = _parse_clean_expression_and_reading(fields) if fields else ("", "")
                cards.append(
                    {
                        "card_id": cid_val,
                        "cardId": cid_val,
                        "note_id": int(note_raw) if note_raw is not None else None,
                        "note": int(note_raw) if note_raw is not None else None,
                        "deck_name": str(raw.get("deckName") or ""),
                        "interval": int(raw.get("interval") or 0),
                        "lapses": int(raw.get("lapses") or 0),
                        "queue": queue_val,
                        "reps": int(raw.get("reps") or 0),
                        "type": int(raw.get("type") or 0),
                        "flags": int(raw.get("flags") or 0),
                        "due": int(raw.get("due") or 0),
                        "suspended": queue_val == -1,
                        "expression": expr,
                        "reading": reading,
                        "fields": fields,
                    }
                )
        return cards

    def answer_cards(self, answers: list[dict[str, int]]) -> list[bool]:
        """Answer one or more cards in Anki via AnkiConnect v6 answerCards action."""
        payload: list[dict[str, int]] = []
        for item in answers:
            cid = item.get("cardId") if "cardId" in item else item.get("card_id")
            ease = item.get("ease")
            if cid is None or ease is None:
                continue
            clamped_ease = max(1, min(4, int(ease)))
            payload.append({"cardId": int(cid), "ease": clamped_ease})

        if not payload:
            return []

        try:
            res = self._invoke("answerCards", answers=payload)
            if not isinstance(res, list):
                logger.warning("Unexpected answerCards response type: %s (%r)", type(res).__name__, res)
                return [False] * len(payload)
            results = [bool(item) for item in res]
            if len(results) < len(payload):
                results.extend([False] * (len(payload) - len(results)))
            return results[: len(payload)]
        except Exception as exc:
            logger.warning("AnkiConnect answerCards failed for %d card(s): %s", len(payload), exc)
            return [False] * len(payload)

    def answer_card(self, card_id: int, ease: int) -> bool:
        """Answer a single card in Anki via AnkiConnect v6 answerCards action."""
        results = self.answer_cards([{"cardId": int(card_id), "ease": int(ease)}])
        return bool(results and results[0])

    def get_reviews_of_cards(self, card_ids: list[int]) -> dict[int, list[dict[str, Any]]]:
        """Retrieve review history logs for card IDs from AnkiConnect."""
        clean_ids = [int(cid) for cid in card_ids if cid is not None]
        if not clean_ids:
            return {}
        try:
            res = self._invoke("getReviewsOfCards", cards=clean_ids)
            if not isinstance(res, dict):
                return {}
            out: dict[int, list[dict[str, Any]]] = {}
            for k, v in res.items():
                try:
                    cid = int(k)
                    out[cid] = v if isinstance(v, list) else []
                except (ValueError, TypeError):
                    continue
            return out
        except Exception:
            return {}

    def suspend_cards(self, card_ids: list[int]) -> bool:
        """Suspend cards in Anki."""
        clean_ids = [int(cid) for cid in card_ids if cid is not None]
        if not clean_ids:
            return True
        try:
            return bool(self._invoke("suspend", cards=clean_ids) is not False)
        except Exception:
            return False

    def unsuspend_cards(self, card_ids: list[int]) -> bool:
        """Unsuspend cards in Anki."""
        clean_ids = [int(cid) for cid in card_ids if cid is not None]
        if not clean_ids:
            return True
        try:
            return bool(self._invoke("unsuspend", cards=clean_ids) is not False)
        except Exception:
            return False

    def get_current_anki_day(self) -> int | None:
        """Determine Anki's current scheduling day number for review cards."""
        try:
            # Check cards due today
            due_cids = self.find_cards("prop:due=0")
            if due_cids:
                infos = self.get_cards_info([due_cids[0]])
                if infos and infos[0].get("queue") == 2:
                    return int(infos[0]["due"])
            # Fallback: check cards due tomorrow
            tomorrow_cids = self.find_cards("prop:due=1")
            if tomorrow_cids:
                infos = self.get_cards_info([tomorrow_cids[0]])
                if infos and infos[0].get("queue") == 2:
                    return int(infos[0]["due"]) - 1
            # Fallback: check cards due yesterday
            yesterday_cids = self.find_cards("prop:due=-1")
            if yesterday_cids:
                infos = self.get_cards_info([yesterday_cids[0]])
                if infos and infos[0].get("queue") == 2:
                    return int(infos[0]["due"]) + 1
        except Exception as exc:
            logger.debug("Could not resolve current Anki day from prop:due: %s", exc)
        return None

    def set_note_tags(self, note_id: int, tags: list[str]) -> bool:
        """Synchronize tags on an existing note via AnkiConnect."""
        clean_tags = [str(t).strip() for t in tags if str(t).strip()]
        tags_str = " ".join(clean_tags)
        try:
            self._invoke("setNoteTags", notes=[int(note_id)], tags=tags_str)
            return True
        except Exception as err:
            logger.debug("setNoteTags notice: %s; trying clear/addTags", err)
            try:
                self._invoke("clearNoteTags", notes=[int(note_id)])
                if clean_tags:
                    self._invoke("addTags", notes=[int(note_id)], tags=tags_str)
                return True
            except Exception as fallback_err:
                logger.warning("Failed setting tags on note %s: %s", note_id, fallback_err)
                return False

    def are_suspended(self, card_ids: list[int]) -> list[bool]:
        """Check if cards are suspended in Anki."""
        clean_ids = [int(cid) for cid in card_ids if cid is not None]
        if not clean_ids:
            return []
        try:
            res = self._invoke("areSuspended", cards=clean_ids)
            return list(res or [])
        except Exception:
            return []

    def get_card_metrics(
        self,
        *,
        query: str | None = None,
        deck_name: str | None = None,
        note_ids: list[int] | None = None,
    ) -> list[dict[str, Any]]:
        """
        Retrieve normalized card review metrics plus expression/reading from AnkiConnect.

        When note_ids is supplied, fetches those specific notes' cards; otherwise runs findCards.
        """
        note_meta: dict[int, tuple[str, str, str]] = {}
        card_ids: list[int] = []

        if note_ids is not None:
            clean_note_ids = [int(nid) for nid in note_ids if nid is not None]
            if not clean_note_ids:
                return []
            notes = self.get_notes_info(clean_note_ids)
            found_note_ids: set[int] = set()
            for note in notes:
                nid = int(note["noteId"])
                found_note_ids.add(nid)
                expr, reading = _parse_clean_expression_and_reading(note.get("fields", {}))
                note_meta[nid] = (expr, reading, str(note.get("deckName") or ""))
                for cid in note.get("cards") or []:
                    if cid is not None:
                        card_ids.append(int(cid))
            if not card_ids and found_note_ids:
                nid_query = " OR ".join(f"nid:{nid}" for nid in sorted(found_note_ids))
                card_ids = self.find_cards(nid_query)
        else:
            if query and query.strip():
                effective_query = query.strip()
            elif deck_name and deck_name.strip():
                safe_deck = deck_name.strip().replace('"', '\\"')
                effective_query = f'deck:"{safe_deck}"'
            else:
                effective_query = ""
            card_ids = self.find_cards(effective_query)

        if not card_ids:
            return []

        cards = self.get_cards_info(card_ids)
        missing_note_ids = sorted(
            {
                int(c["note_id"])
                for c in cards
                if c.get("note_id") is not None and not c.get("expression") and int(c["note_id"]) not in note_meta
            }
        )
        if missing_note_ids:
            for note in self.get_notes_info(missing_note_ids):
                nid = int(note["noteId"])
                expr, reading = _parse_clean_expression_and_reading(note.get("fields", {}))
                note_meta[nid] = (expr, reading, str(note.get("deckName") or ""))

        for card in cards:
            nid = card.get("note_id")
            if nid is not None and nid in note_meta:
                meta_expr, meta_read, meta_deck = note_meta[nid]
                if not card["expression"]:
                    card["expression"] = meta_expr
                if not card["reading"]:
                    card["reading"] = meta_read
                if not card["deck_name"]:
                    card["deck_name"] = meta_deck

        return cards

    def _model_supports_card(self, field_names: list[str]) -> bool:
        """Check if model fields contain at least one prompt field and one answer field."""
        fields_clean = {f.lower().replace(" ", "").replace("_", "").replace("-", "") for f in field_names}
        prompt_keywords = {
            "front", "expression", "word", "japanese", "kanji", "targetword",
            "vocabulary", "vocabkanji", "headword", "vocab"
        }
        answer_keywords = {
            "back", "meaning", "definition", "glossary", "english", "vocabmeaning",
            "primarymeaning", "englishmeaning", "vocabdef"
        }
        has_prompt = bool(fields_clean.intersection(prompt_keywords))
        has_answer = bool(fields_clean.intersection(answer_keywords))
        return has_prompt and has_answer

    def resolve_note_model(self, preferred_model: str | None = None) -> tuple[str, list[str]]:
        """
        Determine the note model to use.
        1. Check preferred_model if specified and available.
        2. Check ANKI_NOTE_MODEL environment override if configured.
        3. Prefer models containing 'mining' or 'vocab' that support card fields.
        4. Check 'Basic' if available.
        5. Check any available model with 'japanese' that supports card fields.
        6. Fallback to any model supporting card fields, or 'Basic', or first available.
        """
        available = self.get_model_names()
        if not available:
            raise AnkiActionError("No note models available in Anki.")

        # 0. Preferred model
        if preferred_model and preferred_model in available:
            return preferred_model, self.get_model_field_names(preferred_model)

        # 1. Environment override
        env_model = os.getenv("ANKI_NOTE_MODEL")
        if env_model and env_model in available:
            return env_model, self.get_model_field_names(env_model)

        # 1b. Prefer Kiroku-managed model if created
        if "Kiroku" in available:
            return "Kiroku", self.get_model_field_names("Kiroku")

        # 2. Prefer mining/vocab models that support cards
        for name in available:
            lower = name.lower()
            if any(k in lower for k in ("mining", "vocab")):
                fields = self.get_model_field_names(name)
                if self._model_supports_card(fields):
                    return name, fields

        # 3. Check Basic
        if "Basic" in available:
            fields = self.get_model_field_names("Basic")
            if self._model_supports_card(fields):
                return "Basic", fields

        # 4. Check other Japanese models supporting cards
        for name in available:
            if "japanese" in name.lower():
                fields = self.get_model_field_names(name)
                if self._model_supports_card(fields):
                    return name, fields

        # 5. Check any model supporting cards
        for name in available:
            fields = self.get_model_field_names(name)
            if self._model_supports_card(fields):
                return name, fields

        if "Basic" in available:
            return "Basic", self.get_model_field_names("Basic")

        first = available[0]
        fields = self.get_model_field_names(first)
        return first, fields

    def get_model_capabilities(self, model_name: str | None = None) -> dict[str, Any]:
        """
        Inspect capabilities of a model in Anki.
        If model_name is not provided, resolves the default note model.
        Returns dict with model_name, fields, supports_image, supports_audio, supports_sentence.
        """
        if model_name and model_name.strip():
            chosen_model = model_name.strip()
            fields = self.get_model_field_names(chosen_model)
        else:
            chosen_model, fields = self.resolve_note_model()

        fields_clean = {f.lower().replace(" ", "").replace("_", "").replace("-", "") for f in fields}

        image_keywords = set(IMAGE_FIELD_KEYWORDS)
        supports_image = bool(fields_clean.intersection(image_keywords))

        audio_keywords = set(AUDIO_FIELD_KEYWORDS)
        supports_audio = bool(fields_clean.intersection(audio_keywords))

        sentence_keywords = {"examplesentence", "sentenceexpression", "sentence", "sentences", "example", "examples"}
        supports_sentence = bool(fields_clean.intersection(sentence_keywords))

        audio_field = None
        for f in fields:
            clean = f.lower().replace(" ", "").replace("_", "").replace("-", "")
            if clean in audio_keywords:
                audio_field = f
                break

        image_field = None
        for f in fields:
            clean = f.lower().replace(" ", "").replace("_", "").replace("-", "")
            if clean in image_keywords:
                image_field = f
                break

        return {
            "model_name": chosen_model,
            "fields": fields,
            "supports_image": supports_image,
            "supports_audio": supports_audio,
            "supports_sentence": supports_sentence,
            "audio_field": audio_field,
            "image_field": image_field,
        }

    def map_card_to_fields(self, card: dict[str, Any], model_fields: list[str]) -> dict[str, str]:
        """
        Deterministically map card fields to the model's fields.
        Supports standard Japanese fields, community templates (Yomitan, Core 2k/6k, Kaishi, Japanese Mining),
        as well as Basic (Front/Back).
        Consumes AnkiFormatter for HTML formatting, ruby annotations, and media sanitization.
        """
        field_map: dict[str, str] = {}
        fields_lower = {f.lower().replace(" ", "").replace("_", "").replace("-", ""): f for f in model_fields}

        expr = str(card.get("expression", "") or "").strip()
        reading = str(card.get("reading", "") or "").strip()
        meaning = str(card.get("meaning", "") or "").strip()
        hint = str(card.get("hint", "") or "").strip()
        example = str(card.get("example_sentence", "") or "").strip()
        example_trans = str(card.get("example_translation", "") or "").strip()
        example_reading = card.get("example_reading")
        notes = str(card.get("notes", "") or "").strip()
        entries = card.get("entries")
        kanji_entries = card.get("kanji_entries")
        examples = card.get("examples")
        pitches = card.get("pitches")

        # Extract pitch if not provided at top-level
        if pitches is None and entries and isinstance(entries, list):
            for e in entries:
                e_pitches = e.get("pitches") if isinstance(e, dict) else getattr(e, "pitches", None)
                if e_pitches and isinstance(e_pitches, list):
                    pitches = e_pitches
                    break

        # Extract example reading with ruby if not provided at top-level
        if not example_reading:
            if entries and isinstance(entries, list):
                for e in entries:
                    for s in (e.get("senses") if isinstance(e, dict) else getattr(e, "senses", [])) or []:
                        for eg in (s.get("examples") if isinstance(s, dict) else getattr(s, "examples", [])) or []:
                            eg_ja = eg.get("japanese") if isinstance(eg, dict) else getattr(eg, "japanese", "")
                            eg_rd = eg.get("reading") if isinstance(eg, dict) else getattr(eg, "reading", "")
                            if eg_rd and (not example or eg_ja == example):
                                example_reading = eg_rd
                                break
            if not example_reading and examples and isinstance(examples, list):
                for eg in examples:
                    eg_ja = eg.get("japanese") if isinstance(eg, dict) else getattr(eg, "japanese", "")
                    eg_rd = eg.get("reading") if isinstance(eg, dict) else getattr(eg, "reading", "")
                    if eg_rd and (not example or eg_ja == example):
                        example_reading = eg_rd
                        break

        # Extract JLPT level from card if present
        jlpt_level = card.get("jlpt_level") if isinstance(card, dict) else getattr(card, "jlpt_level", None)
        settings = card.get("card_settings") if isinstance(card, dict) else getattr(card, "card_settings", None)
        presentation = settings.get("preview_presentation", {}) if isinstance(settings, dict) else {}
        presentation = presentation if isinstance(presentation, dict) else {}
        front_presentation = presentation.get("front", {})
        back_presentation = presentation.get("back", {})
        front_presentation = front_presentation if isinstance(front_presentation, dict) else {}
        back_presentation = back_presentation if isinstance(back_presentation, dict) else {}
        front_text = front_presentation.get("text", {})
        back_text = back_presentation.get("text", {})
        front_text = front_text if isinstance(front_text, dict) else {}
        back_text = back_text if isinstance(back_text, dict) else {}

        # Defense-in-depth: Discard stale cross-card text overrides if entries exist and override contradicts canonical card data
        if back_text and "meaning" in back_text:
            override_m = str(back_text["meaning"]).strip()
            canonical_m = str(meaning or "").strip()
            if canonical_m and override_m and override_m != canonical_m and entries:
                back_text = {k: v for k, v in back_text.items() if k != "meaning"}

        if back_text and "reading" in back_text:
            override_r = str(back_text["reading"]).strip()
            canonical_r = str(reading or "").strip()
            if canonical_r and override_r and override_r != canonical_r and entries:
                back_text = {k: v for k, v in back_text.items() if k != "reading"}

        expression_override = front_text.get("expression")
        front_reading = str(front_text.get("reading", reading))
        back_reading = str(back_text.get("reading", reading))
        front_meaning = str(front_text.get("meaning", meaning))
        back_meaning = str(back_text.get("meaning", meaning))
        front_hint = str(front_text.get("hint", hint))
        back_hint = str(back_text.get("hint", hint))
        if expression_override is not None:
            expr = str(expression_override)
        example = str(back_text.get("example_sentence", example))
        example_trans = str(back_text.get("example_translation", example_trans))
        notes = str(back_text.get("notes", notes))

        # Media values sanitized for Anki
        raw_img = (card.get("image") or "").strip()
        raw_aud = (card.get("audio") or "").strip()

        # Format image and audio for custom model fields (no extra class)
        formatted_img, formatted_aud = sanitize_media_tags(image=raw_img, audio=raw_aud, img_class=None)

        # Formatted meaning HTML
        formatted_meaning = format_meaning_html(meaning_text=meaning, entries=entries)

        # Escaped plain text values
        escaped_expr = escape_html(expr)
        escaped_reading = escape_html(reading)
        escaped_hint = escape_html(hint)
        formatted_notes = convert_markdown_to_anki_html(notes)
        escaped_trans = escape_html(example_trans)

        # Check if model is standard Front/Back (Basic)
        if "front" in fields_lower and "back" in fields_lower:
            front_field = fields_lower["front"]
            back_field = fields_lower["back"]
            if str(card.get("card_kind", "")).lower() == "grammar":
                grammar_settings = settings if isinstance(settings, dict) else {}
                field_map[front_field] = format_grammar_front(
                    sentence=example or str(grammar_settings.get("sentence", "")),
                    span=grammar_settings.get("span"),
                    pattern=str(grammar_settings.get("pattern_display", expr)),
                )
                field_map[back_field] = format_grammar_back(
                    card=card,
                    pattern=expr,
                    pattern_display=str(grammar_settings.get("pattern_display", expr)),
                    jlpt_level=str(jlpt_level or grammar_settings.get("level", "")),
                    meaning=meaning,
                    explanation=str(grammar_settings.get("english_breakdown", notes)),
                    matched_formation=str(grammar_settings.get("matched_formation", "")),
                    translation=example_trans,
                    examples=grammar_settings.get("examples", []),
                    sentence=example,
                )
                return field_map

            # Template settings resolution (single source of truth)
            settings = settings or {}
            front_cfg = settings.get("front", {}) if isinstance(settings, dict) else {}
            back_cfg = settings.get("back", {}) if isinstance(settings, dict) else {}

            show_reading_front = bool(front_cfg.get("show_reading", False))
            show_meaning_front = bool(front_cfg.get("show_meaning", False))
            show_kanji_reading_front = bool(front_cfg.get("show_kanji_reading", False))
            show_hint_front = bool(front_cfg.get("show_hint", False))

            show_reading_back = bool(back_cfg.get("show_reading", True))
            show_meaning_back = bool(back_cfg.get("show_meaning", True))
            show_hint_back = bool(back_cfg.get("show_hint", True))
            show_jlpt = bool(settings.get("show_jlpt", True))
            show_verb_type = bool(settings.get("show_verb_type", True))
            show_strokes = bool(settings.get("show_strokes", True))
            furigana_mode = str(settings.get("furigana_mode", "all"))

            # Front: Japanese expression is base. Optional reading, kanji reading, meaning, hint
            front_elements = [escaped_expr]
            front_sections = {"expression": f'<div class="kn-front-expression">{escaped_expr}</div>'}
            front_reading_html = escape_html(front_reading)
            front_meaning_html = format_meaning_html(
                meaning_text=front_meaning,
                entries=[] if "meaning" in front_text else entries,
            )
            front_hint_html = escape_html(front_hint)
            if show_reading_front and front_reading:
                reading_html = f'<div class="kn-front-reading">{front_reading_html}</div>'
                front_elements.append(reading_html)
                front_sections["reading"] = reading_html
            if show_kanji_reading_front and kanji_entries:
                kanji_readings = []
                for k in kanji_entries:
                    onyomi = _get_field(k, "onyomi") or []
                    kunyomi = _get_field(k, "kunyomi") or []
                    parts = []
                    if onyomi:
                        parts.append(f'<span class="kn-reading-lbl">On:</span> <span class="kn-onyomi">{", ".join(escape_html(str(x)) for x in onyomi)}</span>')
                    if kunyomi:
                        parts.append(f'<span class="kn-reading-lbl">Kun:</span> <span class="kn-kunyomi">{", ".join(escape_html(str(x)) for x in kunyomi)}</span>')
                    if parts:
                        kanji_readings.append(" ".join(parts))
                if kanji_readings:
                    kanji_reading_html = f'<div class="kn-front-kanji-reading">{"<br>".join(kanji_readings)}</div>'
                    front_elements.append(kanji_reading_html)
                    front_sections["kanji_reading"] = kanji_reading_html
            if show_meaning_front and front_meaning_html:
                meaning_html = f'<div class="kn-front-meaning">{front_meaning_html}</div>'
                front_elements.append(meaning_html)
                front_sections["meaning"] = meaning_html
            if show_hint_front and front_hint:
                hint_html = f'<div class="kn-hint">Hint: {front_hint_html}</div>'
                front_elements.append(hint_html)
                front_sections["hint"] = hint_html

            front_order = front_presentation.get("order")
            if isinstance(front_order, list):
                if show_jlpt and jlpt_level:
                    jlpt_text = str(jlpt_level)
                    if not jlpt_text.upper().startswith("JLPT"):
                        jlpt_text = f"JLPT {jlpt_text}"
                    front_sections["jlpt"] = f'<div class="kn-front-tags"><span class="kn-tag kn-jlpt">{escape_html(jlpt_text)}</span></div>'
                ordered_front = []
                for key in front_order:
                    if isinstance(key, str) and key in front_sections and front_sections[key] not in ordered_front:
                        ordered_front.append(front_sections[key])
                for section in front_sections.values():
                    if section not in ordered_front:
                        ordered_front.append(section)
                field_map[front_field] = "\n".join(ordered_front)
            elif len(front_elements) > 1:
                field_map[front_field] = f'<div class="kn-front-expression">{escaped_expr}</div>\n' + "\n".join(front_elements[1:])
            else:
                field_map[front_field] = escaped_expr

            # Dedicated media field detection on Basic model
            dedicated_img_field = None
            if formatted_img:
                for k in IMAGE_FIELD_KEYWORDS:
                    clean_k = k.lower().replace(" ", "").replace("_", "").replace("-", "")
                    if clean_k in fields_lower and clean_k not in ("front", "back"):
                        dedicated_img_field = fields_lower[clean_k]
                        break

            dedicated_aud_field = None
            if formatted_aud:
                for k in AUDIO_FIELD_KEYWORDS:
                    clean_k = k.lower().replace(" ", "").replace("_", "").replace("-", "")
                    if clean_k in fields_lower and clean_k not in ("front", "back"):
                        dedicated_aud_field = fields_lower[clean_k]
                        break

            # If dedicated media fields exist, omit from Back composite
            img_for_back = "" if dedicated_img_field else raw_img
            aud_for_back = "" if dedicated_aud_field else raw_aud

            # Back: generated via AnkiFormatter respecting card_settings
            field_map[back_field] = format_basic_back(
                card=card,
                expression=expr,
                reading=back_reading,
                meaning=back_meaning,
                entries=[] if "meaning" in back_text else entries,
                kanji_entries=kanji_entries,
                example_sentence=example,
                example_reading=example_reading,
                example_translation=example_trans,
                hint=back_hint,
                notes=notes,
                image=img_for_back,
                audio=aud_for_back,
                pitches=pitches,
                jlpt_level=jlpt_level,
                verb_metadata=_get_field(card, "verb_metadata"),
                show_reading=show_reading_back,
                show_meaning=show_meaning_back,
                show_jlpt=show_jlpt,
                show_hint=show_hint_back,
                show_verb_type=show_verb_type,
                show_strokes=show_strokes,
                furigana_mode=furigana_mode,
                section_order=back_presentation.get("order") if isinstance(back_presentation.get("order"), list) else None,
            )

            # Assign to dedicated media fields if present
            if dedicated_img_field and formatted_img:
                field_map[dedicated_img_field] = formatted_img
            if dedicated_aud_field and formatted_aud:
                field_map[dedicated_aud_field] = formatted_aud

            # Populate additional non-media fields if present in model
            if "word" in fields_lower and fields_lower["word"] not in field_map and escaped_expr:
                field_map[fields_lower["word"]] = escaped_expr
            if "reading" in fields_lower and fields_lower["reading"] not in field_map and escaped_reading:
                field_map[fields_lower["reading"]] = escaped_reading

            return field_map

        # Check if model has a dedicated translation field
        has_trans_field = any(
            k in fields_lower
            for k in (
                "exampletranslation",
                "sentencetranslation",
                "sentenceenglish",
                "examplesentencemeaning",
                "translation",
            )
        )

        # Formatted example sentence HTML
        # If model has a dedicated translation field, don't duplicate translation in example sentence block
        is_kiroku_model = "wordtype" in fields_lower or "sentencefurigana" in fields_lower
        formatted_example = format_example_html(
            japanese=example,
            translation=None if has_trans_field else example_trans,
            reading=example_reading,
            highlight_term=expr if is_kiroku_model else None,
            include_label=not is_kiroku_model,
        )

        # Specialized or multi-field model: match fields deterministically
        if any(isinstance(side, dict) and isinstance(side.get("order"), list) for side in (front_presentation, back_presentation)):
            raise AnkiActionError("Preview block ordering requires an Anki note type with Front and Back fields. Select Basic to send this card.")
        for key, front_value, back_value in (
            ("reading", front_text.get("reading"), back_text.get("reading")),
            ("meaning", front_text.get("meaning"), back_text.get("meaning")),
            ("hint", front_text.get("hint"), back_text.get("hint")),
        ):
            if front_value is not None and back_value is not None and str(front_value) != str(back_value):
                raise AnkiActionError(f"This note type cannot store different Front and Back {key} text. Select Basic to send this card.")
        reading = front_reading if "reading" in front_text else back_reading
        meaning = front_meaning if "meaning" in front_text else back_meaning
        hint = front_hint if "hint" in front_text else back_hint
        escaped_reading = escape_html(reading)
        escaped_hint = escape_html(hint)
        formatted_meaning = format_meaning_html(
            meaning_text=meaning,
            entries=[] if ("meaning" in front_text or "meaning" in back_text or ("wordtype" in fields_lower and meaning)) else entries,
        )

        def assign(keys: tuple[str, ...], value: str) -> bool:
            if not value:
                return False
            for k in keys:
                clean_k = k.lower().replace(" ", "").replace("_", "").replace("-", "")
                if clean_k in fields_lower:
                    real_name = fields_lower[clean_k]
                    if real_name not in field_map:
                        field_map[real_name] = value
                        return True
            return False

        assign(("expression", "japanese", "word", "front", "kanji", "vocabkanji", "vocab", "targetword", "vocabulary", "headword"), escaped_expr)
        if is_kiroku_model and "furigana" in fields_lower and escaped_expr and escaped_reading and escaped_reading != escaped_expr:
            has_kanji = any("\u4e00" <= ch <= "\u9fff" or "\u3400" <= ch <= "\u4dbf" or "\uf900" <= ch <= "\ufaff" for ch in expr)
            if has_kanji:
                assign(("furigana",), f"{escaped_expr}[{escaped_reading}]")
        assign(("reading", "furigana", "kana", "vocabfurigana", "vocabreading", "kanareading", "readingfurigana"), escaped_reading)
        if is_kiroku_model and "sentencefurigana" in fields_lower:
            # Sentence already carries <ruby> furigana + <b> highlight; clear SentenceFurigana so Anki renders Sentence directly
            field_map[fields_lower["sentencefurigana"]] = ""
        assign(("meaning", "glossary", "english", "definition", "back", "vocabdef", "vocabmeaning", "meaningglossary", "primarymeaning", "englishmeaning"), formatted_meaning)
        assign(("hint",), escaped_hint)
        assign(("examplesentence", "sentenceexpression", "sentence", "sentences", "example", "examples"), formatted_example)
        assign(("exampletranslation", "sentencetranslation", "sentenceenglish", "examplesentencemeaning", "translation"), escaped_trans)
        assign(("notes", "note", "comment"), formatted_notes)
        tags_raw = str(_get_field(card, "tags") or "").strip()
        if tags_raw:
            assign(("tags",), escape_html(tags_raw))

        # WordType (POS / verb group) for Kiroku-style templates
        word_type_str = _extract_word_type(card, entries, _get_field(card, "verb_metadata"))
        if word_type_str:
            assign(("wordtype", "word_type", "pos", "partofspeech"), escape_html(word_type_str))

        # JLPT badge (e.g. "N5", "N3")
        if jlpt_level:
            jlpt_clean = str(jlpt_level).strip().upper()
            if jlpt_clean.startswith("JLPT"):
                jlpt_clean = jlpt_clean[4:].strip()
            if jlpt_clean:
                assign(("jlpt", "jlptlevel", "jlpt_level"), escape_html(jlpt_clean))

        # Pitch field if supported by model
        if pitches and isinstance(pitches, list) and pitches[0]:
            pitch_badge = format_pitch_badge(pitches[0])
            if pitch_badge:
                assign(("pitch", "pitchaccent", "vocabpitch"), pitch_badge)

        # Kanji fields if supported by model (clean breakdown for Kiroku: no stroke order SVG, grade, or stroke count)
        if kanji_entries and isinstance(kanji_entries, list):
            formatted_kanji = (
                format_kanji_html(
                    kanji_entries,
                    show_strokes=False,
                    show_grade=False,
                    show_stroke_count=False,
                    show_freq=False,
                    show_dict_tag=False,
                    jlpt_prefix=False,
                )
                if is_kiroku_model
                else format_kanji_html(kanji_entries)
            )
            if formatted_kanji:
                assign(
                    (
                        "kanjidata",
                        "kanjientries",
                        "kanjiinfo",
                        "kanjidetails",
                        "kanjibreakdown",
                        "kanjimeaning",
                        "kanjimeanings",
                        "kanjinotes",
                        "kanji_breakdown",
                        "kanjis",
                        "characters",
                    ),
                    formatted_kanji,
                )

        image_keys = IMAGE_FIELD_KEYWORDS
        img_assigned = assign(image_keys, formatted_img)

        audio_keys = AUDIO_FIELD_KEYWORDS
        aud_assigned = assign(audio_keys, formatted_aud)

        # If image was not assigned to a dedicated field, append to notes/back fallback idempotently
        if formatted_img and not img_assigned:
            clean_cand = raw_img
            if clean_cand.lower().startswith("<img"):
                m = re.search(r'src=["\']?([^"\' >]+)', clean_cand, re.IGNORECASE)
                clean_cand = m.group(1) if m else clean_cand
            clean_img_file = os.path.basename(clean_cand) if clean_cand else ""

            for fallback_key in ("notes", "note", "back"):
                if fallback_key in fields_lower:
                    real = fields_lower[fallback_key]
                    current = field_map.get(real, "")
                    already_has_image = (
                        (formatted_img and formatted_img in current)
                        or (clean_img_file and clean_img_file in current)
                    )
                    if not already_has_image:
                        field_map[real] = f"{current}<br><br>{formatted_img}" if current else formatted_img
                    break

        # Ensure at least the first model field is populated
        if model_fields and model_fields[0] not in field_map:
            field_map[model_fields[0]] = escaped_expr
        if len(model_fields) > 1 and model_fields[1] not in field_map and formatted_meaning:
            field_map[model_fields[1]] = formatted_meaning

        return field_map

    def add_note(
        self,
        deck_name: str,
        card_data: dict[str, Any],
        tags: list[str] | None = None,
        model_name: str | None = None,
    ) -> int:
        """
        Add a note to AnkiConnect in the specified deck.
        Creates deck if missing, resolves note model (or uses specified model), maps fields, and creates note.
        Returns the new note ID.
        """
        clean_deck = self.create_deck(deck_name)

        if model_name and model_name.strip():
            chosen_model = model_name.strip()
            model_fields = self.get_model_field_names(chosen_model)
        else:
            chosen_model, model_fields = self.resolve_note_model()

        mapped_fields = self.map_card_to_fields(card_data, model_fields)

        note_payload = {
            "deckName": clean_deck,
            "modelName": chosen_model,
            "fields": mapped_fields,
            "options": {
                "allowDuplicate": False,
                "duplicateScope": "deck",
            },
            "tags": tags or [],
        }

        note_id = self._invoke("addNote", note=note_payload)
        if not note_id or not isinstance(note_id, int):
            raise AnkiActionError(f"AnkiConnect returned invalid note id: {note_id}")
        return int(note_id)

    def get_model_names(self) -> list[str]:
        """Return all Anki note type (model) names."""
        result = self._invoke("modelNames")
        return list(result) if isinstance(result, list) else []

    def create_model(
        self,
        model_name: str,
        in_order_fields: list[str],
        css: str,
        card_templates: list[dict[str, str]],
    ) -> dict[str, Any]:
        """Create a new Anki note type via AnkiConnect createModel."""
        return self._invoke(
            "createModel",
            modelName=model_name,
            inOrderFields=in_order_fields,
            css=css,
            cardTemplates=card_templates,
        )

    def update_model_templates(
        self,
        model_name: str,
        templates: dict[str, dict[str, str]],
    ) -> None:
        """Update Front/Back HTML templates for an existing Anki note type."""
        self._invoke(
            "updateModelTemplates",
            model={
                "name": model_name,
                "templates": templates,
            },
        )

    def update_model_styling(self, model_name: str, css: str) -> None:
        """Update CSS styling for an existing Anki note type."""
        self._invoke(
            "updateModelStyling",
            model={
                "name": model_name,
                "css": css,
            },
        )

    def ensure_kiroku_model(
        self,
        model_name: str,
        fields: list[str],
        css: str,
        front_html: str,
        back_html: str,
        card_name: str = "Kiroku Card",
    ) -> str:
        """Create the Kiroku model if missing, or update its templates & styling."""
        existing = self.get_model_names()
        if model_name not in existing:
            self.create_model(
                model_name=model_name,
                in_order_fields=fields,
                css=css,
                card_templates=[{"Name": card_name, "Front": front_html, "Back": back_html}],
            )
            return "created"
        current_fields = set(self.get_model_field_names(model_name))
        for field_name in fields:
            if field_name not in current_fields:
                self._invoke("modelFieldAdd", modelName=model_name, fieldName=field_name)
                current_fields.add(field_name)
        self.update_model_templates(
            model_name=model_name,
            templates={card_name: {"Front": front_html, "Back": back_html}},
        )
        self.update_model_styling(model_name=model_name, css=css)
        return "updated"
