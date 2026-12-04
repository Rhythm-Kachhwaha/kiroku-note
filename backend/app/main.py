import asyncio
import base64
import csv
import io
import json
import logging
import os
import re
import secrets
import time
from contextlib import asynccontextmanager

from typing import Any, Union

from fastapi import Body, FastAPI, Header, HTTPException, Query, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response

from app.config import APP_VERSION
from app.db.connection import db_session, init_db

logger = logging.getLogger(__name__)
from app.services.media_storage import MediaStorageService
from app.services.subtitle_annotator import get_tokenizer_status
from app.services.operational_diagnostics import record_operational_failure
from app.schemas import (
    AnkiDecksResponse,
    AnkiModelCapabilitiesResponse,
    AnkiModelsResponse,
    AnkiStatusResponse,
    BulkDeckUpdateRequest,
    BulkDeckUpdateResponse,
    BulkDeleteCardsRequest,
    BulkDeleteCardsResponse,
    BulkSyncCardsRequest,
    CaptureRequest,
    CaptureResponse,
    CardDetailResponse,
    CardListResponse,
    CardStatsResponse,
    CardSummary,
    DeckStat,
    DeleteCardResponse,
    HealthResponse,
    LLMConfigResponse,
    MiningTimeframeStats,
    SyncRatioStats,
    LLMConfigUpdateRequest,
    LLMRequest,
    LLMResponse,
    LLMSecretDeleteResponse,
    LLMSecretSaveRequest,
    LLMSecretSaveResponse,
    LLMStatusResponse,
    LLMTestRequest,
    LLMTestResponse,
    OcrDetectRequest,
    OcrDetectResponse,
    OcrRecognizeRequest,
    OcrRecognizeResponse,
    OcrRecognizeBatchRequest,
    OcrRecognizeBatchResponse,
    OcrStatusResponse,
    SaveCardRequest,
    SaveCardResponse,
    SyncAllResponse,
    SyncCardResponse,
    YomitanDictionariesResponse,
    LearnerSettingsResponse,
    LearnerSettingsUpdateRequest,
    VocabCoverageResponse,
    VocabCoverageLevelItem,
    VocabGapsResponse,
    VocabGapItem,
    KanjiSeenResponse,
    DailyWordResponse,
    CreateCustomCompoundRequest,
)
from app.config import (
    APP_VERSION,
    get_allowed_origin_regex,
    get_allowed_host_regex,
    get_allowed_extension_ids,
    get_extension_origin_policy,
    is_legacy_extension_origin_rollback_enabled,
    get_llm_api_key,
    get_llm_jlpt_level,
    get_llm_key_name,
    get_llm_model,
    get_llm_ollama_url,
    get_llm_provider,
    is_llm_configured,
    load_stored_llm_config,
    resolve_default_llm_model,
    resolve_llm_timeout,
    save_stored_llm_config,
    VALID_JLPT_LEVELS,
    get_learner_jlpt_level,
    is_within_learner_level,
    normalize_jlpt_level,
)
from app.services.card_service import CardService
from app.services.ocr_service import (
    OcrError,
    OcrResponseError,
    OcrService,
    OcrTimeoutError,
    OcrUnavailableError,
)
from app.services.jlpt_reference import JlptReferenceService
from app.services.llm_service import (
    LLMAPIError,
    LLMConnectionError,
    LLMError,
    LLMNotConfiguredError,
    LLMResponseError,
    LLMTimeoutError,
    get_llm_service,
)
from app.services.yomitan import (
    YomitanError,
    YomitanService,
    get_dictionary_service,
    reset_dictionary_service,
)
from app.api.study.auth import get_study_api_token

# Debug mode: set KIROKU_DEBUG=1 to enable /docs, /redoc, and hot-reload.
# Off by default so production/distributed builds do not expose developer APIs.
_debug = os.getenv("KIROKU_DEBUG", "").strip().lower() in ("1", "true", "yes")

ALLOWED_ORIGIN_REGEX = get_allowed_origin_regex()
ALLOWED_ORIGIN_PATTERN = re.compile(ALLOWED_ORIGIN_REGEX)
ALLOWED_HOST_PATTERN = re.compile(get_allowed_host_regex(), re.IGNORECASE)

from app.services.ocr_process_manager import OcrProcessManager


log = logging.getLogger("kiroku_backend")
if is_legacy_extension_origin_rollback_enabled():
    log.warning("Legacy broad extension-origin rollback is active; configure extension IDs and remove this override.")
CLOUD_AUTO_POLL_INTERVAL_SECONDS = 150.0


def _setup_cloud_queue_path() -> None:
    """Ensure kiroku_cloud_queue directory is on sys.path for both dev and frozen environments."""
    import sys
    from pathlib import Path

    if getattr(sys, "frozen", False):
        candidates = [
            Path(getattr(sys, "_MEIPASS", "")) / "kiroku_cloud_queue",
            Path(sys.executable).resolve().parent / "_internal" / "kiroku_cloud_queue",
            Path(sys.executable).resolve().parent / "kiroku_cloud_queue",
        ]
        for c in candidates:
            if c.exists() and str(c) not in sys.path:
                sys.path.insert(0, str(c))
    else:
        project_root = Path(__file__).resolve().parent.parent.parent
        cloud_queue_dir = project_root / "kiroku_cloud_queue"
        if str(cloud_queue_dir) not in sys.path and cloud_queue_dir.exists():
            sys.path.insert(0, str(cloud_queue_dir))


async def _execute_cloud_poll_cycle() -> dict[str, Any]:
    """
    Execute one cycle of cloud sync:
    1. Drain pending vocabulary cards from cloud queue to local SQLite without pushing to Anki.
    2. If Anki is open, sync real study statistics and mirror cards/reviews to the cloud.
    All steps gracefully skip when Anki is closed or cloud queue is unconfigured.
    """
    summary: dict[str, Any] = {
        "status": "ok",
        "fetched": 0,
        "processed": 0,
        "duplicates": 0,
        "failed": 0,
        "skipped_offline": False,
        "anki_stats_synced": False,
        "anki_mirror_status": "skipped",
        "message": "Sync cycle completed.",
    }
    _setup_cloud_queue_path()
    try:
        from worker import process_batch, sync_anki_stats_to_cloud
        from anki_mirror import sync_anki_mirror
        from queue_adapter import CloudQueueNotConfiguredError, QueueError, get_queue_adapter
    except ImportError as e:
        log.debug("Cloud queue modules not importable: %s", e)
        summary.update(status="error", message=f"Cloud queue module unavailable: {e}")
        return summary

    try:
        adapter = get_queue_adapter()
    except CloudQueueNotConfiguredError as exc:
        summary.update(status="not_configured", message=str(exc))
        return summary
    except Exception as exc:
        log.debug("Cloud queue adapter not configured or failed to initialize: %s", exc)
        summary.update(status="error", message=str(exc))
        return summary

    # Step 1: Pull and drain pending cards to local SQLite
    try:
        batch_res = await process_batch(adapter=adapter, auto_sync=False)
        summary.update(
            fetched=batch_res.total_fetched,
            processed=batch_res.processed,
            duplicates=batch_res.duplicates,
            failed=batch_res.failed,
            skipped_offline=batch_res.skipped_offline,
        )
        if batch_res.processed > 0:
            log.info("Cloud auto-poll imported %d card(s) to local database.", batch_res.processed)
    except CloudQueueNotConfiguredError:
        log.debug("Cloud queue not configured; skipping auto-poll.")
        summary.update(status="not_configured", message="Cloud queue is not configured.")
        return summary
    except QueueError as q_err:
        log.warning("Cloud queue auto-poll error: %s", q_err)
        summary.update(status="error", message=f"Cloud queue error: {q_err}")
    except Exception as exc:
        log.debug("Cloud auto-poll exception: %s", exc)
        summary.update(status="error", message=f"Cloud queue sync failed: {exc}")

    # Step 2: Sync Anki stats to cloud (gracefully skips if Anki is closed)
    try:
        summary["anki_stats_synced"] = await sync_anki_stats_to_cloud(adapter=adapter, sync_mirror=False)
    except Exception as exc:
        log.debug("Background Anki stats sync skipped or failed: %s", exc)

    # Step 3: Mirror Anki cards and status (leeches, lapses, state, new cards) to cloud
    try:
        mirror_res = await sync_anki_mirror(adapter, full=False)
        summary["anki_mirror_status"] = mirror_res.status
        if mirror_res.status == "ok":
            log.info(
                "Anki mirror sync: seen=%d, changed=%d, pushed=%d, daily=%d",
                mirror_res.cards_seen,
                mirror_res.cards_changed,
                mirror_res.cards_pushed,
                mirror_res.daily_rows_pushed,
            )
        elif mirror_res.status == "offline":
            log.debug("Anki is offline; skipping card mirror sync.")
        else:
            log.debug("Anki mirror sync status: %s (%s)", mirror_res.status, mirror_res.message)
    except Exception as exc:
        summary["anki_mirror_status"] = "error"
        log.debug("Background Anki card mirror sync skipped or failed: %s", exc)

    if summary["status"] == "ok":
        if summary["processed"]:
            summary["message"] = f"Imported {summary['processed']} new card(s) from cloud queue."
        elif summary["anki_mirror_status"] == "offline":
            summary["message"] = "No new cloud cards; Anki is offline."
        else:
            summary["message"] = "Sync complete; cloud queue is up to date."
    return summary


ANKI_FSRS_AUTO_FLUSH_INTERVAL_SECONDS = 15.0


def _flush_pending_anki_reviews_once() -> dict[str, Any]:
    """
    Lightweight local-first check for unsynced Kiroku FSRS reviews.
    If nothing is pending in SQLite, returns immediately with zero network calls.
    If reviews are pending and Anki is reachable, flushes them via AnkiConnect answerCards.
    """
    from app.repositories.review_repository import ReviewRepository
    from app.services.anki_fsrs_sync import AnkiFSRSSyncService

    repo = ReviewRepository()
    if not repo.has_pending_anki_reviews():
        return {"status": "idle", "flushed_count": 0}

    sync_service = AnkiFSRSSyncService(review_repo=repo)
    res = sync_service.flush_pending_reviews()
    if res.get("flushed_count", 0) > 0:
        log.info(
            "Auto-flushed %d pending Kiroku FSRS review(s) to Anki (remaining=%d).",
            res.get("flushed_count", 0),
            res.get("remaining_count", 0),
        )
    return res


async def _anki_fsrs_auto_flush_task(
    interval_seconds: float = ANKI_FSRS_AUTO_FLUSH_INTERVAL_SECONDS,
) -> None:
    """
    Background watcher that pushes offline-queued Kiroku FSRS reviews to Anki
    automatically as soon as Anki is opened.
    """
    try:
        await asyncio.sleep(3.0)
        while True:
            try:
                await asyncio.to_thread(_flush_pending_anki_reviews_once)
            except Exception as exc:
                log.debug("Anki FSRS auto-flush cycle skipped: %s", exc)
            await asyncio.sleep(interval_seconds)
    except asyncio.CancelledError:
        log.debug("Anki FSRS auto-flush background task cancelled.")


async def _cloud_auto_poll_task(interval_seconds: float = CLOUD_AUTO_POLL_INTERVAL_SECONDS) -> None:
    """
    Background worker loop:
    Waits 5 seconds after startup for backend socket binding, then performs an initial poll.
    Thereafter, polls every interval_seconds (default 2.5 minutes / 150s) until cancelled.
    """
    try:
        await asyncio.sleep(5.0)
        await _execute_cloud_poll_cycle()
        while True:
            await asyncio.sleep(interval_seconds)
            await _execute_cloud_poll_cycle()
    except asyncio.CancelledError:
        log.debug("Cloud auto-poll background task cancelled.")


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    try:
        from app.repositories.card_repository import CardRepository
        CardRepository().heal_validation_failed_cards()
    except Exception as e:
        log.warning("Startup card healing notice: %s", e)
    # Initialize study database forward-only migrations
    try:
        from app.study.connection import get_study_db_manager
        from app.study.migrations.runner import run_migrations
        study_mgr = get_study_db_manager()
        study_conn = study_mgr.get_connection()
        try:
            run_migrations(study_conn)
        finally:
            study_mgr._close_one(study_conn)
    except Exception as exc:
        logging.getLogger("kiroku.study").warning("Study database startup check: %s", exc)
    try:
        from app.study.ingestion.staged_import import StagedPdfImportService
        StagedPdfImportService().cleanup_expired()
    except Exception as exc:
        log.warning("Startup PDF cleanup notice: %s", exc)

    # Pre-warm Sudachi dictionary so first /api/tokenize or /api/subtitle/annotate has no cold-load delay
    try:
        get_tokenizer_status()
    except Exception as exc:
        log.warning("Startup Sudachi pre-warm notice: %s", exc)

    # On Kiroku backend startup: if OCR addon is installed, trigger one non-blocking start attempt
    pm = OcrProcessManager.get_instance()
    if pm.is_installed():
        pm.start(wait_for_health=False)

    # Start background cloud queue, stats, and card mirror sync every 2.5 minutes.
    poll_task = asyncio.create_task(
        _cloud_auto_poll_task(interval_seconds=CLOUD_AUTO_POLL_INTERVAL_SECONDS)
    )
    # Start lightweight background Anki FSRS pending-review flusher every 15 seconds.
    anki_flush_task = asyncio.create_task(
        _anki_fsrs_auto_flush_task(interval_seconds=ANKI_FSRS_AUTO_FLUSH_INTERVAL_SECONDS)
    )

    yield

    # On Kiroku backend shutdown: clean up background tasks and child OCR subprocess
    anki_flush_task.cancel()
    poll_task.cancel()
    for bg_task in (anki_flush_task, poll_task):
        try:
            await bg_task
        except (asyncio.CancelledError, Exception):
            pass
    pm.stop()
    reset_dictionary_service()


app = FastAPI(
    title="Kiroku Note Local API",
    lifespan=lifespan,
    docs_url="/docs" if _debug else None,
    redoc_url="/redoc" if _debug else None,
)


def _bearer_token(request: Request) -> str | None:
    authorization = request.headers.get("authorization", "")
    scheme, _, token = authorization.partition(" ")
    return token.strip() if scheme.lower() == "bearer" and token.strip() else None


def _is_desktop_request(request: Request) -> bool:
    configured = get_study_api_token()
    token = _bearer_token(request)
    return bool(configured and token and secrets.compare_digest(token, configured))


@app.middleware("http")
async def validate_request_security(request: Request, call_next):
    # 1. Host header validation (prevent DNS rebinding)
    host = request.headers.get("host")
    if host and not ALLOWED_HOST_PATTERN.match(host):
        return JSONResponse(
            status_code=status.HTTP_403_FORBIDDEN,
            content={"detail": "Forbidden: Invalid Host header."},
        )

    # 2. State-changing methods Origin validation (prevent cross-site forged requests)
    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        origin = request.headers.get("origin")
        if origin and not ALLOWED_ORIGIN_PATTERN.match(origin):
            return JSONResponse(
                status_code=status.HTTP_403_FORBIDDEN,
                content={"detail": "Forbidden: Untrusted Origin."},
            )

    return await call_next(request)


app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=ALLOWED_ORIGIN_REGEX,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _require_desktop_control(request: Request) -> None:
    if not _is_desktop_request(request):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized: desktop control token is required.",
        )



from app.api.subtitle import subtitle_router
from app.api.grammar import grammar_router
from app.api.review_routes import review_router
from app.api.study import (
    study_router,
    StudyAPIError,
    study_api_error_handler,
    study_http_exception_handler,
    study_validation_error_handler,
)
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import (
    request_validation_exception_handler as default_val_handler,
    http_exception_handler as default_http_handler,
)
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.services.yomitan import YomitanService, YomitanError
from app.api.registry import discover_routers
from app.api.system import (
    clear_health_cache,
    _health_card,
    _health_ocr,
    _health_yomitan,
)
from app.api.capture import capture_term

app.include_router(subtitle_router)
app.include_router(grammar_router)
app.include_router(study_router)
app.include_router(review_router)
from app.api.anki_template_routes import router as anki_template_router
app.include_router(anki_template_router)

for _r in discover_routers():
    app.include_router(_r)

app.add_exception_handler(StudyAPIError, study_api_error_handler)


@app.exception_handler(RequestValidationError)
async def study_scoped_validation_handler(request: Request, exc: RequestValidationError):
    if request.url.path.startswith('/api/study/v1'):
        return await study_validation_error_handler(request, exc)
    return await default_val_handler(request, exc)


@app.exception_handler(StarletteHTTPException)
async def study_scoped_http_handler(request: Request, exc: StarletteHTTPException):
    if request.url.path.startswith('/api/study/v1'):
        return await study_http_exception_handler(request, exc)
    return await default_http_handler(request, exc)


from app.services.yomitan import YomitanError

@app.exception_handler(YomitanError)
async def yomitan_error_handler(request: Request, exc: YomitanError):
    return JSONResponse(
        status_code=503,
        content={"error": "YomitanServiceUnavailable", "message": str(exc) or "Yomitan dictionary service unavailable"}
    )


_background_tasks: set[asyncio.Task[Any]] = set()


@app.post("/api/cloud/poll")
async def trigger_cloud_poll() -> dict[str, Any]:
    """Manually trigger a cloud poll cycle to pull cards and sync Anki stats & mirror."""
    task = asyncio.create_task(_execute_cloud_poll_cycle())
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)
    return {"status": "ok", "message": "Cloud sync initiated"}


@app.post("/api/cards/save", response_model=SaveCardResponse)
@app.post("/api/card/save", response_model=SaveCardResponse)
def save_card(request: SaveCardRequest) -> SaveCardResponse:
    service = CardService()
    return service.save_card(request)


@app.get("/api/yomitan/dictionaries", response_model=YomitanDictionariesResponse)
def get_available_yomitan_dictionaries() -> YomitanDictionariesResponse:
    service = get_dictionary_service()
    dicts = service.discover_available_dictionaries()
    return YomitanDictionariesResponse(available_dictionaries=dicts)


@app.get("/api/dictionary/search-english")
def search_dictionary_english(
    query: str = Query(default="", max_length=100),
    limit: int = Query(default=20, ge=1, le=50),
):
    jlpt_service = JlptReferenceService()
    entries = jlpt_service.search_english(query=query, limit=limit)
    return {"entries": entries, "count": len(entries)}


@app.get("/api/anki/status", response_model=AnkiStatusResponse)
def get_anki_status() -> AnkiStatusResponse:
    service = CardService()
    return service.get_anki_status()


@app.get("/api/anki/decks", response_model=AnkiDecksResponse)
def get_anki_decks() -> AnkiDecksResponse:
    service = CardService()
    return service.get_anki_decks()


@app.get("/api/anki/models", response_model=AnkiModelsResponse)
def get_anki_models() -> AnkiModelsResponse:
    service = CardService()
    return service.get_anki_models()


@app.get("/api/anki/model-capabilities", response_model=AnkiModelCapabilitiesResponse)
def get_anki_model_capabilities(model_name: str | None = None) -> AnkiModelCapabilitiesResponse:
    service = CardService()
    caps = service.get_model_capabilities(model_name=model_name)
    return AnkiModelCapabilitiesResponse(**caps)


@app.post("/api/cards/{card_id}/sync", response_model=SyncCardResponse)
def sync_card(card_id: int, force: bool = False) -> SyncCardResponse:
    service = CardService()
    try:
        return service.sync_card(card_id, force=force)
    except ValueError as error:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(error)) from error


@app.post("/api/cards/sync-all", response_model=SyncAllResponse)
@app.post("/api/anki/sync-all", response_model=SyncAllResponse)
def sync_all_cards(deck_name: str | None = None) -> SyncAllResponse:
    service = CardService()
    return service.sync_all(deck_name=deck_name)



@app.get("/api/cards", response_model=CardListResponse)
def list_cards(
    search: str | None = None,
    deck: str | None = None,
    deck_name: str | None = None,
    sync_status: str | None = None,
    jlpt_level: str | None = None,
    source_type: str | None = None,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    authorization: str | None = Header(None),
) -> CardListResponse:
    service = CardService()
    target_deck = deck or deck_name
    res = service.list_cards(
        search=search,
        deck_name=target_deck,
        sync_status=sync_status,
        jlpt_level=jlpt_level,
        source_type=source_type,
        limit=limit,
        offset=offset,
    )
    if res.total == 0:
        logger.info(f"[ListCards] Local cards is 0, checking Turso user_op_log...")
        try:
            from app.db.turso_client import get_turso_client
            turso = get_turso_client()
            if turso.is_configured:
                from app.api.cloud import _resolve_user_id
                user_id = _resolve_user_id(authorization)
                rows = turso.execute(
                    "SELECT payload FROM user_op_log WHERE user_id = ? ORDER BY created_at DESC",
                    [user_id]
                )
                cloud_cards = []
                for r in rows:
                    payload_raw = r.get("payload")
                    if not payload_raw:
                        continue
                    try:
                        c_dict = json.loads(payload_raw) if isinstance(payload_raw, str) else payload_raw
                        if isinstance(c_dict, dict) and "payload" in c_dict and isinstance(c_dict["payload"], dict):
                            c_dict = c_dict["payload"]
                        expr = c_dict.get("expression") or ""
                        if not expr:
                            continue
                        if expr.startswith("word_") or expr.startswith("test_") or expr.startswith("mock_") or re.match(r"^word_\d+$", expr):
                            continue
                        if search and search.lower() not in expr.lower() and search.lower() not in (c_dict.get("meaning") or "").lower():
                            continue
                        if target_deck and target_deck.lower() not in (c_dict.get("deck_name") or "").lower():
                            continue
                        if sync_status and sync_status.lower() != "synced" and sync_status.lower() != "all":
                            continue
                        # Ensure integer id
                        raw_id = c_dict.get("id")
                        int_id = len(cloud_cards) + 1
                        if raw_id:
                            match = re.search(r'\d+', str(raw_id))
                            if match:
                                int_id = int(match.group(0))

                        cloud_cards.append(CardSummary(
                            id=int_id,
                            expression=expr,
                            reading=c_dict.get("reading") or "",
                            meaning=c_dict.get("meaning") or "",
                            deck_name=c_dict.get("deck_name") or "Default",
                            model_name=c_dict.get("model_name") or "Basic",
                            sync_status="synced",
                            anki_note_id=c_dict.get("anki_note_id") if isinstance(c_dict.get("anki_note_id"), int) else None,
                            sync_error="",
                            created_at=c_dict.get("created_at") or "",
                            updated_at=c_dict.get("updated_at") or "",
                            source_type=c_dict.get("source_type") or "",
                            source_url=c_dict.get("source_url") or "",
                            card_kind=c_dict.get("card_kind") or "vocab",
                            jlpt_level=c_dict.get("jlpt_level"),
                        ))
                    except Exception as e:
                        logger.warning(f"[ListCards] parse card failed: {e}")
                        continue
                if cloud_cards:
                    paged = cloud_cards[offset:offset + limit]
                    return CardListResponse(
                        cards=paged,
                        total=len(cloud_cards),
                        limit=limit,
                        offset=offset,
                        synced_total=len(cloud_cards)
                    )
        except Exception as e:
            logger.warning(f"[ListCards] Turso fallback error: {e}")
    return res


@app.get("/api/cards/export")
def export_cards_csv(
    deck: str | None = None,
    deck_name: str | None = None,
    filter_status: str | None = Query(default=None, alias="status"),
    sync_status: str | None = None,
    search: str | None = None,
    jlpt_level: str | None = None,
    source_type: str | None = None,
) -> Response:
    service = CardService()
    target_deck = deck or deck_name
    target_status = filter_status or sync_status
    records = service.repository.list_cards(
        search=search,
        deck_name=target_deck,
        sync_status=target_status,
        jlpt_level=jlpt_level,
        source_type=source_type,
        limit=100000,
        offset=0,
    )
    output = io.StringIO()
    writer = csv.writer(output, lineterminator="\n")
    writer.writerow(["expression", "reading", "meaning", "jlpt_level", "deck", "sync_status", "created_at"])
    for r in records:
        writer.writerow([
            r.expression or "",
            r.reading or "",
            r.meaning or "",
            r.jlpt_level or "",
            r.deck_name or "",
            r.sync_status or "",
            r.created_at or "",
        ])
    return Response(
        content=output.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="kiroku_cards.csv"'},
    )


@app.get("/api/cards/stats", response_model=CardStatsResponse)
def get_cards_stats(authorization: str | None = Header(None)) -> CardStatsResponse:
    service = CardService()
    res = service.get_stats()
    if res.total == 0:
        try:
            from app.db.turso_client import get_turso_client
            turso = get_turso_client()
            if turso.is_configured:
                from app.api.cloud import _resolve_user_id
                user_id = _resolve_user_id(authorization)
                rows = turso.execute(
                    "SELECT payload, created_at FROM user_op_log WHERE user_id = ? ORDER BY created_at DESC",
                    [user_id]
                )
                if rows:
                    import datetime
                    today_iso = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
                    week_ago = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=7)).strftime("%Y-%m-%d")

                    cards = []
                    for r in rows:
                        payload_raw = r.get("payload")
                        if not payload_raw:
                            continue
                        try:
                            c_dict = json.loads(payload_raw) if isinstance(payload_raw, str) else payload_raw
                            if isinstance(c_dict, dict) and "payload" in c_dict and isinstance(c_dict["payload"], dict):
                                c_dict = c_dict["payload"]
                            if c_dict.get("expression"):
                                c_dict["_created_at"] = c_dict.get("created_at") or r.get("created_at") or ""
                                cards.append(c_dict)
                        except Exception as e:
                            logger.warning(f"[CardStats] Turso parse card error: {e}")
                            continue

                    if cards:
                        total_cnt = len(cards)
                        today_cnt = sum(1 for c in cards if (c.get("_created_at") or "").startswith(today_iso))
                        week_cnt = sum(1 for c in cards if (c.get("_created_at") or "")[:10] >= week_ago)
                        failed_cnt = sum(1 for c in cards if c.get("sync_status") == "failed")
                        pending_cnt = sum(1 for c in cards if c.get("sync_status") == "pending")
                        synced_cnt = max(0, total_cnt - failed_cnt - pending_cnt)

                        jlpt = {"N5": 0, "N4": 0, "N3": 0, "N2": 0, "N1": 0, "Unknown": 0}
                        decks = {}
                        for c in cards:
                            lvl = c.get("jlpt_level") or "Unknown"
                            if lvl in jlpt:
                                jlpt[lvl] += 1
                            else:
                                jlpt["Unknown"] += 1
                            d = c.get("deck_name") or "Default"
                            decks[d] = decks.get(d, 0) + 1

                        top_decks = [
                            DeckStat(deck_name=k, count=v)
                            for k, v in sorted(decks.items(), key=lambda x: x[1], reverse=True)[:3]
                        ]

                        return CardStatsResponse(
                            total=total_cnt,
                            today=today_cnt,
                            this_week=week_cnt,
                            timeframe=MiningTimeframeStats(today=today_cnt, this_week=week_cnt, total=total_cnt),
                            sync_ratio=SyncRatioStats(synced=synced_cnt, pending=pending_cnt, failed=failed_cnt, total=total_cnt),
                            jlpt_breakdown=jlpt,
                            top_decks=top_decks,
                        )
        except Exception as e:
            logger.warning(f"[CardStats] Turso fallback error: {e}")
    return res


@app.delete("/api/cards/bulk", response_model=BulkDeleteCardsResponse)
def delete_cards_bulk(
    request: Union[BulkDeleteCardsRequest, list[int]] = Body(...),
) -> BulkDeleteCardsResponse:
    if isinstance(request, BulkDeleteCardsRequest):
        raw_ids = request.card_ids
    elif isinstance(request, list):
        raw_ids = request
    else:
        raw_ids = []
    service = CardService()
    count, deleted_ids = service.delete_many_cards(raw_ids)
    return BulkDeleteCardsResponse(deleted_count=count, deleted=True, card_ids=deleted_ids)


@app.post("/api/cards/bulk-sync", response_model=SyncAllResponse)
def sync_cards_bulk(
    request: Union[BulkSyncCardsRequest, list[int]] = Body(...),
) -> SyncAllResponse:
    if isinstance(request, BulkSyncCardsRequest):
        raw_ids = request.card_ids
    elif isinstance(request, list):
        raw_ids = request
    else:
        raw_ids = []
    service = CardService()
    return service.sync_many_cards(raw_ids)


@app.post("/api/cards/bulk-deck", response_model=BulkDeckUpdateResponse)
def update_deck_bulk(request: BulkDeckUpdateRequest) -> BulkDeckUpdateResponse:
    service = CardService()
    count, updated_ids = service.update_deck_many(request.card_ids, request.deck_name)
    return BulkDeckUpdateResponse(updated_count=count, deck_name=request.deck_name, card_ids=updated_ids)


@app.get("/api/cards/{card_id}", response_model=CardDetailResponse)
def get_card(card_id: int) -> CardDetailResponse:
    service = CardService()
    card = service.get_card(card_id)
    if not card:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Card with ID {card_id} does not exist.")
    return card


@app.get("/api/irasutoya/lookup")
def lookup_irasutoya(term: str = Query(default="", max_length=200)) -> dict[str, Any]:
    from app.services.irasutoya_service import IrasutoyaService
    service = IrasutoyaService()
    try:
        hit = service.lookup_and_cache(term)
    except Exception as err:
        logger.warning("Irasutoya lookup failed for term=%r: %s", term, err)
        return {"found": False, "title": "", "url": "", "filename": "", "media_url": ""}
    if not hit:
        return {"found": False, "title": "", "url": "", "filename": "", "media_url": ""}
    return {"found": True, **hit}


@app.post("/api/cards/{card_id}/clear-image")
def clear_card_image(card_id: int) -> dict[str, Any]:
    service = CardService()
    updated = service.clear_card_image(card_id)
    if not updated:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Card with ID {card_id} does not exist.")
    return {"id": card_id, "cleared": True}


@app.delete("/api/cards/{card_id}", response_model=DeleteCardResponse)
def delete_card(card_id: int) -> DeleteCardResponse:
    service = CardService()
    deleted = service.delete_card(card_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Card with ID {card_id} does not exist.")
    return DeleteCardResponse(id=card_id, deleted=True)


@app.get("/api/media/{filename}")
def get_media_file(filename: str) -> FileResponse:
    storage = MediaStorageService()
    file_path = storage.get_media_path(filename)
    if not file_path or not file_path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Media file '{filename}' not found.")

    ext = file_path.suffix.lower()
    media_types = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
        ".webm": "audio/webm",
        ".wav": "audio/wav",
        ".mp3": "audio/mpeg",
        ".ogg": "audio/ogg",
    }
    media_type = media_types.get(ext, "application/octet-stream")
    return FileResponse(file_path, media_type=media_type)


@app.get("/api/ocr/status", response_model=OcrStatusResponse)
def get_ocr_status() -> OcrStatusResponse:
    service = OcrService()
    status_obj = service.get_status()
    return OcrStatusResponse(
        available=status_obj.available,
        installed=status_obj.installed,
        engine=status_obj.engine,
        device=status_obj.device,
        model_loaded=status_obj.model_loaded,
        detector_available=status_obj.detector_available,
        error=status_obj.error,
    )


@app.post("/api/ocr/start", response_model=OcrStatusResponse)
def start_ocr_engine() -> OcrStatusResponse:
    pm = OcrProcessManager.get_instance()
    started = pm.start(wait_for_health=True, timeout_seconds=15.0)
    service = OcrService()
    status_obj = service.get_status()
    if not started and not status_obj.available:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=status_obj.error or "Failed to start OCR engine daemon.",
        )
    return OcrStatusResponse(
        available=status_obj.available,
        installed=status_obj.installed,
        engine=status_obj.engine,
        device=status_obj.device,
        model_loaded=status_obj.model_loaded,
        detector_available=status_obj.detector_available,
        error=status_obj.error,
    )


@app.post("/api/ocr/stop", response_model=OcrStatusResponse)
def stop_ocr_engine() -> OcrStatusResponse:
    pm = OcrProcessManager.get_instance()
    pm.stop()
    reset_dictionary_service()
    service = OcrService()
    status_obj = service.get_status()
    return OcrStatusResponse(
        available=False,
        installed=status_obj.installed,
        engine=status_obj.engine,
        device=status_obj.device,
        model_loaded=False,
        error=None,
    )


@app.post("/api/ocr/recognize", response_model=OcrRecognizeResponse)
def recognize_image(request: OcrRecognizeRequest) -> OcrRecognizeResponse:
    raw_image = request.image.strip()
    if "," in raw_image and raw_image.startswith("data:"):
        _, b64_part = raw_image.split(",", 1)
    else:
        b64_part = raw_image

    try:
        image_bytes = base64.b64decode(b64_part, validate=True)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid base64 image data: {exc}",
        ) from exc

    if not image_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Decoded image data is empty.",
        )

    service = OcrService()
    try:
        result = service.recognize(image_bytes)
        return OcrRecognizeResponse(
            text=result.text,
            engine=result.engine,
            device=result.device,
            duration_ms=result.duration_ms,
            error=result.error,
        )
    except OcrUnavailableError as error:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(error),
        ) from error
    except OcrTimeoutError as error:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail=str(error),
        ) from error
    except OcrResponseError as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(error),
        ) from error
    except Exception as error:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"OCR recognition error: {error}",
        ) from error


@app.post("/api/ocr/recognize_batch", response_model=OcrRecognizeBatchResponse)
def recognize_batch_images(request: OcrRecognizeBatchRequest) -> OcrRecognizeBatchResponse:
    if not request.images:
        return OcrRecognizeBatchResponse(results=[], count=0, duration_ms=0.0)

    byte_list = []
    for idx, raw_img in enumerate(request.images):
        raw = raw_img.strip()
        if "," in raw and raw.startswith("data:"):
            _, b64_part = raw.split(",", 1)
        else:
            b64_part = raw
        try:
            b = base64.b64decode(b64_part, validate=True)
            byte_list.append(b)
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid base64 image data at index {idx}: {exc}",
            ) from exc

    service = OcrService()
    try:
        results = service.recognize_batch(byte_list, max_new_tokens=request.max_new_tokens)
        resp_list = [
            OcrRecognizeResponse(
                text=r.text,
                engine=r.engine,
                device=r.device,
                duration_ms=r.duration_ms,
                error=r.error,
            )
            for r in results
        ]
        total_ms = sum(r.duration_ms for r in resp_list)
        return OcrRecognizeBatchResponse(
            results=resp_list,
            count=len(resp_list),
            duration_ms=round(total_ms, 2),
            error=None,
        )
    except OcrUnavailableError as error:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(error),
        ) from error
    except OcrTimeoutError as error:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail=str(error),
        ) from error
    except OcrResponseError as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(error),
        ) from error
    except Exception as error:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Batch OCR recognition error: {error}",
        ) from error


@app.post("/api/ocr/detect", response_model=OcrDetectResponse)
def detect_bubbles(request: OcrDetectRequest) -> OcrDetectResponse:
    raw_image = request.image.strip()
    if "," in raw_image and raw_image.startswith("data:"):
        _, b64_part = raw_image.split(",", 1)
    else:
        b64_part = raw_image

    try:
        image_bytes = base64.b64decode(b64_part, validate=True)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid base64 image data: {exc}",
        ) from exc

    if not image_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Decoded image data is empty.",
        )

    service = OcrService()
    try:
        result = service.detect_bubbles(image_bytes, conf_threshold=request.conf_threshold)
        return OcrDetectResponse(
            boxes=result.boxes,
            count=result.count,
            width=result.width,
            height=result.height,
            duration_ms=result.duration_ms,
            error=result.error,
        )
    except OcrUnavailableError as error:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(error),
        ) from error
    except OcrTimeoutError as error:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail=str(error),
        ) from error
    except OcrResponseError as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(error),
        ) from error
    except Exception as error:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Bubble detection error: {error}",
        ) from error


from app.services.kanji_strokes import get_kanji_strokes_service


@app.get("/api/kanji/strokes/{character}")
def get_kanji_strokes(character: str) -> Response:
    """Return stroke order SVG for a kanji character or hex codepoint."""
    service = get_kanji_strokes_service()
    svg = service.get_stroke_svg(character)
    if not svg:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Stroke diagram not found for character: {character}",
        )
    return Response(content=svg, media_type="image/svg+xml; charset=utf-8")


from app.services.kanji_service import KanjiService

_kanji_service = KanjiService()


@app.get("/api/kanji/details/{character}")
def get_kanji_details(character: str):
    """Return character details, readings, JLPT level and meanings."""
    details = _kanji_service.get_details(character)
    if not details:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Kanji details not found for character: {character}",
        )
    return details


@app.get("/api/kanji/compounds/{character}")
def get_kanji_compounds(character: str, limit: int = 15):
    """Return common compounds containing character from local dictionary."""
    return {"character": character, "compounds": _kanji_service.get_compounds(character, limit=limit)}


@app.get("/api/kanji/search")
def search_kanji(q: str = "", limit: int = 10):
    """Search kanji by character, reading, or English meaning."""
    limit = min(max(1, limit), 50)
    results = _kanji_service.search(q, limit=limit)
    return {"query": q, "results": results}


@app.get("/api/kanji/browse")
def browse_kanji(level: str | None = None, limit: int = 50, offset: int = 0):
    """Browse kanji by JLPT level or Joyo status."""
    return _kanji_service.browse(level=level, limit=limit, offset=offset)


@app.get("/api/kanji/study-list")
def get_kanji_study_list(level: str | None = None, limit: int = 50, offset: int = 0):
    """Fetch high-density study list per JLPT level with stroke count, On/Kun readings, and compounds."""
    return _kanji_service.get_study_list(level=level, limit=limit, offset=offset)


@app.post("/api/kanji/compounds/custom")
def add_custom_compound(request: CreateCustomCompoundRequest):
    """Persist a custom compound created by user."""
    try:
        return _kanji_service.add_user_compound(
            character=request.character,
            term=request.term,
            reading=request.reading,
            meaning=request.meaning,
        )
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


@app.delete("/api/kanji/compounds/custom/{compound_id}")
def delete_custom_compound(compound_id: int):
    """Remove a custom compound created by user."""
    success = _kanji_service.delete_user_compound(compound_id)
    if not success:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Compound not found")
    return {"success": True, "deleted_id": compound_id}



@app.post("/api/jlpt/batch")
async def batch_jlpt_lookup(request: Request) -> JSONResponse:
    """Batch lookup JLPT levels for a list of vocabulary expressions."""
    try:
        body = await request.json()
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Malformed JSON: {exc}")

    if isinstance(body, list):
        expressions = body
    elif isinstance(body, dict):
        expressions = body.get("expressions", [])
    else:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Body must be a list of expressions or a dict containing 'expressions'.",
        )

    if not isinstance(expressions, list):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="'expressions' must be a list.",
        )

    service = JlptReferenceService()
    results: dict[str, Any] = {}
    for expr in expressions:
        if isinstance(expr, str) and expr.strip():
            clean_str = expr.strip()
            results[clean_str] = service.lookup_word_with_kanji_fallback(clean_str)
        elif expr is not None:
            results[str(expr)] = None

    return JSONResponse({"status": "ok", "levels": results})


# ============================================================================
# LLM Assistant Endpoints
# ============================================================================

def _build_llm_config_response() -> LLMConfigResponse:
    provider = get_llm_provider()
    model = get_llm_model() or resolve_default_llm_model(provider)
    ollama_url = get_llm_ollama_url()
    key_name = get_llm_key_name()
    configured = is_llm_configured()

    if os.environ.get("KIROKU_LLM_PROVIDER"):
        source = "env"
    elif load_stored_llm_config().get("provider"):
        source = "stored"
    else:
        source = "default"

    timeout = resolve_llm_timeout()
    jlpt_level = get_llm_jlpt_level()

    # Never expose raw key or key preview in responses
    return LLMConfigResponse(
        provider=provider,
        model=model,
        ollama_url=ollama_url,
        configured=configured,
        has_key=configured,
        key_name=key_name,
        key_preview=None,
        provider_source=source,
        timeout=timeout,
        jlpt_level=jlpt_level,
    )


@app.get("/api/llm/status", response_model=LLMStatusResponse)
def get_llm_status() -> LLMStatusResponse:
    """Check if backend LLM assistant is configured and return provider/model/key_name."""
    service = get_llm_service()
    key_name = get_llm_key_name()
    return LLMStatusResponse(
        configured=service.is_configured(),
        provider=service.provider_name,
        model=service.model_name,
        key_name=key_name,
    )


@app.get("/api/llm/config", response_model=LLMConfigResponse)
def get_llm_config() -> LLMConfigResponse:
    """Return active LLM configuration metadata without secrets."""
    return _build_llm_config_response()


@app.put("/api/llm/config", response_model=LLMConfigResponse)
def update_llm_config(request: LLMConfigUpdateRequest) -> LLMConfigResponse:
    """Update stored LLM settings in user data directory. Secrets are routed strictly to SecretStore."""
    stored = load_stored_llm_config()
    if request.provider is not None:
        new_provider = request.provider.strip().lower()
        if stored.get("provider") != new_provider and request.model is None:
            stored.pop("model", None)
        stored["provider"] = new_provider
    if request.model is not None:
        stored["model"] = request.model.strip()
    if request.key_name is not None:
        if request.key_name.strip() == "":
            stored.pop("key_name", None)
        else:
            stored["key_name"] = request.key_name.strip()
    if request.ollama_url is not None:
        stored["ollama_url"] = request.ollama_url.strip().rstrip("/")
    if request.timeout is not None:
        stored["timeout"] = max(5.0, min(180.0, float(request.timeout)))
    if request.jlpt_level is not None:
        norm_level = request.jlpt_level.strip().upper()
        if norm_level in VALID_JLPT_LEVELS:
            stored["jlpt_level"] = norm_level

    # Securely handle api_key if supplied
    if request.api_key is not None:
        from app.services.secret_store import get_secret_store
        store = get_secret_store()
        raw_key = request.api_key.strip()
        if raw_key == "":
            store.delete_secret("llm_api_key")
        else:
            store.set_secret("llm_api_key", raw_key)
        # Ensure raw key is removed from stored dict
        stored.pop("api_key", None)

    save_stored_llm_config(stored)
    return _build_llm_config_response()


@app.post("/api/llm/secret", response_model=LLMSecretSaveResponse)
@app.post("/api/llm/key", response_model=LLMSecretSaveResponse)
def save_llm_secret(request: LLMSecretSaveRequest) -> LLMSecretSaveResponse:
    """
    Save or replace the LLM API key in OS secure storage (Windows DPAPI).
    The plaintext key is not retained, logged, or exposed in any response.
    """
    key = request.api_key.strip()
    if not key:
        raise HTTPException(status_code=422, detail="API key must not be empty.")

    req_provider = request.provider.strip().lower() if request.provider and request.provider.strip() else None
    provider = req_provider or get_llm_provider()
    if provider == "none":
        provider = "groq"

    # Light validation without blocking non-standard valid keys
    if provider == "groq" and len(key) < 10:
        raise HTTPException(status_code=422, detail="Invalid Groq API key format.")

    from app.services.secret_store import get_secret_store
    store = get_secret_store()
    store.set_secret("llm_api_key", key)

    stored = load_stored_llm_config()
    stored["provider"] = provider
    if request.key_name is not None and request.key_name.strip():
        stored["key_name"] = request.key_name.strip()
    elif not stored.get("key_name"):
        stored["key_name"] = f"Kiroku {provider.capitalize()}"
    save_stored_llm_config(stored)

    model = get_llm_model(provider=provider) or resolve_default_llm_model(provider)
    key_name = stored.get("key_name")

    return LLMSecretSaveResponse(
        ok=True,
        configured=is_llm_configured(),
        provider=provider,
        model=model,
        key_name=key_name,
        message="API key configured securely.",
    )


@app.delete("/api/llm/secret", response_model=LLMSecretDeleteResponse)
@app.delete("/api/llm/key", response_model=LLMSecretDeleteResponse)
def delete_llm_secret() -> LLMSecretDeleteResponse:
    """
    Delete the LLM API key from OS secure storage.
    If an environment variable (KIROKU_LLM_API_KEY) is present, backend will fall back to it.
    """
    from app.services.secret_store import get_secret_store
    store = get_secret_store()
    store.delete_secret("llm_api_key")

    stored = load_stored_llm_config()
    stored.pop("key_name", None)
    save_stored_llm_config(stored)

    provider = get_llm_provider()
    model = get_llm_model() or resolve_default_llm_model(provider)

    return LLMSecretDeleteResponse(
        ok=True,
        configured=is_llm_configured(),
        provider=provider,
        model=model,
        message="API key removed.",
    )


@app.post("/api/llm/test", response_model=LLMTestResponse)
def test_llm_connection(request: LLMTestRequest = Body(default=None)) -> LLMTestResponse:
    """Execute a 1-token dummy query to verify provider connectivity and credentials."""
    req = request or LLMTestRequest()
    provider = req.provider or get_llm_provider()
    api_key = req.api_key if req.api_key is not None else get_llm_api_key()
    ollama_url = req.ollama_url or get_llm_ollama_url()
    model = req.model or get_llm_model() or resolve_default_llm_model(provider)

    if provider == "none":
        return LLMTestResponse(
            ok=False,
            provider="none",
            model=None,
            error="No LLM provider configured.",
        )

    if provider in ("groq", "gemini") and not api_key:
        return LLMTestResponse(
            ok=False,
            provider=provider,
            model=model,
            error=f"{provider.capitalize()} API key is required.",
        )

    service = get_llm_service(
        provider=provider,
        api_key=api_key,
        ollama_url=ollama_url,
        model=model,
        timeout=10.0,
    )

    start = time.perf_counter()
    try:
        _, prov, mdl = service.ask(task="chat", text="1")
        duration_ms = round((time.perf_counter() - start) * 1000, 2)
        return LLMTestResponse(
            ok=True,
            provider=prov,
            model=mdl,
            duration_ms=duration_ms,
        )
    except Exception as exc:
        duration_ms = round((time.perf_counter() - start) * 1000, 2)
        return LLMTestResponse(
            ok=False,
            provider=provider,
            model=model,
            duration_ms=duration_ms,
            error=str(exc),
        )


@app.post("/api/llm/ask", response_model=LLMResponse)
def ask_llm(request: LLMRequest) -> LLMResponse:
    """Execute an assistant task prompt (translate, explain sense/grammar, mnemonic, answer questions, chat)."""
    service = get_llm_service()
    if not service.is_configured():
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="LLM assistant is not configured. Please set KIROKU_LLM_PROVIDER.",
        )

    try:
        result_text, provider_name, model_name = service.ask(
            task=request.task,
            text=request.text,
            context=request.context,
            word=request.word,
            messages=request.messages,
            mode=request.mode,
            jlpt_level=request.jlpt_level,
        )
        return LLMResponse(
            result=result_text,
            provider=provider_name,
            model=model_name,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc
    except LLMNotConfiguredError as exc:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail=str(exc),
        ) from exc
    except LLMTimeoutError as exc:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail=str(exc),
        ) from exc
    except LLMConnectionError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    except (LLMAPIError, LLMResponseError) as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(exc),
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"LLM execution error: {exc}",
        ) from exc

@app.post("/api/cloud/pull")
async def pull_cloud_queue() -> JSONResponse:
    """
    Run the same best-effort queue, Anki stats, and card mirror sync as the background poller.
    Newly pulled cloud cards remain local and pending; they are not automatically sent to Anki.
    """
    return JSONResponse(await _execute_cloud_poll_cycle())


@app.get("/api/cloud/sync/status")
def get_cloud_sync_status() -> dict[str, Any]:
    """Retrieve local vs cloud card sync status and pending push counts."""
    from app.services.cloud_sync_service import CloudSyncService
    service = CloudSyncService()
    return service.get_sync_status()


@app.post("/api/cloud/sync/push-batch")
async def push_cloud_sync_batch(request: Request) -> dict[str, Any]:
    """Push a single batch of unsynced cards to Cloudflare Worker Turso queue."""
    from app.services.cloud_sync_service import CloudSyncService, DEFAULT_WORKER_URL
    try:
        body = await request.json()
    except Exception:
        body = {}
    auth_header = request.headers.get("authorization", "")
    token = body.get("token") or (auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else "")
    worker_url = body.get("worker_url") or os.getenv("WORKER_URL", DEFAULT_WORKER_URL)
    batch_size = int(body.get("batch_size") or 100)

    service = CloudSyncService()
    return await service.push_batch(worker_url=worker_url, token=token, batch_size=batch_size)


@app.post("/api/cloud/sync/pull-batch")
async def pull_cloud_sync_batch(request: Request) -> dict[str, Any]:
    """Pull a single batch of cards from cloud queue into local SQLite and acknowledge."""
    from app.services.cloud_sync_service import CloudSyncService, DEFAULT_WORKER_URL
    try:
        body = await request.json()
    except Exception:
        body = {}
    auth_header = request.headers.get("authorization", "")
    token = body.get("token") or (auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else "")
    worker_url = body.get("worker_url") or os.getenv("WORKER_URL", DEFAULT_WORKER_URL)
    limit = int(body.get("limit") or 100)

    service = CloudSyncService()
    return await service.pull_batch(worker_url=worker_url, token=token, limit=limit)


@app.post("/api/cloud/sync/progress")
async def sync_cloud_progress(request: Request) -> dict[str, Any]:
    """Push local learner metrics (cards mined, reviews, again/good) to cloud edge."""
    from app.services.cloud_sync_service import CloudSyncService, DEFAULT_WORKER_URL
    try:
        body = await request.json()
    except Exception:
        body = {}
    auth_header = request.headers.get("authorization", "")
    token = body.get("token") or (auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else "")
    worker_url = body.get("worker_url") or os.getenv("WORKER_URL", DEFAULT_WORKER_URL)

    service = CloudSyncService()
    return await service.sync_progress(worker_url=worker_url, token=token)


@app.post("/api/cloud/sync/run")
async def run_full_cloud_sync(request: Request) -> dict[str, Any]:
    """Execute complete bidirectional card and progress synchronization."""
    from app.services.cloud_sync_service import CloudSyncService, DEFAULT_WORKER_URL
    try:
        body = await request.json()
    except Exception:
        body = {}
    auth_header = request.headers.get("authorization", "")
    token = body.get("token") or (auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else "")
    worker_url = body.get("worker_url") or os.getenv("WORKER_URL", DEFAULT_WORKER_URL)
    batch_size = int(body.get("batch_size") or 15)

    service = CloudSyncService()
    return await service.execute_bidirectional_sync(worker_url=worker_url, token=token, batch_size=batch_size)


@app.post("/api/cloud/sync/push-anime-cards")
async def push_anime_cards_to_cloud(request: Request) -> dict[str, Any]:
    """Re-push all local anime/video cards with inlined frames to Cloudflare Worker Turso."""
    from app.services.cloud_sync_service import CloudSyncService, DEFAULT_WORKER_URL
    try:
        body = await request.json()
    except Exception:
        body = {}
    auth_header = request.headers.get("authorization", "")
    token = body.get("token") or (auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else "")
    worker_url = body.get("worker_url") or os.getenv("WORKER_URL", DEFAULT_WORKER_URL)
    series_names = body.get("series_names") if isinstance(body.get("series_names"), list) else None

    service = CloudSyncService()
    return await service.repush_anime_cards(worker_url=worker_url, token=token, series_names=series_names)



@app.get("/dashboard")
def get_dashboard_redirect() -> Response:
    """Convenience redirect from local backend to the Cloud Queue Dashboard."""
    from fastapi.responses import RedirectResponse
    cloud_url = os.getenv("CLOUD_QUEUE_URL", "https://kiroku-cloud-queue.onrender.com").rstrip("/")
    token = os.getenv("WORKER_TOKEN", os.getenv("SUBMIT_TOKEN", ""))
    target = f"{cloud_url}/dashboard"
    if token:
        target += f"?token={token}"
    return RedirectResponse(url=target)


# ============================================================================
# Learner Settings & Progress Routes
# ============================================================================


@app.get("/api/learner", response_model=LearnerSettingsResponse)
@app.get("/api/learner/settings", response_model=LearnerSettingsResponse)
def get_learner_settings() -> LearnerSettingsResponse:
    """Return configured unified learner JLPT level and study preferences."""
    level = get_learner_jlpt_level()
    stored = load_stored_llm_config()
    preferences = stored.get("learner_preferences", {})
    return LearnerSettingsResponse(learner_level=level, preferences=preferences)


@app.put("/api/learner", response_model=LearnerSettingsResponse)
@app.put("/api/learner/settings", response_model=LearnerSettingsResponse)
@app.post("/api/learner/settings", response_model=LearnerSettingsResponse)
def update_learner_settings(request: LearnerSettingsUpdateRequest) -> LearnerSettingsResponse:
    """Update unified learner JLPT level and study preferences."""
    stored = load_stored_llm_config()
    if request.learner_level is not None:
        norm = normalize_jlpt_level(request.learner_level)
        if norm:
            stored["learner_jlpt_level"] = norm
            stored["jlpt_level"] = norm
    if request.preferences is not None:
        current_prefs = stored.get("learner_preferences", {})
        if isinstance(current_prefs, dict):
            current_prefs.update(request.preferences)
            stored["learner_preferences"] = current_prefs
        else:
            stored["learner_preferences"] = request.preferences
    import time
    stored["learner_updated_at"] = int(time.time() * 1000)
    save_stored_llm_config(stored)
    level = get_learner_jlpt_level()
    return LearnerSettingsResponse(learner_level=level, preferences=stored.get("learner_preferences", {}))


@app.get("/api/vocab/coverage", response_model=VocabCoverageResponse)
def get_vocab_coverage() -> VocabCoverageResponse:
    """Return vocabulary coverage (known, mined, total) per JLPT level."""
    from app.services.jlpt_reference import JlptReferenceService
    jlpt_service = JlptReferenceService()
    
    levels = {lvl: VocabCoverageLevelItem(level=lvl, total=0, known=0, mined=0) for lvl in ("N5", "N4", "N3", "N2", "N1")}
    conn = jlpt_service._get_connection()
    if conn:
        try:
            cursor = conn.cursor()
            for row in cursor.execute("SELECT level, count(*) FROM vocab WHERE level IN ('N5','N4','N3','N2','N1') GROUP BY level"):
                lvl = row[0]
                if lvl in levels:
                    levels[lvl].total = int(row[1])
        except Exception as exc:
            record_operational_failure("vocab.level_counts", exc)
            
    mined_words_set = set()
    total_known = 0
    with db_session() as db:
        for r in db.execute("SELECT expression FROM cards").fetchall():
            expr = str(r[0] or "").strip()
            if expr:
                mined_words_set.add(expr)
                lvl = jlpt_service.lookup_word(expr)
                if lvl and lvl in levels:
                    levels[lvl].mined += 1
                    
        for r in db.execute("SELECT word FROM known_words").fetchall():
            w = str(r[0] or "").strip()
            if w:
                total_known += 1
                lvl = jlpt_service.lookup_word(w)
                if lvl and lvl in levels:
                    levels[lvl].known += 1

    return VocabCoverageResponse(
        levels=levels,
        total_known=total_known,
        total_mined=len(mined_words_set)
    )


@app.get("/api/vocab/gaps", response_model=VocabGapsResponse)
def get_vocab_gaps(level: str | None = None, limit: int = 50) -> VocabGapsResponse:
    """Return words at or below target JLPT level not yet in known or mined vocabulary."""
    from app.services.jlpt_reference import JlptReferenceService
    target_level = normalize_jlpt_level(level) or get_learner_jlpt_level()
    jlpt_service = JlptReferenceService()
    
    excluded = set()
    with db_session() as db:
        for r in db.execute("SELECT expression FROM cards").fetchall():
            if r[0]:
                excluded.add(str(r[0]).strip())
        for r in db.execute("SELECT word FROM known_words").fetchall():
            if r[0]:
                excluded.add(str(r[0]).strip())
                
    gaps: list[VocabGapItem] = []
    conn = jlpt_service._get_connection()
    if conn:
        try:
            cursor = conn.cursor()
            allowed_levels = [lvl for lvl in ("N5", "N4", "N3", "N2", "N1") if is_within_learner_level(lvl, target_level)]
            placeholders = ",".join("?" for _ in allowed_levels)
            query = f"SELECT word, reading, meanings, level FROM vocab WHERE level IN ({placeholders}) ORDER BY level DESC, id ASC"
            for row in cursor.execute(query, allowed_levels).fetchall():
                word = str(row[0] or "").strip()
                if word and word not in excluded:
                    gaps.append(VocabGapItem(
                        expression=word,
                        reading=str(row[1] or ""),
                        meaning=str(row[2] or ""),
                        jlpt_level=str(row[3] or target_level)
                    ))
                    if len(gaps) >= max(1, min(int(limit), 200)):
                        break
        except Exception as exc:
            record_operational_failure("vocab.gaps_query", exc)

    return VocabGapsResponse(level=target_level, gaps=gaps, total_gaps=len(gaps))


@app.get("/api/kanji/seen", response_model=KanjiSeenResponse)
def get_seen_kanji(authorization: str | None = Header(None)) -> KanjiSeenResponse:
    """Return map of kanji characters and weighted mastery score based on compound diversity and maturity."""
    seen: dict[str, int] = {}
    distinct_words: dict[str, set[str]] = {}
    mature_words: dict[str, set[str]] = {}

    with db_session() as db:
        for r in db.execute("""
            SELECT c.expression, COALESCE(f.scheduled_days, 0), COALESCE(f.stability, 0.0)
            FROM cards c
            JOIN card_fsrs f ON c.id = f.card_id
            WHERE f.reps > 0 OR f.state > 0
        """).fetchall():
            expr = str(r[0] or "").strip()
            if not expr:
                continue
            interval = int(r[1] or 0)
            stability = float(r[2] or 0.0)
            is_mature = interval >= 21 or stability >= 21.0

            for ch in expr:
                if '一' <= ch <= '鿿':
                    distinct_words.setdefault(ch, set()).add(expr)
                    if is_mature:
                        mature_words.setdefault(ch, set()).add(expr)

        for ch, words in distinct_words.items():
            mature_count = len(mature_words.get(ch, set()))
            # Compound diversity score: 1 point per distinct studied word + 1 bonus per mature word
            seen[ch] = len(words) + mature_count

        for r in db.execute("SELECT word FROM known_words").fetchall():
            w = str(r[0] or "").strip()
            for ch in w:
                if '一' <= ch <= '鿿':
                    seen[ch] = max(seen.get(ch, 0), 3)

    # If local database has no seen kanji (e.g. running on cloud edge), fall back to Turso user_op_log
    if not seen:
        try:
            from app.db.turso_client import get_turso_client
            turso = get_turso_client()
            if turso.is_configured:
                from app.api.cloud import _resolve_user_id
                user_id = _resolve_user_id(authorization)
                rows = turso.execute(
                    "SELECT payload FROM user_op_log WHERE user_id = ? ORDER BY created_at DESC",
                    [user_id]
                )
                cloud_distinct: dict[str, set[str]] = {}
                cloud_mature: dict[str, set[str]] = {}
                for r in rows:
                    payload_raw = r.get("payload")
                    if not payload_raw:
                        continue
                    try:
                        c_dict = json.loads(payload_raw) if isinstance(payload_raw, str) else payload_raw
                        if isinstance(c_dict, dict) and "payload" in c_dict and isinstance(c_dict["payload"], dict):
                            c_dict = c_dict["payload"]
                        reps = int(c_dict.get("reps") or 0)
                        state = int(c_dict.get("state") or 0)
                        if reps == 0 and state == 0:
                            continue
                        expr = str(c_dict.get("expression") or "").strip()
                        sched = int(c_dict.get("scheduled_days") or c_dict.get("interval") or 0)
                        is_mature = sched >= 21
                        for ch in expr:
                            if '一' <= ch <= '鿿':
                                cloud_distinct.setdefault(ch, set()).add(expr)
                                if is_mature:
                                    cloud_mature.setdefault(ch, set()).add(expr)
                    except Exception as e:
                        logger.warning(f"[ListCards] parse card failed: {e}")
                        continue
                for ch, words in cloud_distinct.items():
                    seen[ch] = len(words) + len(cloud_mature.get(ch, set()))
        except Exception as e:
            logger.debug(f"[SeenKanji] Turso fallback notice: {e}")

    return KanjiSeenResponse(seen_kanji=seen, total_seen=len(seen))

@app.get("/api/vocab/daily-word", response_model=DailyWordResponse)
def get_daily_word(
    date: str | None = None,
    level: str | None = None,
) -> DailyWordResponse:
    """Return deterministic Word of the Day for a given calendar date.
    
    Prefers words at or just above the user's current JLPT level setting,
    and prefers words NOT already in saved cards. Falls back gracefully.
    Includes stroke vector SVGs for kanji when available.
    """
    from datetime import datetime
    import hashlib
    import json
    from app.services.jlpt_reference import JlptReferenceService
    from app.services.kanji_strokes import get_kanji_strokes_service

    date_str = date.strip() if date and date.strip() else datetime.now().strftime("%Y-%m-%d")

    target_level = normalize_jlpt_level(level) or get_learner_jlpt_level()
    level_order = ["N5", "N4", "N3", "N2", "N1"]
    if target_level in level_order:
        idx = level_order.index(target_level)
        preferred_levels = [target_level]
        if idx + 1 < len(level_order):
            preferred_levels.append(level_order[idx + 1])
    else:
        preferred_levels = ["N5", "N4"]

    saved_words = set()
    with db_session() as db:
        for r in db.execute("SELECT expression FROM cards").fetchall():
            if r[0]:
                saved_words.add(str(r[0]).strip())
        for r in db.execute("SELECT word FROM known_words").fetchall():
            if r[0]:
                saved_words.add(str(r[0]).strip())

    jlpt_service = JlptReferenceService()
    conn = jlpt_service._get_connection()
    all_candidates: list[tuple[str, str, str, str, str]] = []

    if conn:
        try:
            cursor = conn.cursor()
            placeholders = ",".join("?" for _ in preferred_levels)
            query = f"SELECT word, reading, meanings, level, examples FROM vocab WHERE level IN ({placeholders}) ORDER BY id ASC"
            preferred_rows = cursor.execute(query, preferred_levels).fetchall()

            unsaved_preferred = [row for row in preferred_rows if str(row[0] or "").strip() not in saved_words]
            if unsaved_preferred:
                all_candidates = unsaved_preferred
            elif preferred_rows:
                all_unsaved = cursor.execute("SELECT word, reading, meanings, level, examples FROM vocab ORDER BY id ASC").fetchall()
                unsaved_any = [row for row in all_unsaved if str(row[0] or "").strip() not in saved_words]
                all_candidates = unsaved_any if unsaved_any else preferred_rows
        except Exception as e:
            logger.debug("Failed querying jlpt vocab for daily word: %s", e)

    if not all_candidates:
        all_candidates = [
            ("木漏れ日", "こもれび", json.dumps(["sunlight filtering through trees"]), "N2", json.dumps([{"ja": "木漏れ日の中で、静かに本を読む時間が好きです。", "en": "I love the peaceful time spent reading a book under sunlight filtering through the trees."}])),
            ("風情", "ふぜい", json.dumps(["taste, elegance, charm, aesthetic atmosphere"]), "N1", json.dumps([{"ja": "雨上がりの古い町並みには独特の風情がある。", "en": "There is a unique charm to the historic townscape after the rain."}])),
            ("一期一会", "いちごいちえ", json.dumps(["once-in-a-lifetime encounter; cherish every moment"]), "N1", json.dumps([{"ja": "出会いは一期一会だから、一つ一つの縁を大切にしよう。", "en": "Every encounter is once in a lifetime, so cherish every bond you form."}])),
            ("雨宿り", "あまやどり", json.dumps(["sheltering from the rain"]), "N3", json.dumps([{"ja": "駅の軒下で雨宿りをしながら友人を待った。", "en": "I waited for my friend while sheltering from the rain under the station eaves."}])),
            ("陽だまり", "ひだまり", json.dumps(["sunny spot, warm pocket of sunshine"]), "N2", json.dumps([{"ja": "猫が縁側の陽だまりで気持ちよさそうに丸くなっている。", "en": "A cat is curled up comfortably in a warm pocket of sunshine on the veranda."}])),
            ("浮世", "うきよ", json.dumps(["floating world, fleeting transient life"]), "N1", json.dumps([{"ja": "浮世の慌ただしさを忘れ、静かな茶室で心を落ち着かせる。", "en": "Forgetting the rush of this transient world, calm your mind in a quiet tea room."}])),
            ("心づくし", "こころづくし", json.dumps(["heartfelt kindness, thorough consideration"]), "N1", json.dumps([{"ja": "旅先で地元の人々から受けた心づくしのもてなしに深く感謝した。", "en": "I was deeply grateful for the heartfelt hospitality received from local people during my travels."}])),
        ]

    seed_val = int(hashlib.sha256(date_str.encode("utf-8")).hexdigest(), 16)
    selected = all_candidates[seed_val % len(all_candidates)]

    word = str(selected[0] or "").strip()
    reading = str(selected[1] or "").strip()
    meanings_raw = selected[2]
    level_out = str(selected[3] or target_level).strip()
    examples_raw = selected[4] if len(selected) > 4 else "[]"

    meaning_text = ""
    try:
        m_list = json.loads(meanings_raw) if meanings_raw else []
        if isinstance(m_list, list) and m_list:
            meaning_text = "; ".join(str(m) for m in m_list[:2])
        else:
            meaning_text = str(meanings_raw or "")
    except Exception:
        meaning_text = str(meanings_raw or "")

    example_ja = None
    example_en = None
    try:
        ex_list = json.loads(examples_raw) if examples_raw else []
        if isinstance(ex_list, list) and ex_list:
            first_ex = ex_list[0]
            if isinstance(first_ex, dict):
                example_ja = first_ex.get("ja") or first_ex.get("sentence")
                example_en = first_ex.get("en") or first_ex.get("translation")
    except Exception as exc:
        record_operational_failure("daily_word.example_payload", exc, level=logging.DEBUG)

    kanji_chars = [ch for ch in word if "\u4e00" <= ch <= "\u9fff"]
    strokes_service = get_kanji_strokes_service()
    stroke_svgs: dict[str, str] = {}
    for ch in kanji_chars:
        try:
            svg = strokes_service.get_stroke_svg(ch)
            if svg:
                stroke_svgs[ch] = svg
        except Exception as exc:
            record_operational_failure("daily_word.stroke_lookup", exc, level=logging.DEBUG)

    return DailyWordResponse(
        word=word,
        reading=reading or word,
        meaning=meaning_text,
        jlpt_level=level_out,
        example_sentence=example_ja,
        example_translation=example_en,
        is_saved=(word in saved_words),
        has_kanji=bool(kanji_chars),
        kanji_characters=kanji_chars,
        stroke_svgs=stroke_svgs,
        date=date_str,
    )
