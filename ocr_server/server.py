"""
Kiroku Note Standalone OCR Daemon
---------------------------------
Lightweight local HTTP micro-service running on loopback (127.0.0.1:21829).
Loads manga-ocr lazily on first recognition request with auto/cuda/cpu device support.
Provides speech bubble detection via comic-text-detector ONNX.
"""
from __future__ import annotations

import base64
from io import BytesIO
import json
import logging
import os
import sys
import threading
import time
from typing import Any, Callable, Dict, List

from fastapi import FastAPI, HTTPException, Request, Response, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
import uvicorn

try:
    from ocr_server.detector import ComicTextDetector
except ImportError:
    from detector import ComicTextDetector  # type: ignore

logger = logging.getLogger("kiroku_ocr_server")

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 21829


class OcrRecognizeJsonInput(BaseModel):
    image: str = Field(..., description="Base64 encoded image or data URL")
    device: str | None = Field(None, description="Optional device override: auto | cuda | cpu")


class OcrBatchRecognizeJsonInput(BaseModel):
    images: list[str] = Field(..., description="List of base64 encoded images or data URLs")
    max_new_tokens: int = Field(64, description="Maximum new tokens to generate per crop")


class OcrDetectJsonInput(BaseModel):
    image: str = Field(..., description="Base64 encoded full manga page or data URL")
    conf_threshold: float = Field(0.35, description="Confidence threshold for bubble detection")


class OcrEngineHolder:
    """Manages lazy initialization and inference for the Manga OCR model with GPU/CPU support."""

    def __init__(
        self,
        model_factory: Callable[[], Any] | None = None,
        model_path: str | None = None,
        device: str | None = None,
    ) -> None:
        self._model_factory = model_factory
        self._model_path = model_path or os.getenv("KIROKU_OCR_MODEL_PATH")
        self._configured_device = (device or os.getenv("KIROKU_OCR_DEVICE") or "auto").lower().strip()
        self._resolved_device = "cpu"
        if self._configured_device in ("auto", "cuda", "gpu"):
            try:
                import torch  # type: ignore
                if torch.cuda.is_available():
                    self._resolved_device = "cuda"
            except Exception:
                pass
        self._model: Any | None = None
        self._detector: ComicTextDetector | None = None
        self._lock = threading.Lock()

    def get_resolved_device(self) -> str:
        return self._resolved_device

    def is_loaded(self) -> bool:
        """Check if the OCR model is currently resident in RAM/VRAM."""
        return self._model is not None

    def is_available(self) -> bool:
        """Check if manga_ocr is installed and importable."""
        if self._model is not None:
            return True
        if self._model_factory is not None:
            return True
        try:
            import manga_ocr  # noqa: F401
            return True
        except ImportError:
            return False

    def get_detector(self) -> ComicTextDetector:
        """Get or initialize the ComicTextDetector instance."""
        if self._detector is None:
            self._detector = ComicTextDetector(device=self._configured_device)
        return self._detector

    def get_model(self) -> Any:
        """
        Lazily initialize and return the OCR model instance.
        Thread-safe singleton with CUDA / CPU device resolution.
        """
        if self._model is not None:
            return self._model

        with self._lock:
            if self._model is not None:
                return self._model

            if self._model_factory is not None:
                self._model = self._model_factory()
                return self._model

            # Resolve target execution device
            target_cpu = True
            if self._configured_device in ("auto", "cuda", "gpu"):
                try:
                    import torch  # type: ignore
                    if torch.cuda.is_available():
                        target_cpu = False
                        self._resolved_device = "cuda"
                    else:
                        self._resolved_device = "cpu"
                except Exception:
                    self._resolved_device = "cpu"
            else:
                self._resolved_device = "cpu"

            try:
                from manga_ocr import MangaOcr  # type: ignore
            except Exception as exc:
                logger.exception("Failed to import MangaOcr: %s", exc)
                raise ImportError(
                    f"manga-ocr import error: {exc}"
                ) from exc

            if self._model_path and os.path.exists(self._model_path):
                self._model = MangaOcr(pretrained_model_name_or_path=self._model_path, force_cpu=target_cpu)
            else:
                self._model = MangaOcr(force_cpu=target_cpu)

            return self._model

    def recognize_image_bytes(self, image_bytes: bytes) -> str:
        """Perform OCR on raw image bytes."""
        if not image_bytes:
            raise ValueError("Image bytes must not be empty.")

        model = self.get_model()

        try:
            from PIL import Image  # type: ignore
            img = Image.open(BytesIO(image_bytes))
        except ImportError:
            img = BytesIO(image_bytes)
        except Exception as exc:
            raise ValueError(f"Failed to decode image bytes: {exc}") from exc

        if callable(model):
            return str(model(img))
        elif hasattr(model, "predict"):
            return str(model.predict(img))
        elif hasattr(model, "recognize"):
            return str(model.recognize(img))
        else:
            raise RuntimeError(f"Loaded OCR model object {type(model)} is not callable.")

    def recognize_batch_image_bytes(self, image_bytes_list: list[bytes], max_new_tokens: int = 64) -> list[str]:
        """Perform vectorized batched optical character recognition on multiple image crops."""
        if not image_bytes_list:
            return []

        model = self.get_model()

        try:
            import torch  # type: ignore
        except ImportError:
            torch = None

        from PIL import Image

        # If model is MangaOcr with PyTorch CUDA / CPU, execute batched tensor generation
        if torch is not None and hasattr(model, "model") and hasattr(model, "_preprocess") and hasattr(model, "tokenizer"):
            tensors = []
            for b in image_bytes_list:
                img = Image.open(BytesIO(b)).convert("L").convert("RGB")
                tensors.append(model._preprocess(img))

            batch_tensor = torch.stack(tensors).to(model.model.device)
            with torch.no_grad():
                outputs = model.model.generate(batch_tensor, max_new_tokens=max_new_tokens).cpu()

            try:
                from manga_ocr.ocr import post_process  # type: ignore
            except ImportError:
                def post_process(t: str) -> str:
                    return t

            results = []
            for out_tensor in outputs:
                raw_txt = model.tokenizer.decode(out_tensor, skip_special_tokens=True)
                results.append(post_process(raw_txt).strip())
            return results

        # Fallback sequential
        return [self.recognize_image_bytes(b) for b in image_bytes_list]


def create_ocr_app(engine_holder: OcrEngineHolder | None = None) -> FastAPI:
    """Create and configure the FastAPI application for the OCR daemon."""
    holder = engine_holder or OcrEngineHolder()

    app = FastAPI(
        title="Kiroku Note Standalone OCR Daemon",
        version="2.0.0",
        docs_url=None,
        redoc_url=None,
    )

    if engine_holder is None and os.getenv("KIROKU_OCR_PREWARM", "1").strip() != "0":
        def _prewarm_ocr() -> None:
            try:
                det = holder.get_detector()
                if det.is_available():
                    from PIL import Image
                    det.detect(Image.new("RGB", (64, 64), (255, 255, 255)), conf_threshold=0.9)
                if holder.is_available():
                    holder.get_model()
            except Exception as exc:
                logger.debug("Background OCR prewarm skipped: %s", exc)

        threading.Thread(target=_prewarm_ocr, name="kiroku-ocr-prewarm", daemon=True).start()

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/health")
    def health_check() -> dict[str, Any]:
        """Health check endpoint exposing service state and engine info."""
        detector = holder.get_detector()
        return {
            "status": "ok",
            "engine": "manga-ocr",
            "device": holder.get_resolved_device(),
            "model_loaded": holder.is_loaded(),
            "installed": holder.is_available(),
            "detector_available": detector.is_available(),
            "detector_provider": detector.get_active_provider(),
            "detector_provider": detector.get_active_provider(),
            "error": None,
        }

    @app.post("/detect")
    async def detect_bubbles(request: Request) -> dict[str, Any]:
        """
        Detect speech bubbles and text blocks in a full manga page.
        Returns list of bounding boxes with coordinates and confidence.
        """
        content_type = request.headers.get("content-type", "").lower()
        image_bytes: bytes = b""
        conf_thresh: float = 0.35

        if "application/json" in content_type:
            try:
                body_json = await request.json()
                raw_image = str(body_json.get("image", "")).strip()
                conf_thresh = float(body_json.get("conf_threshold", 0.35))
                if "," in raw_image and raw_image.startswith("data:"):
                    _, b64_part = raw_image.split(",", 1)
                else:
                    b64_part = raw_image
                image_bytes = base64.b64decode(b64_part, validate=True)
            except Exception as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Invalid JSON image payload or base64 decoding error: {exc}",
                ) from exc
        else:
            image_bytes = await request.body()

        if not image_bytes:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Empty image data provided in request body.",
            )

        try:
            from PIL import Image
            img = Image.open(BytesIO(image_bytes))
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Failed to decode image: {exc}",
            ) from exc

        detector = holder.get_detector()
        start_time = time.perf_counter()
        boxes = detector.detect(img, conf_threshold=conf_thresh)
        duration_ms = (time.perf_counter() - start_time) * 1000.0

        return {
            "boxes": boxes,
            "count": len(boxes),
            "width": img.width,
            "height": img.height,
            "duration_ms": round(duration_ms, 2),
            "error": None,
        }

    @app.post("/recognize")
    async def recognize(request: Request) -> dict[str, Any]:
        """
        Perform optical character recognition on provided image crop.
        Accepts raw bytes (octet-stream) or JSON base64.
        """
        content_type = request.headers.get("content-type", "").lower()
        image_bytes: bytes = b""

        if "application/json" in content_type:
            try:
                body_json = await request.json()
                raw_image = str(body_json.get("image", "")).strip()
                if "," in raw_image and raw_image.startswith("data:"):
                    _, b64_part = raw_image.split(",", 1)
                else:
                    b64_part = raw_image
                image_bytes = base64.b64decode(b64_part, validate=True)
            except Exception as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Invalid JSON image payload or base64 decoding error: {exc}",
                ) from exc
        else:
            image_bytes = await request.body()

        if not image_bytes:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Empty image data provided in request body.",
            )

        try:
            holder.get_model()
        except ImportError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=str(exc),
            ) from exc
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Failed to load OCR model: {exc}",
            ) from exc

        start_time = time.perf_counter()
        try:
            recognized_text = holder.recognize_image_bytes(image_bytes)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc),
            ) from exc
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"OCR recognition failed during inference: {exc}",
            ) from exc

        duration_ms = (time.perf_counter() - start_time) * 1000.0

        return {
            "text": recognized_text,
            "engine": "manga-ocr",
            "device": holder.get_resolved_device(),
            "duration_ms": round(duration_ms, 2),
            "error": None,
        }

    @app.post("/recognize_batch")
    async def recognize_batch(request: Request) -> dict[str, Any]:
        """
        Perform vectorized batched optical character recognition on multiple image crops.
        Accepts JSON with `images` (list of base64 strings) and optional `max_new_tokens`.
        """
        try:
            body = await request.json()
            input_data = OcrBatchRecognizeJsonInput(**body)
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid batch recognize payload: {exc}",
            ) from exc

        if not input_data.images:
            return {"results": [], "count": 0, "duration_ms": 0.0, "device": holder.get_resolved_device()}

        byte_list = []
        for idx, img_str in enumerate(input_data.images):
            raw = img_str.strip()
            if "," in raw and raw.startswith("data:"):
                raw = raw.split(",", 1)[1]
            try:
                b = base64.b64decode(raw, validate=True)
                byte_list.append(b)
            except Exception as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Invalid base64 encoding at index {idx}: {exc}",
                ) from exc

        start_time = time.perf_counter()
        try:
            texts = holder.recognize_batch_image_bytes(byte_list, max_new_tokens=input_data.max_new_tokens)
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Batch OCR recognition failed: {exc}",
            ) from exc

        duration_ms = (time.perf_counter() - start_time) * 1000.0

        results = [
            {
                "text": text,
                "engine": "manga-ocr",
                "device": holder.get_resolved_device(),
                "duration_ms": round(duration_ms / max(1, len(texts)), 2),
                "error": None,
            }
            for text in texts
        ]

        return {
            "results": results,
            "count": len(results),
            "duration_ms": round(duration_ms, 2),
            "device": holder.get_resolved_device(),
            "error": None,
        }

    return app


def main() -> None:
    """Run the OCR server bound strictly to loopback 127.0.0.1."""
    host = os.getenv("KIROKU_OCR_HOST", DEFAULT_HOST).strip()
    if host in ("0.0.0.0", "::"):
        logger.warning("Binding to %s is prohibited. Reverting to loopback %s", host, DEFAULT_HOST)
        host = DEFAULT_HOST

    raw_port = os.getenv("KIROKU_OCR_PORT") or os.getenv("PORT") or str(DEFAULT_PORT)
    try:
        port = int(str(raw_port).strip())
    except ValueError:
        port = DEFAULT_PORT

    print(f"Starting Kiroku Note OCR Daemon on http://{host}:{port} with Bubble Detection")
    app = create_ocr_app()
    uvicorn.run(app, host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
