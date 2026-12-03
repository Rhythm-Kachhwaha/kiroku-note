"""API routes for Kiroku Anki Card Editor template & styling management."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from app.services.anki_template_service import (
    KIROKU_FIELDS,
    KIROKU_MODEL_NAME,
    PRESETS,
    compile_template,
    load_template_config,
    save_template_config,
    sync_template_to_anki,
)

router = APIRouter(prefix="/api/anki/template", tags=["anki-template"])


class AnkiTemplateUpdateRequest(BaseModel):
    config: dict[str, Any] = Field(default_factory=dict)
    syncToAnki: bool = True


@router.get("")
def get_anki_template() -> dict[str, Any]:
    """Return current card template config, presets, compiled HTML/CSS, and sync status."""
    config = load_template_config()
    compiled = compile_template(config)
    return {
        "modelName": KIROKU_MODEL_NAME,
        "fields": KIROKU_FIELDS,
        "presets": PRESETS,
        "config": config,
        "compiled": compiled,
    }


@router.put("")
def update_anki_template(payload: AnkiTemplateUpdateRequest) -> dict[str, Any]:
    """Save card template config locally and optionally sync to AnkiConnect."""
    saved = save_template_config(payload.config)
    compiled = compile_template(saved)
    sync_result = (
        sync_template_to_anki(saved)
        if payload.syncToAnki
        else {"synced": False, "action": None, "error": None}
    )
    return {
        "config": load_template_config(),
        "compiled": compiled,
        "sync": sync_result,
    }


@router.post("/sync")
def sync_anki_template() -> dict[str, Any]:
    """Manually push saved card template & styling to AnkiConnect."""
    result = sync_template_to_anki()
    return {
        "config": load_template_config(),
        "sync": result,
    }
