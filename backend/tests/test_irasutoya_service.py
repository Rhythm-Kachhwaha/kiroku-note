"""Unit and integration tests for local Irasutoya auto-image lookup and card save integration."""
from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app
from app.services.irasutoya_service import IrasutoyaService, is_anime_source


def _write_sample_index(path: Path) -> Path:
    entries = [
        {"title": "猫の日の女の子のイラスト", "url": "https://example.com/cat_day.png"},
        {"title": "猫のイラスト", "url": "https://example.com/cat.png"},
        {"title": "黄色いりんごのイラスト", "url": "https://example.com/yellow_apple.png"},
        {"title": "りんごのイラスト", "url": "https://example.com/apple.png"},
    ]
    path.write_text(json.dumps(entries, ensure_ascii=False), encoding="utf-8")
    return path


def test_lookup_prefers_shortest_prefix_match(tmp_path: Path) -> None:
    index_path = _write_sample_index(tmp_path / "index.json")
    service = IrasutoyaService(index_path=index_path)

    hit = service.lookup("りんご")
    assert hit is not None
    assert hit["title"] == "りんごのイラスト"
    assert hit["url"] == "https://example.com/apple.png"

    cat_hit = service.lookup("猫")
    assert cat_hit is not None
    assert cat_hit["title"] == "猫のイラスト"


def test_lookup_returns_none_when_no_title_match(tmp_path: Path) -> None:
    index_path = _write_sample_index(tmp_path / "index.json")
    service = IrasutoyaService(index_path=index_path)

    assert service.lookup("存在しない言葉xyz") is None
    assert service.lookup("") is None


def test_is_anime_source_detection() -> None:
    assert is_anime_source("anime", "") is True
    assert is_anime_source("video", "https://youtube.com/watch?v=123") is True
    assert is_anime_source("manga", "") is False
    assert is_anime_source("text", "https://example.com/article") is False
    assert is_anime_source("", "") is False


def test_lookup_endpoint_and_clear_image(tmp_path: Path, monkeypatch) -> None:
    index_path = _write_sample_index(tmp_path / "index.json")
    media_dir = tmp_path / "media"
    media_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("KIROKU_MEDIA_DIR", str(media_dir))

    # Pre-seed cached file for apple.png so no network call is needed
    import hashlib
    digest = hashlib.sha1(b"https://example.com/apple.png").hexdigest()[:12]
    cached_file = media_dir / f"irasutoya_{digest}.png"
    cached_file.write_bytes(b"\x89PNG\r\n\x1a\n")

    with patch("app.services.irasutoya_service._DEFAULT_INDEX_PATH", index_path):
        client = TestClient(app)
        resp = client.get("/api/irasutoya/lookup", params={"term": "りんご"})
        assert resp.status_code == 200
        body = resp.json()
        assert body["found"] is True
        assert body["title"] == "りんごのイラスト"
        assert body["filename"] == cached_file.name
        assert body["media_url"] == f"/api/media/{cached_file.name}"

        miss = client.get("/api/irasutoya/lookup", params={"term": "存在しない言葉xyz"})
        assert miss.status_code == 200
        assert miss.json()["found"] is False


def test_kiroku_note_model_maps_irasutoya_image() -> None:
    from app.services.anki_connect import AnkiConnectService
    from app.services.anki_template_service import KIROKU_FIELDS

    anki = AnkiConnectService()
    with patch.object(anki, "get_model_names", return_value=["Basic", "Kiroku"]), \
         patch.object(anki, "get_model_field_names", return_value=list(KIROKU_FIELDS)):
        model_name, model_fields = anki.resolve_note_model()

    assert model_name == "Kiroku"
    assert model_fields == list(KIROKU_FIELDS)

    mapped = anki.map_card_to_fields(
        {
            "expression": "りんご",
            "reading": "りんご",
            "meaning": "apple",
            "image": "irasutoya_abc123def456.png",
            "jlpt_level": "N5",
            "entries": [{"parts_of_speech": ["noun"]}],
            "kanji_entries": [{
                "character": "頭",
                "dictionary": "KANJIDIC",
                "onyomi": ["トウ"],
                "kunyomi": ["あたま"],
                "meanings": ["head"],
                "stats": {"strokes": 16, "grade": 2, "jlpt": "N3", "freq": 433},
            }],
        },
        model_fields,
    )
    assert mapped["Image"] == '<img src="irasutoya_abc123def456.png">'
    assert mapped["WordType"] == "Noun"
    assert mapped["JLPT"] == "N5"
    assert "16 strokes" not in mapped["KanjiBreakdown"]
    assert "Grade 2" not in mapped["KanjiBreakdown"]
    assert "<svg" not in mapped["KanjiBreakdown"]
    assert "頭" in mapped["KanjiBreakdown"]


def test_ensure_local_image_rejects_bad_scheme_and_non_image(tmp_path: Path) -> None:
    import pytest
    service = IrasutoyaService(index_path=tmp_path / "index.json")

    with pytest.raises(ValueError, match="Unsupported image URL scheme"):
        service.ensure_local_image("file:///etc/passwd", media_dir=tmp_path)

    class _FakeResp:
        headers = {"Content-Type": "text/html; charset=utf-8"}
        def read(self, _n=-1):
            return b"<html>blocked</html>"
        def __enter__(self):
            return self
        def __exit__(self, *args):
            return False

    with patch("urllib.request.urlopen", return_value=_FakeResp()):
        with pytest.raises(ValueError, match="Unexpected non-image Content-Type"):
            service.ensure_local_image("https://example.com/bad.png", media_dir=tmp_path)


def test_lookup_endpoint_handles_network_error_without_500(tmp_path: Path, monkeypatch) -> None:
    import urllib.error
    index_path = _write_sample_index(tmp_path / "index.json")
    monkeypatch.setenv("KIROKU_MEDIA_DIR", str(tmp_path / "media"))

    with patch("app.services.irasutoya_service._DEFAULT_INDEX_PATH", index_path), \
         patch("urllib.request.urlopen", side_effect=urllib.error.URLError("offline")):
        client = TestClient(app)
        resp = client.get("/api/irasutoya/lookup", params={"term": "りんご"})
        assert resp.status_code == 200
        assert resp.json()["found"] is False


def test_save_card_auto_image_and_clear_image_endpoint(tmp_path: Path, monkeypatch) -> None:
    import hashlib
    index_path = _write_sample_index(tmp_path / "index.json")
    media_dir = tmp_path / "media"
    media_dir.mkdir(parents=True, exist_ok=True)
    db_path = tmp_path / "test_cards.db"

    monkeypatch.setenv("KIROKU_MEDIA_DIR", str(media_dir))
    monkeypatch.setenv("ANKIMINER_DB_PATH", str(db_path))

    digest = hashlib.sha1(b"https://example.com/apple.png").hexdigest()[:12]
    cached_file = media_dir / f"irasutoya_{digest}.png"
    cached_file.write_bytes(b"\x89PNG\r\n\x1a\n")

    with patch("app.services.irasutoya_service._DEFAULT_INDEX_PATH", index_path):
        client = TestClient(app)

        # 1. New non-anime vocab card -> auto-attaches image
        res1 = client.post("/api/cards/save", json={
            "expression": "りんご",
            "reading": "りんご",
            "meaning": "apple",
            "source_type": "text",
        })
        assert res1.status_code == 200
        card_id = res1.json()["id"]
        assert res1.json()["image"] == cached_file.name

        # 2. Clear image endpoint (200) -> clears image
        clr = client.post(f"/api/cards/{card_id}/clear-image")
        assert clr.status_code == 200
        assert clr.json() == {"id": card_id, "cleared": True}
        assert client.get(f"/api/cards/{card_id}").json()["image"] == ""

        # 3. Clear image endpoint (404)
        clr_404 = client.post("/api/cards/999999/clear-image")
        assert clr_404.status_code == 404

        # 4. skip_auto_image=True -> leaves image empty
        res_skip = client.post("/api/cards/save", json={
            "expression": "猫",
            "reading": "ねこ",
            "meaning": "cat",
            "source_type": "text",
            "skip_auto_image": True,
        })
        assert res_skip.status_code == 200
        assert res_skip.json()["image"] == ""

        # 5. Anime source -> leaves image empty
        res_anime = client.post("/api/cards/save", json={
            "expression": "りんご2",
            "deinflected_text": "りんご",
            "meaning": "apple",
            "source_type": "anime",
        })
        assert res_anime.status_code == 200
        assert res_anime.json()["image"] == ""

        # 6. Grammar card -> leaves image empty
        res_grammar = client.post("/api/cards/save", json={
            "expression": "りんごだけ",
            "deinflected_text": "りんご",
            "meaning": "only apple",
            "source_type": "text",
            "card_kind": "grammar",
        })
        assert res_grammar.status_code == 200
        assert res_grammar.json()["image"] == ""
