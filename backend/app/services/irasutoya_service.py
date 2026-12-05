"""Local Irasutoya title-index lookup and media cache service."""
from __future__ import annotations

import hashlib
import json
import logging
import os
from pathlib import Path
import sys
import tempfile
import threading
from typing import Any
import urllib.parse
import urllib.request

from app.services.media_storage import get_media_dir

logger = logging.getLogger(__name__)

def _resolve_default_index_path() -> Path:
    """Resolve data/irasutoya/index.json across dev and PyInstaller frozen bundles."""
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        meipass_candidate = Path(sys._MEIPASS) / "data" / "irasutoya" / "index.json"
        if meipass_candidate.is_file():
            return meipass_candidate
    return Path(__file__).resolve().parent.parent.parent.parent / "data" / "irasutoya" / "index.json"


_DEFAULT_INDEX_PATH = _resolve_default_index_path()
_ANIME_SOURCE_MARKERS = (
    "anime",
    "video",
    "subtitle",
    "youtube",
    "netflix",
    "crunchyroll",
    "bilibili",
    "mpv",
    "asbplayer",
)

_INDEX_LOCK = threading.Lock()
_CACHED_INDEX: list[dict[str, str]] | None = None
_CACHED_INDEX_PATH: Path | None = None


def is_anime_source(source_type: str | None, source_url: str | None = None) -> bool:
    """Return True when the card comes from anime/video mining (which already captures a frame)."""
    combined = f"{source_type or ''} {source_url or ''}".lower()
    return any(marker in combined for marker in _ANIME_SOURCE_MARKERS)


class IrasutoyaService:
    """Fast local lookup against the pre-built Irasutoya title index."""

    def __init__(self, index_path: Path | str | None = None):
        self.index_path = Path(index_path) if index_path else _DEFAULT_INDEX_PATH

    def _load_index(self) -> list[dict[str, str]]:
        global _CACHED_INDEX, _CACHED_INDEX_PATH
        with _INDEX_LOCK:
            if _CACHED_INDEX is not None and _CACHED_INDEX_PATH == self.index_path:
                return _CACHED_INDEX
            if not self.index_path.is_file():
                return []
            with self.index_path.open("r", encoding="utf-8") as fh:
                raw: Any = json.load(fh)
            entries: list[dict[str, str]] = []
            if isinstance(raw, list):
                for item in raw:
                    if isinstance(item, dict):
                        title = str(item.get("title") or "").strip()
                        url = str(item.get("url") or "").strip()
                        if title and url:
                            entries.append({"title": title, "url": url})
            _CACHED_INDEX = entries
            _CACHED_INDEX_PATH = self.index_path
            return _CACHED_INDEX

    def lookup(self, term: str) -> dict[str, str] | None:
        """Find the best title match in the local Irasutoya index."""
        query = (term or "").strip()
        if not query:
            return None
        if len(query) <= 1 and all("\u3040" <= ch <= "\u30ff" for ch in query):
            return None

        entries = self._load_index()
        if not entries:
            return None

        prefix_matches: list[dict[str, str]] = []
        contains_matches: list[dict[str, str]] = []

        for entry in entries:
            title = entry["title"]
            if title.startswith(query):
                prefix_matches.append(entry)
            elif query in title:
                contains_matches.append(entry)

        if prefix_matches:
            return min(prefix_matches, key=lambda e: len(e["title"]))
        if contains_matches:
            return min(contains_matches, key=lambda e: len(e["title"]))
        return None

    def ensure_local_image(self, url: str, media_dir: Path | str | None = None) -> str:
        """Download and cache an Irasutoya image in media_dir; return the filename."""
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ValueError(f"Unsupported image URL scheme: {url}")

        target_dir = Path(media_dir) if media_dir else get_media_dir()
        target_dir.mkdir(parents=True, exist_ok=True)

        digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:12]
        lower_url = url.lower().split("?")[0]
        ext = "png"
        if lower_url.endswith(".jpg") or lower_url.endswith(".jpeg"):
            ext = "jpg"
        elif lower_url.endswith(".webp"):
            ext = "webp"
        elif lower_url.endswith(".gif"):
            ext = "gif"

        # Check if already cached under any common image extension
        for candidate_ext in (ext, "png", "jpg", "webp", "gif"):
            existing = target_dir / f"irasutoya_{digest}.{candidate_ext}"
            if existing.is_file() and existing.stat().st_size > 0:
                return existing.name

        max_bytes = 10 * 1024 * 1024
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=6) as resp:
            content_type = (resp.headers.get("Content-Type") or "").lower()
            if content_type and not content_type.split(";")[0].strip().startswith("image/"):
                raise ValueError(f"Unexpected non-image Content-Type: {content_type}")
            if "jpeg" in content_type or "jpg" in content_type:
                ext = "jpg"
            elif "webp" in content_type:
                ext = "webp"
            elif "gif" in content_type:
                ext = "gif"
            elif "png" in content_type:
                ext = "png"
            data = resp.read(max_bytes + 1)

        if not data:
            raise ValueError("Downloaded image payload was empty.")
        if len(data) > max_bytes:
            raise ValueError("Downloaded image exceeds 10 MB size limit.")

        filename = f"irasutoya_{digest}.{ext}"
        dest = target_dir / filename
        fd, tmp_path = tempfile.mkstemp(prefix=f".{filename}.", dir=str(target_dir))
        try:
            with os.fdopen(fd, "wb") as tmp_file:
                tmp_file.write(data)
            os.replace(tmp_path, dest)
        except Exception:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
            raise
        return filename

    def lookup_and_cache(self, term: str, media_dir: Path | str | None = None) -> dict[str, str] | None:
        """Look up term in index and ensure the matched image is cached locally."""
        hit = self.lookup(term)
        if not hit:
            return None
        filename = self.ensure_local_image(hit["url"], media_dir=media_dir)
        return {
            "title": hit["title"],
            "url": hit["url"],
            "filename": filename,
            "media_url": f"/api/media/{filename}",
        }
