"""
Pydantic schemas for Link Episode Primer and Recap (Slice 44).
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class GapWordItem(BaseModel):
    word: str
    reading: str = ""
    meaning: str = ""
    level: Optional[str] = None
    frequency: int = 1


class GrammarPointItem(BaseModel):
    pattern_key: str
    display: str
    level: Optional[str] = None
    frequency: int = 1
    meaning: str = ""
    spoken_form: Optional[str] = None
    formal_form: Optional[str] = None
    example_sentence: str = ""


class QuizQuestion(BaseModel):
    id: int
    word: str
    reading: str = ""
    prompt: str
    options: List[str]
    correct_index: int
    explanation: str = ""


class PrimerRequest(BaseModel):
    hash: Optional[str] = None
    cues: Optional[List[Dict[str, Any]]] = None
    learner_level: Optional[str] = None


class PrimerResponse(BaseModel):
    hash: str
    learner_level: str
    total_cues: int
    gap_words: List[GapWordItem]
    grammar_points: List[GrammarPointItem]
    quiz: List[QuizQuestion]


class RecapRequest(BaseModel):
    hash: str
    title: str = ""
    site: str = ""
    mined_words: List[str] = Field(default_factory=list)
    minutes: float = 0.0
    last_position_ms: Optional[int] = 0
    cues: Optional[List[Dict[str, Any]]] = None
    learner_level: Optional[str] = None


class RecapResponse(BaseModel):
    hash: str
    title: str
    site: str
    lines_watched: int
    known_pct_before: float
    known_pct_after: float
    words_mined: List[str]
    gap_words_unseen: List[str]
    minutes: float
    ts: str
    review_link: str


class EpisodeRecord(BaseModel):
    hash: str
    title: str
    site: str = "generic"
    known_pct: float = 0.0
    mined: int = 0
    minutes: float = 0.0
    ts: str = ""
    last_position_ms: int = 0
    duration_ms: int = 0
    series: str = ""
    episode_key: Optional[str] = None
    media_type: str = "anime"
    poster_url: str = ""
    synopsis: str = ""
    has_cues: Optional[bool] = None
    completed: Optional[bool] = None
    episode_number: Optional[int] = None
    cloud_synced: Optional[bool] = None
    source_url: str = ""


class UpdatePositionRequest(BaseModel):
    last_position_ms: int = Field(ge=0)
    title: str = ""
    site: str = ""
    series: Optional[str] = None
    episode_number: Optional[int] = None
    episode_key: Optional[str] = None
    media_type: Optional[str] = None
    poster_url: Optional[str] = None
    synopsis: Optional[str] = None
    source_url: Optional[str] = None
    allow_rewind: bool = False
    duration_ms: Optional[int] = None
    completed: Optional[bool] = None


class SeriesGroup(BaseModel):
    series: str
    title_english: Optional[str] = None
    title_romaji: Optional[str] = None
    title_native: Optional[str] = None
    media_type: str = "anime"
    poster_url: str = ""
    synopsis: str = ""
    total_episodes: Optional[int] = None
    episodes: List[EpisodeRecord]


class UpdateSeriesCategoryRequest(BaseModel):
    media_type: str = Field(pattern="^(anime|youtube|tv)$")


class EpisodeSyncRequest(BaseModel):
    hash: str
    title: str = ""
    series: Optional[str] = None
    episode_number: Optional[int] = 1
    episode_key: Optional[str] = None
    site: str = "generic"
    media_type: str = "anime"
    cues: List[Dict[str, Any]] = Field(default_factory=list)
    duration_ms: Optional[int] = 0
    mined_words: Optional[List[str]] = Field(default_factory=list)
    learner_level: Optional[str] = None
    source_url: Optional[str] = None


class EpisodeDifficultyStats(BaseModel):
    overall_level: str = "N5"
    target_learner_level: Optional[str] = "N4"
    n5_pct: float = 0.0
    n4_pct: float = 0.0
    n3_pct: float = 0.0
    n2_pct: float = 0.0
    n1_pct: float = 0.0
    unranked_pct: float = 0.0
    unique_words_count: int = 0


class MissedWordItem(BaseModel):
    word: str
    reading: str = ""
    meaning: str = ""
    frequency: int = 1
    jlpt: Optional[str] = None
    is_known: bool = False
    context_sentence: Optional[str] = ""
    image: Optional[str] = ""


class EpisodeGrammarItem(BaseModel):
    point: str
    grammar_id: str
    jlpt: Optional[str] = None
    occurrences: int = 1
    example_sentence: str = ""
    meaning: Optional[str] = ""
    formation: Optional[str] = ""
    pattern_display: Optional[str] = ""


class EpisodeInspectorResponse(BaseModel):
    episode_record: EpisodeRecord
    difficulty: Dict[str, Any]
    missed_words: List[Dict[str, Any]]
    grammar_points: List[Dict[str, Any]]
    mined_cards: List[Dict[str, Any]] = Field(default_factory=list)
    all_words: List[Dict[str, Any]] = Field(default_factory=list)
    target_learner_level: Optional[str] = "N4"
    cues_available: bool = True
    cue_count: int = 0


