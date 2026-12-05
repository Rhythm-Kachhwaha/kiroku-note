"""Service orchestrating Japanese term capture, enrichment, and SQLite persistence."""
from __future__ import annotations

from dataclasses import asdict, is_dataclass
import logging
import os
from pathlib import Path
import re
from typing import Any

logger = logging.getLogger(__name__)

from app.repositories.card_repository import CardDraft, CardRecord, CardRepository
from app.schemas import (
    AnkiDecksResponse,
    AnkiModelsResponse,
    AnkiStatusResponse,
    CaptureResponse,
    CardDetailResponse,
    CardListResponse,
    CardStatsResponse,
    CardSummary,
    DeleteCardResponse,
    DictionaryEntry,
    KanjiEntry,
    SaveCardRequest,
    SaveCardResponse,
    SyncAllResponse,
    SyncCardResponse,
    VerbMetadataSchema,
)
from app.services.anki_connect import AnkiConnectService, AnkiConnectionError, AnkiError
from app.services.media_storage import MediaStorageService
from app.services.operational_diagnostics import record_operational_failure
from app.services.yomitan import YomitanError, YomitanService


def synthesize_default_meaning(entries: list[DictionaryEntry], kanji_entries: list[Any] | None = None) -> str:
    """
    Synthesize an intelligent, multi-sense default meaning for the card editor.
    Takes senses from the primary dictionary entry (or top dictionary if none marked primary).
    Formats polysemous words cleanly as numbered lines:
      1. movie, film
      2. motion picture
    Single-sense words are formatted cleanly without line numbers:
      movie, film
    Falls back to kanji meanings for isolated single-character kanji when term senses are empty/sparse.
    """
    if not entries:
        if kanji_entries:
            for k in kanji_entries:
                meanings = k.meanings if hasattr(k, "meanings") else (k.get("meanings") if isinstance(k, dict) else [])
                if meanings:
                    return ", ".join(meanings)
        return ""

    # Find the primary entry with non-empty glosses, or the first entry with non-empty glosses
    target_entry = next(
        (e for e in entries if e.is_primary and any(any(g.strip() for g in s.glosses) for s in e.senses)),
        next((e for e in entries if any(any(g.strip() for g in s.glosses) for s in e.senses)), None),
    )

    if not target_entry:
        if kanji_entries:
            for k in kanji_entries:
                meanings = k.meanings if hasattr(k, "meanings") else (k.get("meanings") if isinstance(k, dict) else [])
                if meanings:
                    return ", ".join(meanings)
        return ""

    valid_senses: list[list[str]] = []
    seen_gloss_sets: list[set[str]] = []
    for sense in target_entry.senses:
        clean_glosses = []
        for g in sense.glosses:
            if not g:
                continue
            s = g.strip() if isinstance(g, str) else str(g).strip()
            if s and not re.match(r"^<.*object at 0x[0-9a-fA-F]+>$", s) and s != "[object Object]":
                clean_glosses.append(s)
        if clean_glosses:
            gloss_set = {g.lower() for g in clean_glosses}
            if gloss_set not in seen_gloss_sets:
                seen_gloss_sets.append(gloss_set)
                valid_senses.append(clean_glosses)

    if not valid_senses:
        if kanji_entries:
            for k in kanji_entries:
                meanings = k.meanings if hasattr(k, "meanings") else (k.get("meanings") if isinstance(k, dict) else [])
                if meanings:
                    return ", ".join(meanings)
        return ""

    if len(valid_senses) == 1:
        return ", ".join(valid_senses[0])

    lines: list[str] = []
    for idx, glosses in enumerate(valid_senses, 1):
        lines.append(f"{idx}. {', '.join(glosses)}")

    return "\n".join(lines)


def synthesize_default_example(entries: list[DictionaryEntry]) -> tuple[str, str]:
    """
    Synthesize the default example sentence and translation for the card editor.
    Prefers examples from the primary dictionary, falling back to any available example.
    """
    if not entries:
        return ("", "")

    # Look in primary entry first, then any entry
    ordered_entries = sorted(entries, key=lambda e: not e.is_primary)
    for entry in ordered_entries:
        for sense in entry.senses:
            for example in sense.examples:
                if example.japanese and example.japanese.strip():
                    return (example.japanese.strip(), (example.translation or "").strip())

    return ("", "")


def _strip_transient_dictionary_data(entries: list[Any]) -> list[dict[str, Any]]:
    """Enforce Data Lifetime Guardrail: Strip transient raw AST/tags before SQLite persistence."""
    cleaned = []
    for item in entries:
        if isinstance(item, dict):
            clean_item = dict(item)
            clean_item.pop("raw_content", None)
            clean_item.pop("raw_tags", None)
            cleaned.append(clean_item)
        elif hasattr(item, "model_dump"):
            clean_item = item.model_dump()
            clean_item.pop("raw_content", None)
            clean_item.pop("raw_tags", None)
            cleaned.append(clean_item)
        elif is_dataclass(item):
            clean_item = asdict(item)
            clean_item.pop("raw_content", None)
            clean_item.pop("raw_tags", None)
            cleaned.append(clean_item)
        else:
            cleaned.append(item)
    return cleaned


class CardService:
    """Orchestrates capture identification, enrichment, duplicate prevention, and persistence."""

    def __init__(
        self,
        yomitan_service: YomitanService | None = None,
        card_repository: CardRepository | None = None,
        anki_service: AnkiConnectService | None = None,
    ):
        self.yomitan = yomitan_service or YomitanService()
        self.repository = card_repository or CardRepository()
        self.anki = anki_service or AnkiConnectService()

    def _resolve_target_deck(self, deck_name: str | None) -> str:
        """Resolve empty or 'Default' deck_name from stored universal learner preferences if configured."""
        clean = (deck_name or "").strip()
        if clean and clean != "Default":
            return clean
        try:
            from app.config import load_stored_llm_config
            stored = load_stored_llm_config() or {}
            prefs = stored.get("learner_preferences") or {}
            configured = str(prefs.get("anki_deck") or stored.get("anki_deck") or "").strip()
            if configured:
                return configured
        except Exception:
            pass
        return clean or "Default"

    def capture_term(self, text: str, deck_name: str = "Default") -> CaptureResponse:
        """
        Create or load a Card Draft without persisting a new card:
        Capture text -> Yomitan identify -> Yomitan enrich -> Extract fields -> Check SQLite -> Card Draft
        """
        deck_name = self._resolve_target_deck(deck_name)
        # Step 1: Identify via Yomitan
        term = self.yomitan.identify(text)

        # Step 2: Enrich via Yomitan
        enriched = self.yomitan.enrich(term)

        # Step 3: Extract structured entries, kanji entries, and examples
        serialized_entries: list[dict[str, Any]] = [asdict(entry) for entry in enriched.entries]
        serialized_kanji: list[dict[str, Any]] = [asdict(k) for k in enriched.kanji_entries]
        default_meaning = synthesize_default_meaning(enriched.entries, enriched.kanji_entries)
        default_example_sentence, default_example_translation = synthesize_default_example(enriched.entries)
        verb_meta = enriched.verb_metadata.to_dict() if getattr(enriched, "verb_metadata", None) else None

        # Step 4: Check if already exists in SQLite
        existing = self.repository.find_by_identity(enriched.expression, enriched.reading, deck_name)
        if existing:
            entries_data = existing.entries if existing.entries else serialized_entries
            kanji_data = existing.kanji_entries if existing.kanji_entries else serialized_kanji
            return CaptureResponse(
                id=existing.id,
                expression=existing.expression,
                reading=existing.reading,
                meaning=existing.meaning or default_meaning,
                hint=existing.hint,
                example_sentence=existing.example_sentence or default_example_sentence,
                example_translation=existing.example_translation or default_example_translation,
                image=existing.image,
                audio=existing.audio,
                tags=existing.tags,
                notes=existing.notes,
                source_text=existing.source_text or enriched.source_text,
                deinflected_text=existing.deinflected_text or enriched.deinflected_text,
                jlpt_level=enriched.jlpt_level,
                verb_metadata=verb_meta,
                entries=entries_data,
                kanji_entries=kanji_data,
                dictionary_error=enriched.dictionary_error,
                deck_name=existing.deck_name,
                model_name=existing.model_name,
                status="already_saved",
                sync_status=existing.sync_status,
                anki_note_id=existing.anki_note_id,
                is_duplicate=True,
                is_new=False,
                is_updated=False,
                created_at=existing.created_at,
                updated_at=existing.updated_at,
            )

        # Return non-persisted card draft
        return CaptureResponse(
            id=None,
            expression=enriched.expression,
            reading=enriched.reading,
            meaning=default_meaning,
            hint="",
            example_sentence=default_example_sentence,
            example_translation=default_example_translation,
            image="",
            audio="",
            tags="",
            notes="",
            source_text=enriched.source_text,
            deinflected_text=enriched.deinflected_text,
            jlpt_level=enriched.jlpt_level,
            verb_metadata=verb_meta,
            entries=serialized_entries,
            kanji_entries=serialized_kanji,
            dictionary_error=enriched.dictionary_error,
            deck_name=deck_name,
            model_name="",
            status="draft",
            sync_status="pending",
            anki_note_id=None,
            is_duplicate=False,
            is_new=False,
            is_updated=False,
            created_at=None,
            updated_at=None,
        )

    def save_card(self, request: SaveCardRequest) -> SaveCardResponse:
        """
        Validate and save or update a card in SQLite:
        1. Validate the card.
        2. Check duplicate identity.
        3. Persist / update or return duplicate state.
        """
        storage = MediaStorageService()
        image_val = request.image or ""
        if image_val and "/api/media/" in image_val:
            image_val = image_val.split("/api/media/")[-1]
        raw_image = request.image_data or (image_val if image_val.startswith("data:image/") else None)
        if raw_image and (raw_image.startswith("data:") or (not raw_image.startswith("http://") and not raw_image.startswith("https://") and not raw_image.startswith("kiroku_img_") and not raw_image.startswith("ankiminer_img_"))):
            try:
                image_val = storage.save_media(raw_image, media_type="image")
            except Exception as err:
                logger.warning("Failed to save image media during card save: %s", err)
        elif image_val.startswith("http://") or image_val.startswith("https://"):
            try:
                from app.services.irasutoya_service import IrasutoyaService
                image_val = IrasutoyaService().ensure_local_image(image_val, media_dir=storage.media_dir)
            except Exception as err:
                logger.warning("Failed to cache remote image URL during card save: %s", err)

        if (
            not image_val
            and not request.image_data
            and request.id is None
            and not getattr(request, "skip_auto_image", False)
            and request.card_kind != "grammar"
        ):
            from app.services.irasutoya_service import IrasutoyaService, is_anime_source
            if not is_anime_source(getattr(request, "source_type", ""), getattr(request, "source_url", "")):
                ira = IrasutoyaService()
                for candidate_term in (request.deinflected_text, request.expression):
                    if not candidate_term:
                        continue
                    try:
                        hit = ira.lookup_and_cache(candidate_term, media_dir=storage.media_dir)
                        if hit:
                            image_val = hit["filename"]
                            break
                    except Exception as err:
                        logger.warning("Failed to auto-fetch Irasutoya image for %s: %s", candidate_term, err)

        audio_val = request.audio or ""
        if audio_val and "/api/media/" in audio_val:
            audio_val = audio_val.split("/api/media/")[-1]
        raw_audio = request.audio_data or (audio_val if audio_val.startswith("data:audio/") else None)
        if raw_audio and (raw_audio.startswith("data:") or (not raw_audio.startswith("http://") and not raw_audio.startswith("https://") and not raw_audio.startswith("kiroku_audio_") and not raw_audio.startswith("ankiminer_audio_"))):
            try:
                audio_val = storage.save_media(raw_audio, media_type="audio", preferred_ext="wav")
            except Exception as err:
                logger.warning("Failed to save audio media during card save: %s", err)

        resolved_deck = self._resolve_target_deck(request.deck_name)
        draft = CardDraft(
            expression=request.expression,
            reading=request.reading,
            meaning=request.meaning,
            hint=request.hint,
            example_sentence=request.example_sentence,
            example_translation=request.example_translation,
            image=image_val,
            audio=audio_val,
            tags=request.tags,
            notes=request.notes,
            source_text=request.source_text,
            deinflected_text=request.deinflected_text,
            source_type=getattr(request, "source_type", "") or "",
            source_url=getattr(request, "source_url", "") or "",
            deck_name=resolved_deck,
            model_name=request.model_name,
            entries=_strip_transient_dictionary_data(request.entries),
            kanji_entries=request.kanji_entries,
            card_settings=request.card_settings,
            jlpt_level=request.jlpt_level,
            verb_metadata=request.verb_metadata,
            card_kind=request.card_kind if request.card_kind in ("vocab", "grammar") else "vocab",
            status="saved",
            id=request.id,
        )

        record, is_new, is_duplicate, is_updated = self.repository.save_or_update(draft)
        status = "already_saved" if is_duplicate else "saved"
        if is_new and draft.card_kind == "grammar" and isinstance(draft.card_settings, dict):
            pattern_key = str(draft.card_settings.get("pattern_key") or draft.expression)
            try:
                from app.services.grammar_tracker import GrammarTrackerService
                GrammarTrackerService(self.repository._db_path).record_encounter(
                    pattern_key=pattern_key,
                    display=str(draft.card_settings.get("pattern_display") or draft.expression),
                    sentence=draft.example_sentence or draft.source_text,
                    source=draft.source_type or "card",
                    level=draft.jlpt_level,
                    card_id=record.id,
                )
            except Exception:
                logger.exception("Failed to record grammar card encounter")

        return SaveCardResponse(
            id=record.id,
            expression=record.expression,
            reading=record.reading,
            meaning=record.meaning,
            hint=record.hint,
            example_sentence=record.example_sentence,
            example_translation=record.example_translation,
            image=record.image,
            audio=record.audio,
            tags=record.tags,
            notes=record.notes,
            source_text=record.source_text,
            deinflected_text=record.deinflected_text,
            source_type=record.source_type,
            source_url=record.source_url,
            deck_name=record.deck_name,
            model_name=record.model_name,
            status=status,
            sync_status=record.sync_status,
            anki_note_id=record.anki_note_id,
            sync_error=record.sync_error,
            synced_at=record.synced_at,
            is_duplicate=is_duplicate,
            is_new=is_new,
            is_updated=is_updated,
            created_at=record.created_at,
            updated_at=record.updated_at,
            entries=record.entries,
            kanji_entries=record.kanji_entries,
            card_settings=record.card_settings,
            verb_metadata=VerbMetadataSchema(**record.verb_metadata.to_dict()) if record.verb_metadata else None,
            card_kind=record.card_kind,
        )

    def capture_and_save(self, text: str, deck_name: str = "Default") -> CaptureResponse:
        """
        Legacy vertical slice:
        Capture text -> Yomitan identify -> Yomitan enrich -> Card Draft -> Duplicate Check -> SQLite -> Response
        """
        deck_name = self._resolve_target_deck(deck_name)
        # Step 1: Identify via Yomitan
        term = self.yomitan.identify(text)

        # Step 2: Enrich via Yomitan
        enriched = self.yomitan.enrich(term)

        # Step 3: Extract structured entries, kanji entries, and examples
        serialized_entries: list[dict[str, Any]] = [asdict(entry) for entry in enriched.entries]
        serialized_kanji: list[dict[str, Any]] = [asdict(k) for k in enriched.kanji_entries]
        serialized_examples: list[dict[str, Any]] = [
            asdict(example)
            for entry in enriched.entries
            for sense in entry.senses
            for example in sense.examples
        ]
        default_meaning = synthesize_default_meaning(enriched.entries, enriched.kanji_entries)
        default_example_sentence, default_example_translation = synthesize_default_example(enriched.entries)

        # Step 4: Construct card draft
        draft = CardDraft(
            expression=enriched.expression,
            reading=enriched.reading,
            meaning=default_meaning,
            example_sentence=default_example_sentence,
            example_translation=default_example_translation,
            source_text=enriched.source_text,
            deinflected_text=enriched.deinflected_text,
            deck_name=deck_name,
            entries=_strip_transient_dictionary_data(serialized_entries),
            examples=serialized_examples,
            kanji_entries=serialized_kanji,
            status="saved",
        )

        # Step 5: Duplicate check & SQLite persistence
        card_record, is_new, is_duplicate, is_updated = self.repository.save_or_update(draft)

        status = "saved" if is_new else "already_saved"
        entries_data = card_record.entries if card_record.entries else serialized_entries
        kanji_data = card_record.kanji_entries if card_record.kanji_entries else serialized_kanji

        verb_meta = enriched.verb_metadata.to_dict() if getattr(enriched, "verb_metadata", None) else None

        return CaptureResponse(
            id=card_record.id,
            expression=card_record.expression,
            reading=card_record.reading,
            meaning=card_record.meaning,
            hint=card_record.hint,
            example_sentence=card_record.example_sentence,
            example_translation=card_record.example_translation,
            image=card_record.image,
            audio=card_record.audio,
            tags=card_record.tags,
            notes=card_record.notes,
            source_text=card_record.source_text,
            deinflected_text=card_record.deinflected_text,
            jlpt_level=enriched.jlpt_level,
            verb_metadata=verb_meta,
            entries=entries_data,
            kanji_entries=kanji_data,
            dictionary_error=enriched.dictionary_error,
            deck_name=card_record.deck_name,
            model_name=card_record.model_name,
            status=status,
            sync_status=card_record.sync_status,
            anki_note_id=card_record.anki_note_id,
            is_duplicate=is_duplicate,
            is_new=is_new,
            is_updated=is_updated,
            created_at=card_record.created_at,
            updated_at=card_record.updated_at,
        )

    def _sync_card_media(self, card: CardRecord) -> tuple[str, str]:
        """Upload image and audio files to Anki collection if present."""
        storage = MediaStorageService()
        clean_image_file = ""
        if card.image:
            clean_img = os.path.basename(re.sub(r'<img\s+[^>]*src=["\']([^"\']+)["\']', r'\1', card.image, flags=re.IGNORECASE).strip())
            img_bytes = storage.get_media_bytes(clean_img)
            if not img_bytes and card.image.startswith("data:image/"):
                try:
                    clean_img = storage.save_media(card.image, media_type="image")
                    img_bytes = storage.get_media_bytes(clean_img)
                except Exception as err:
                    logger.warning("Failed to save raw data URL image: %s", err)
            elif not img_bytes and (card.image.startswith("http://") or card.image.startswith("https://")):
                try:
                    from app.services.irasutoya_service import IrasutoyaService
                    clean_img = IrasutoyaService().ensure_local_image(card.image, media_dir=storage.media_dir)
                    img_bytes = storage.get_media_bytes(clean_img)
                except Exception as err:
                    logger.warning("Failed to cache remote image URL for Anki: %s", err)
            if img_bytes:
                clean_image_file = clean_img
                try:
                    self.anki.store_media_file(filename=clean_img, data_bytes=img_bytes)
                except Exception as err:
                    logger.warning("Failed to store image in Anki: %s", err)
            elif clean_img:
                clean_image_file = clean_img

        clean_audio_file = ""
        if card.audio:
            clean_aud = os.path.basename(re.sub(r'\[sound:([^\]]+)\]', r'\1', card.audio, flags=re.IGNORECASE).strip())
            aud_bytes = storage.get_media_bytes(clean_aud)
            if not aud_bytes and card.audio.startswith("data:audio/"):
                try:
                    clean_aud = storage.save_media(card.audio, media_type="audio")
                    aud_bytes = storage.get_media_bytes(clean_aud)
                except Exception as err:
                    logger.warning("Failed to save raw data URL audio: %s", err)
            if aud_bytes:
                clean_audio_file = clean_aud
                try:
                    self.anki.store_media_file(filename=clean_aud, data_bytes=aud_bytes)
                except Exception as err:
                    logger.warning("Failed to store audio in Anki: %s", err)
            elif clean_aud:
                clean_audio_file = clean_aud

        return clean_image_file, clean_audio_file

    def _build_card_data(self, card: CardRecord, clean_image_file: str = "", clean_audio_file: str = "") -> dict[str, Any]:
        """Build dictionary for note fields formatting."""
        card_jlpt = None
        if card.entries:
            for entry in card.entries:
                e_tags = entry.get("tags") if isinstance(entry, dict) else getattr(entry, "tags", [])
                for tag in e_tags or []:
                    t = str(tag).strip()
                    if m := re.match(r"^jlpt-n([1-5])$", t, re.IGNORECASE):
                        card_jlpt = f"N{m.group(1)}"
                        break
                    if m := re.match(r"^n([1-5])$", t, re.IGNORECASE):
                        card_jlpt = f"N{m.group(1)}"
                        break
                if card_jlpt:
                    break
        if not card_jlpt and card.expression:
            try:
                from app.services.jlpt_reference import JlptReferenceService
                card_jlpt = JlptReferenceService().lookup_word(card.expression)
            except Exception as exc:
                record_operational_failure("cards.jlpt_lookup", exc, level=logging.DEBUG)

        kanji_entries = card.kanji_entries or []
        if not kanji_entries and card.expression:
            has_kanji = any(
                "\u4e00" <= ch <= "\u9fff"
                or "\u3400" <= ch <= "\u4dbf"
                or "\uf900" <= ch <= "\ufaff"
                for ch in card.expression
            )
            if has_kanji:
                try:
                    looked_up = self.yomitan.lookup_kanji(card.expression, allow_fallback=True)
                    if looked_up:
                        kanji_entries = [
                            k.to_dict() if hasattr(k, "to_dict") else asdict(k)
                            for k in looked_up
                        ]
                        if getattr(card, "id", None):
                            try:
                                self.repository.update_kanji_entries(card.id, kanji_entries)
                            except Exception as repo_err:
                                logger.debug("Failed saving lazy kanji entries for card %s: %s", card.id, repo_err)
                except Exception as err:
                    logger.debug("Lazy kanji lookup failed on sync for '%s': %s", card.expression, err)

        example_sentence = card.example_sentence
        example_translation = card.example_translation
        examples = card.examples
        card_verb_meta = card.verb_metadata
        card_word_type = ""
        if (not card.entries or (not example_sentence and not examples)) and card.expression and hasattr(self.yomitan, "identify") and hasattr(self.yomitan, "enrich"):
            try:
                term = self.yomitan.identify(card.expression)
                enriched = self.yomitan.enrich(term)
                if enriched:
                    if not card_jlpt and getattr(enriched, "expression", None):
                        try:
                            from app.services.jlpt_reference import JlptReferenceService
                            card_jlpt = JlptReferenceService().lookup_word(enriched.expression)
                        except Exception as exc:
                            record_operational_failure("cards.jlpt_lookup", exc, level=logging.DEBUG)
                    if not card_verb_meta and getattr(enriched, "verb_metadata", None):
                        card_verb_meta = enriched.verb_metadata
                    if getattr(enriched, "entries", None):
                        from app.services.anki_connect import _extract_word_type
                        card_word_type = _extract_word_type({}, enriched.entries, card_verb_meta)
                    if not example_sentence and not examples and getattr(enriched, "examples", None):
                        examples = enriched.examples
                        first_ex = examples[0] if isinstance(examples, list) and examples else None
                        if isinstance(first_ex, dict):
                            example_sentence = str(first_ex.get("japanese") or first_ex.get("ja") or first_ex.get("sentence") or "").strip()
                            example_translation = str(first_ex.get("english") or first_ex.get("en") or first_ex.get("translation") or "").strip()
            except Exception as ex_err:
                logger.debug("Lazy example lookup failed on sync for '%s': %s", card.expression, ex_err)

        if not card_jlpt and card.deck_name:
            if dm := re.search(r"\b(N[1-5])\b", card.deck_name, re.IGNORECASE):
                card_jlpt = dm.group(1).upper()

        example_reading_auto: str | None = None
        if example_sentence and any("\u4e00" <= ch <= "\u9fff" or "\u3400" <= ch <= "\u4dbf" for ch in example_sentence):
            has_bracket_reading = False
            if isinstance(examples, list):
                for eg in examples:
                    if isinstance(eg, dict) and eg.get("reading") and "[" in str(eg.get("reading")):
                        has_bracket_reading = True
                        break
            if not has_bracket_reading:
                try:
                    from app.services.tokenizers.sudachi import get_sudachi_tokenizer
                    toks = get_sudachi_tokenizer().tokenize(example_sentence)
                    buf: list[str] = []
                    for tok in toks:
                        surf = getattr(tok, "surface", "") or ""
                        rd_kata = getattr(tok, "reading", "") or ""
                        if surf and rd_kata and any("\u4e00" <= ch <= "\u9fff" or "\u3400" <= ch <= "\u4dbf" for ch in surf):
                            rd_hira = "".join(
                                chr(ord(c) - 0x60) if "\u30a1" <= c <= "\u30f6" else c
                                for c in rd_kata
                            )
                            if rd_hira and rd_hira != surf:
                                buf.append(f"{surf}[{rd_hira}]")
                            else:
                                buf.append(surf)
                        else:
                            buf.append(surf)
                    joined = "".join(buf)
                    if "[" in joined:
                        example_reading_auto = joined
                except Exception as tok_err:
                    logger.debug("Sudachi example furigana generation skipped: %s", tok_err)

        return {
            "expression": card.expression,
            "reading": card.reading,
            "meaning": card.meaning,
            "hint": card.hint,
            "example_sentence": example_sentence,
            "example_reading": example_reading_auto,
            "example_translation": example_translation,
            "image": clean_image_file or card.image,
            "audio": clean_audio_file or card.audio,
            "tags": card.tags,
            "notes": card.notes,
            "entries": card.entries,
            "examples": examples,
            "kanji_entries": kanji_entries,
            "verb_metadata": card_verb_meta,
            "word_type": card_word_type,
            "card_settings": card.card_settings,
            "jlpt_level": card_jlpt,
            "card_kind": card.card_kind,
        }

    def sync_card(self, card_id: int, force: bool = False) -> SyncCardResponse:
        """
        Synchronize one locally saved card to AnkiConnect.
        Invariants:
        - SQLite remains authoritative; local card is never deleted or rolled back on failure.
        - Check Anki connectivity before changing status; offline Anki never corrupts synced cards.
        - Safe retry/resync: if force=True and note exists, updates note fields and media without duplicates.
        - Syncs deck name if note resides in a different deck in Anki (prevents duplicate to Default).
        """
        card = self.repository.get_by_id(card_id)
        if not card:
            raise ValueError(f"Card with ID {card_id} does not exist.")

        # Handle already-synced note verification and force re-sync
        if (card.sync_status == "synced" or force) and card.anki_note_id:
            note_matches = False
            try:
                note_matches = self.anki.note_matches_card(
                    note_id=card.anki_note_id,
                    expression=card.expression,
                    reading=card.reading,
                    deck_name=card.deck_name,
                )
            except AnkiConnectionError as err:
                logger.warning("Could not reach Anki to revalidate note %s for card %s: %s", card.anki_note_id, card.id, err)
                if card.sync_status == "synced" and not force:
                    # Offline Anki: preserve existing synced status without corrupting DB
                    return SyncCardResponse(
                        id=card.id,
                        sync_status="synced",
                        anki_note_id=card.anki_note_id,
                        deck_name=card.deck_name,
                        model_name=card.model_name or None,
                        synced_at=card.synced_at,
                        expression=card.expression,
                        card_kind=card.card_kind,
                        error=f"Cannot connect to AnkiConnect: {err}",
                    )
                self.repository.mark_failed(card_id, f"Cannot connect to AnkiConnect: {err}")
                return SyncCardResponse(
                    id=card.id,
                    sync_status="failed",
                    anki_note_id=card.anki_note_id,
                    deck_name=card.deck_name,
                    model_name=card.model_name or None,
                    error=f"Cannot connect to AnkiConnect: {err}",
                    synced_at=card.synced_at,
                    expression=card.expression,
                    card_kind=card.card_kind,
                )
            except Exception as err:
                logger.warning("Could not validate note %s for card %s: %s", card.anki_note_id, card.id, err)
                note_matches = False

            if note_matches:
                try:
                    anki_deck = self.anki.get_note_deck(card.anki_note_id)
                    if isinstance(anki_deck, str) and anki_deck.strip() and anki_deck.strip() != card.deck_name:
                        self.repository.update_card_deck(card.id, anki_deck.strip())
                        card = self.repository.get_by_id(card_id) or card
                except Exception as deck_err:
                    logger.debug("Could not verify note deck in Anki: %s", deck_err)

                if not force and card.sync_status == "synced":
                    return SyncCardResponse(
                        id=card.id,
                        sync_status="synced",
                        anki_note_id=card.anki_note_id,
                        deck_name=card.deck_name,
                        model_name=card.model_name or None,
                        synced_at=card.synced_at,
                        expression=card.expression,
                        card_kind=card.card_kind,
                    )

                # Force re-sync or re-synchronizing validated existing note:
                # Update fields and media in Anki
                try:
                    clean_image_file, clean_audio_file = self._sync_card_media(card)
                    card_data = self._build_card_data(card, clean_image_file, clean_audio_file)
                    note_infos = self.anki._invoke("notesInfo", notes=[int(card.anki_note_id)])
                    existing_model = note_infos[0].get("modelName") if note_infos and isinstance(note_infos, list) and isinstance(note_infos[0], dict) else None
                    explicit_model = card.model_name.strip() if card.model_name and card.model_name.strip() else existing_model
                    model_name, model_fields = self.anki.resolve_note_model(explicit_model)
                    mapped_fields = self.anki.map_card_to_fields(card_data, model_fields)
                    self.anki.update_note_fields(card.anki_note_id, mapped_fields)
                    tags_list = [t.strip() for t in card.tags.split(",") if t.strip()] if card.tags else []
                    if hasattr(self.anki, "set_note_tags"):
                        self.anki.set_note_tags(card.anki_note_id, tags_list)
                    updated = self.repository.mark_synced(card_id, card.anki_note_id)
                    self._record_synced_word_state(card)
                    return SyncCardResponse(
                        id=card.id,
                        sync_status="synced",
                        anki_note_id=card.anki_note_id,
                        deck_name=card.deck_name,
                        model_name=model_name,
                        synced_at=updated.synced_at if updated else None,
                        expression=card.expression,
                        card_kind=card.card_kind,
                    )
                except Exception as err:
                    logger.warning("Failed updating note fields for %s: %s", card.id, err)
            elif card.sync_status == "synced":
                self.repository.mark_failed(card_id, "Existing Anki note validation failed; retrying sync.")

        # Transition to syncing in SQLite
        self.repository.mark_syncing(card_id)

        try:
            target_deck = self._resolve_target_deck(card.deck_name)
            # 1. Duplicate check in Anki: first in target deck, then in any deck
            existing_note_id = self.anki.find_existing_note(
                deck_name=target_deck,
                expression=card.expression,
                reading=card.reading,
            )
            if existing_note_id is None and card.deck_name:
                existing_note_id = self.anki.find_existing_note(
                    deck_name="",
                    expression=card.expression,
                    reading=card.reading,
                )

            if existing_note_id is not None:
                try:
                    found_deck = self.anki.get_note_deck(existing_note_id)
                    if isinstance(found_deck, str) and found_deck.strip() and found_deck.strip() != card.deck_name:
                        self.repository.update_card_deck(card.id, found_deck.strip())
                        card = self.repository.get_by_id(card_id) or card
                except Exception as deck_err:
                    logger.debug("Could not verify note deck in Anki: %s", deck_err)

                if force:
                    try:
                        clean_image_file, clean_audio_file = self._sync_card_media(card)
                        card_data = self._build_card_data(card, clean_image_file, clean_audio_file)
                        note_infos = self.anki._invoke("notesInfo", notes=[int(existing_note_id)])
                        existing_model = note_infos[0].get("modelName") if note_infos and isinstance(note_infos, list) and isinstance(note_infos[0], dict) else None
                        explicit_model = card.model_name.strip() if card.model_name and card.model_name.strip() else existing_model
                        model_name, model_fields = self.anki.resolve_note_model(explicit_model)
                        mapped_fields = self.anki.map_card_to_fields(card_data, model_fields)
                        self.anki.update_note_fields(existing_note_id, mapped_fields)
                        tags_list = [t.strip() for t in card.tags.split(",") if t.strip()] if card.tags else []
                        if hasattr(self.anki, "set_note_tags"):
                            self.anki.set_note_tags(existing_note_id, tags_list)
                    except Exception as err:
                        logger.warning("Failed updating fields for existing note %s: %s", existing_note_id, err)

                updated = self.repository.mark_synced(card_id, existing_note_id)
                self._record_synced_word_state(card)
                return SyncCardResponse(
                    id=card.id,
                    sync_status="synced",
                    anki_note_id=existing_note_id,
                    deck_name=card.deck_name,
                    model_name=card.model_name or None,
                    synced_at=updated.synced_at if updated else None,
                    expression=card.expression,
                    card_kind=card.card_kind,
                )

            # 2. Upload media files to Anki collection if present
            clean_image_file, clean_audio_file = self._sync_card_media(card)

            # 3. Add note to Anki
            card_data = self._build_card_data(card, clean_image_file, clean_audio_file)
            tags_list = [t.strip() for t in card.tags.split(",") if t.strip()] if card.tags else []
            explicit_model = card.model_name.strip() if card.model_name and card.model_name.strip() else None

            new_note_id = self.anki.add_note(
                deck_name=target_deck,
                card_data=card_data,
                tags=tags_list,
                model_name=explicit_model,
            )

            updated = self.repository.mark_synced(card_id, new_note_id)
            self._record_synced_word_state(card)

            # Persist resolved anki_card_id to card_fsrs for instant subsequent review syncing
            try:
                card_ids = self.anki.find_cards(f"nid:{new_note_id}")
                if card_ids and isinstance(card_ids, list):
                    from app.repositories.review_repository import ReviewRepository
                    ReviewRepository(self.repository.db_path).update_card_fsrs(
                        card_id, {"anki_card_id": int(card_ids[0])}
                    )
            except Exception as cid_err:
                logger.debug("Notice resolving anki_card_id for note %s: %s", new_note_id, cid_err)

            return SyncCardResponse(
                id=card.id,
                sync_status="synced",
                anki_note_id=new_note_id,
                deck_name=card.deck_name,
                model_name=explicit_model,
                synced_at=updated.synced_at if updated else None,
                expression=card.expression,
                card_kind=card.card_kind,
            )

        except Exception as error:
            error_message = str(error)
            # If Anki rejected creation because a duplicate note exists, recover by linking
            if "duplicate" in error_message.lower():
                try:
                    existing_nid = self.anki.find_existing_note(
                        card.deck_name, card.expression, card.reading
                    )
                    if existing_nid:
                        updated = self.repository.mark_synced(card_id, existing_nid)
                        self._record_synced_word_state(card)
                        try:
                            card_ids = self.anki.find_cards(f"nid:{existing_nid}")
                            if card_ids and isinstance(card_ids, list):
                                from app.repositories.review_repository import ReviewRepository
                                ReviewRepository(self.repository.db_path).update_card_fsrs(
                                    card_id, {"anki_card_id": int(card_ids[0])}
                                )
                        except Exception:
                            pass
                        return SyncCardResponse(
                            id=card.id,
                            sync_status="synced",
                            anki_note_id=existing_nid,
                            deck_name=card.deck_name,
                            model_name=explicit_model,
                            synced_at=updated.synced_at if updated else None,
                            expression=card.expression,
                            card_kind=card.card_kind,
                        )
                except Exception as rec_err:
                    logger.debug("Duplicate recovery lookup failed: %s", rec_err)

            self.repository.mark_failed(card_id, error_message)
            return SyncCardResponse(
                id=card.id,
                sync_status="failed",
                anki_note_id=card.anki_note_id,
                deck_name=card.deck_name,
                model_name=card.model_name or None,
                error=error_message,
                synced_at=card.synced_at,
                expression=card.expression,
                card_kind=card.card_kind,
            )

    def sync_all(self, deck_name: str | None = None) -> SyncAllResponse:
        """
        Synchronize all eligible locally saved cards (pending / retryable failed) to AnkiConnect.
        Invariants:
        - Checks Anki reachability before processing.
        - Fetches eligible local cards from SQLite (sync_status IN ('pending', 'failed')).
        - Syncs cards sequentially using the existing sync_card() service logic.
        - Preserves individual card failure diagnostics without blocking the entire batch.
        - Skips already-synced cards and prevents duplicate Anki note creation.
        """
        connected, error_msg = self.anki.is_connected()
        if not connected:
            return SyncAllResponse(
                total_eligible=0,
                synced_count=0,
                failed_count=0,
                results=[],
                error=f"Cannot connect to AnkiConnect: {error_msg or 'Connection refused'}",
            )

        candidate_cards = self.repository.get_recoverable_cards(deck_name=deck_name)
        eligible_cards: list[CardRecord] = []
        for card in candidate_cards:
            if card.sync_status != "synced" or not card.anki_note_id:
                eligible_cards.append(card)
                continue

            try:
                note_matches = self.anki.note_matches_card(
                    note_id=card.anki_note_id,
                    expression=card.expression,
                    reading=card.reading,
                    deck_name=card.deck_name,
                )
            except AnkiConnectionError as err:
                logger.warning("Could not reach Anki to revalidate synced note %s: %s", card.anki_note_id, err)
                continue
            except Exception as err:
                logger.warning("Could not revalidate synced note %s for card %s: %s", card.anki_note_id, card.id, err)
                note_matches = False

            if not note_matches:
                self.repository.mark_failed(card.id, "Existing Anki note validation failed; retrying sync.")
                refreshed = self.repository.get_by_id(card.id)
                if refreshed:
                    eligible_cards.append(refreshed)
        if not eligible_cards:
            return SyncAllResponse(
                total_eligible=0,
                synced_count=0,
                failed_count=0,
                results=[],
            )

        results: list[SyncCardResponse] = []
        synced_count = 0
        failed_count = 0

        for card in eligible_cards:
            try:
                res = self.sync_card(card.id)
                results.append(res)
                if res.sync_status == "synced":
                    synced_count += 1
                else:
                    failed_count += 1
            except Exception as err:
                logger.warning("Unexpected error syncing card %s during sync_all: %s", card.id, err)
                results.append(
                    SyncCardResponse(
                        id=card.id,
                        sync_status="failed",
                        anki_note_id=card.anki_note_id,
                        deck_name=card.deck_name,
                        model_name=card.model_name or None,
                        error=str(err),
                        synced_at=card.synced_at,
                        expression=card.expression,
                        card_kind=card.card_kind,
                    )
                )
                failed_count += 1

        return SyncAllResponse(
            total_eligible=len(eligible_cards),
            synced_count=synced_count,
            failed_count=failed_count,
            results=results,
        )

    def get_anki_status(self) -> AnkiStatusResponse:
        """Check AnkiConnect reachability and version."""
        connected, error_msg = self.anki.is_connected()
        endpoint_url = getattr(self.anki, "endpoint_url", "http://127.0.0.1:8765")
        if not connected:
            return AnkiStatusResponse(connected=False, error=error_msg, endpoint_url=endpoint_url)
        try:
            version = self.anki.get_version()
            return AnkiStatusResponse(connected=True, version=version, endpoint_url=endpoint_url)
        except Exception as error:
            return AnkiStatusResponse(connected=False, error=str(error), endpoint_url=endpoint_url)

    def get_anki_decks(self) -> AnkiDecksResponse:
        """Retrieve live deck list from AnkiConnect when online, or saved decks fallback when offline."""
        from app.services.card_normalizer import is_same_deck
        try:
            anki_decks = self.anki.list_decks()
            return AnkiDecksResponse(decks=list(anki_decks), connected=True)
        except Exception:
            saved_decks = self.repository.get_saved_decks()
            fallback = []
            for d in saved_decks:
                if not any(is_same_deck(d, existing) for existing in fallback):
                    fallback.append(d)
            if not any(d.lower() == "default" for d in fallback):
                fallback = ["Default"] + fallback
            return AnkiDecksResponse(decks=fallback, connected=False)

    def get_anki_models(self) -> AnkiModelsResponse:
        """Retrieve model/note-type list from AnkiConnect or fallback to ['Basic']."""
        try:
            models = self.anki.get_model_names()
            if not models:
                models = ["Basic"]
            return AnkiModelsResponse(models=models, connected=True)
        except Exception:
            return AnkiModelsResponse(models=["Basic"], connected=False)

    def get_model_capabilities(self, model_name: str | None = None) -> dict[str, Any]:
        """Query model capabilities for image, audio, and sentence support."""
        try:
            caps = self.anki.get_model_capabilities(model_name=model_name)
            return {"connected": True, **caps}
        except Exception as error:
            return {
                "connected": False,
                "model_name": model_name or "Basic",
                "fields": ["Front", "Back"],
                "supports_image": False,
                "supports_audio": False,
                "supports_sentence": False,
                "error": str(error),
            }

    def list_cards(
        self,
        search: str | None = None,
        deck_name: str | None = None,
        sync_status: str | None = None,
        jlpt_level: str | None = None,
        source_type: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> CardListResponse:
        """List and search cards from local SQLite persistence."""
        records = self.repository.list_cards(
            search=search,
            deck_name=deck_name,
            sync_status=sync_status,
            jlpt_level=jlpt_level,
            source_type=source_type,
            limit=limit,
            offset=offset,
        )
        total = self.repository.count_cards(
            search=search,
            deck_name=deck_name,
            sync_status=sync_status,
            jlpt_level=jlpt_level,
            source_type=source_type,
        )
        if sync_status and sync_status.strip().lower() == "synced":
            synced_total = total
        elif sync_status and sync_status.strip().lower() in ("pending", "failed"):
            synced_total = 0
        else:
            synced_total = self.repository.count_cards(
                search=search,
                deck_name=deck_name,
                sync_status="synced",
                jlpt_level=jlpt_level,
                source_type=source_type,
            )
        cards = [
            CardSummary(
                id=r.id,
                expression=r.expression,
                reading=r.reading,
                meaning=r.meaning,
                deck_name=r.deck_name,
                model_name=r.model_name,
                sync_status=r.sync_status,
                anki_note_id=r.anki_note_id,
                sync_error=r.sync_error,
                created_at=r.created_at,
                updated_at=r.updated_at,
                source_type=r.source_type,
                source_url=r.source_url,
                jlpt_level=r.jlpt_level,
                card_kind=r.card_kind,
            )
            for r in records
        ]
        return CardListResponse(
            cards=cards,
            total=total,
            limit=limit,
            offset=offset,
            synced_total=synced_total,
        )

    def get_card(self, card_id: int) -> CardDetailResponse | None:
        """Retrieve full details of a saved card by ID."""
        record = self.repository.get_by_id(card_id)
        if not record:
            return None
        return CardDetailResponse(
            id=record.id,
            expression=record.expression,
            reading=record.reading,
            meaning=record.meaning,
            hint=record.hint,
            example_sentence=record.example_sentence,
            example_translation=record.example_translation,
            image=record.image,
            audio=record.audio,
            tags=record.tags,
            notes=record.notes,
            source_text=record.source_text,
            deinflected_text=record.deinflected_text,
            source_type=record.source_type,
            source_url=record.source_url,
            deck_name=record.deck_name,
            model_name=record.model_name,
            status=record.status,
            sync_status=record.sync_status,
            anki_note_id=record.anki_note_id,
            sync_error=record.sync_error,
            synced_at=record.synced_at,
            created_at=record.created_at,
            updated_at=record.updated_at,
            entries=record.entries,
            kanji_entries=record.kanji_entries,
            jlpt_level=record.jlpt_level,
            verb_metadata=VerbMetadataSchema(**record.verb_metadata.to_dict()) if record.verb_metadata else None,
            card_settings=record.card_settings,
            card_kind=record.card_kind,
        )

    def clear_card_image(self, card_id: int) -> bool:
        """Clear the image field on a saved card."""
        return self.repository.clear_image(card_id)

    def delete_card(self, card_id: int) -> bool:
        """Delete a saved card from SQLite. Does not touch Anki notes."""
        return self.repository.delete(card_id)

    def delete_many_cards(self, ids: list[int | str]) -> tuple[int, list[int]]:
        """Delete multiple cards by IDs from SQLite. Returns (deleted_count, valid_ids)."""
        valid_ids = [int(i) for i in ids if str(i).isdigit() or (isinstance(i, int) and not isinstance(i, bool))]
        count = self.repository.delete_many(valid_ids)
        return count, valid_ids

    def sync_many_cards(self, ids: list[int | str]) -> SyncAllResponse:
        """
        Synchronize specified cards to AnkiConnect.
        Invariants:
        - Checks Anki reachability before processing.
        - Synchronizes cards sequentially using sync_card() logic.
        - Preserves individual card failure diagnostics without stopping the batch.
        """
        valid_ids = [int(i) for i in ids if str(i).isdigit() or (isinstance(i, int) and not isinstance(i, bool))]
        if not valid_ids:
            return SyncAllResponse(
                total_eligible=0,
                synced_count=0,
                failed_count=0,
                results=[],
            )

        connected, error_msg = self.anki.is_connected()
        if not connected:
            return SyncAllResponse(
                total_eligible=len(valid_ids),
                synced_count=0,
                failed_count=len(valid_ids),
                results=[],
                error=f"Cannot connect to AnkiConnect: {error_msg or 'Connection refused'}",
            )

        cards = self.repository.get_many(valid_ids)
        card_map = {c.id: c for c in cards}
        results: list[SyncCardResponse] = []
        synced_count = 0
        failed_count = 0

        for card_id in valid_ids:
            if card_id not in card_map:
                results.append(
                    SyncCardResponse(
                        id=card_id,
                        sync_status="failed",
                        error=f"Card with ID {card_id} does not exist.",
                    )
                )
                failed_count += 1
                continue

            try:
                res = self.sync_card(card_id)
                results.append(res)
                if res.sync_status == "synced":
                    synced_count += 1
                else:
                    failed_count += 1
            except Exception as err:
                logger.warning("Unexpected error syncing card %s during bulk sync: %s", card_id, err)
                card = card_map[card_id]
                results.append(
                    SyncCardResponse(
                        id=card_id,
                        sync_status="failed",
                        anki_note_id=card.anki_note_id,
                        deck_name=card.deck_name,
                        model_name=card.model_name or None,
                        error=str(err),
                        synced_at=card.synced_at,
                        expression=card.expression,
                        card_kind=card.card_kind,
                    )
                )
                failed_count += 1

        return SyncAllResponse(
            total_eligible=len(valid_ids),
            synced_count=synced_count,
            failed_count=failed_count,
            results=results,
        )

    def update_deck_many(self, ids: list[int | str], deck_name: str) -> tuple[int, list[int]]:
        """Update target deck for multiple cards."""
        valid_ids = [int(i) for i in ids if str(i).isdigit() or (isinstance(i, int) and not isinstance(i, bool))]
        count = self.repository.update_deck_many(valid_ids, deck_name)
        return count, valid_ids

    def get_saved_decks(self) -> list[str]:
        """Retrieve distinct deck names from saved cards."""
        return self.repository.get_saved_decks()

    def get_stats(self) -> CardStatsResponse:
        """Retrieve aggregated mining and library statistics."""
        data = self.repository.get_stats()
        return CardStatsResponse(**data)

    def _get_repository_db_path(self) -> Path | str | None:
        raw = getattr(self.repository, "_db_path", None)
        if raw is None:
            raw = getattr(self.repository, "db_path", None)
        return raw if isinstance(raw, (Path, str)) else None

    def _record_synced_word_state(self, card) -> None:
        """Best-effort promotion of a newly synced card into word_states."""
        try:
            if getattr(card, "card_kind", "vocab") == "grammar":
                return
            expression = (getattr(card, "expression", "") or "").strip()
            if not expression:
                return
            reading = (getattr(card, "reading", "") or "").strip()
            raw_db_attr = getattr(self.repository, "_db_path", getattr(self.repository, "db_path", None))
            if raw_db_attr is not None and not isinstance(raw_db_attr, (Path, str)):
                return
            from app.services.word_state_service import WordStateService

            service = WordStateService(db_path=self._get_repository_db_path())
            existing = service.get_word_state(reading=reading, expression=expression)
            if existing and existing.state in {"known", "ignored", "blacklisted"}:
                return
            resolved_seq, resolved_read, resolved_expr = service._resolve_identity(
                expression=expression,
                reading=reading,
                sequence_id=existing.sequence_id if existing else None,
            )
            service.repository.upsert_word_state(
                sequence_id=resolved_seq,
                reading=resolved_read,
                expression=resolved_expr,
                state="learning",
                anki_status="active",
            )
        except Exception:
            logger.debug("Best-effort word_state update failed for synced card", exc_info=True)

    def sync_word_states_from_anki(
        self,
        *,
        deck_name: str | None = None,
        known_min_interval: int | None = None,
        max_lapses: int | None = None,
        reconcile_deleted: bool | None = None,
    ) -> dict[str, Any]:
        """Hydrate word_states from AnkiConnect card review metrics."""
        from app.services.word_state_service import WordStateService

        service = WordStateService(db_path=self._get_repository_db_path())
        return service.sync_from_anki(
            anki_service=self.anki,
            deck_name=deck_name,
            known_min_interval=known_min_interval,
            max_lapses=max_lapses,
            reconcile_deleted=reconcile_deleted,
        )
