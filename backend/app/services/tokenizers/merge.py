"""Product-oriented merging of Sudachi morphemes."""
from __future__ import annotations

import sqlite3
import unicodedata
from typing import Optional

from app.services.tokenizers.base import Morpheme
from kiroku_dictionary.deinflect import deinflect

_SEPARATE = frozenset({
    "やすい",
    "なさい",
    "よう",
    "ように",
    "らしい",
    "そう",
    "みたい",
})
_AUXILIARY_VERBS = frozenset({
    "いる", "おる", "おく", "くる", "いく", "みる", "しまう", "あげる", "くれる", "もらう", "ある",
})
_CONTRACTION_LEMMAS = frozenset({"てる", "でる", "ちゃう", "じゃう", "とく", "どく"})
_LIGHT_COMPOUND_BLOCKLIST = frozenset({"する", "いたす", "なさる", "くださる", "なる"})
_PREFIXES = frozenset({"お", "ご", "御"})
_SUFFIXES = frozenset({"さん", "ちゃん", "くん", "たち", "達", "的", "化", "中", "語", "さま", "様"})
_PERSON_PLURAL_SUFFIXES = frozenset({"さん", "ちゃん", "くん", "たち", "達", "さま", "様"})
_HONORIFIC_KINSHIP_READINGS = {
    "母": "カア",
    "父": "トウ",
    "姉": "ネエ",
    "兄": "ニイ",
    "婆": "バア",
    "爺": "ジイ",
}
_GENERIC_FORMAL_NOUNS = frozenset({"こと", "もの", "とき", "ところ", "ため", "わけ", "はず", "ほう", "よう", "気"})
_PROLONGED_MARKS = frozenset({"ー", "〜", "～", "―", "‐", "–", "—"})
_SMALL_KANA = frozenset({"ぁ", "ぃ", "ぅ", "ぇ", "ぉ", "ァ", "ィ", "ゥ", "ェ", "ォ", "っ", "ッ", "ゎ", "ヮ", "ゃ", "ゅ", "ょ", "ャ", "ュ", "ョ"})
_VOWEL_KANA = frozenset({"あ", "い", "う", "え", "お", "ア", "イ", "ウ", "エ", "オ"})
_SLANG_ADJ_EXTRA_VOCAB = frozenset({"やばい", "すごい", "うまい", "だるい", "きつい", "しんどい", "えぐい"})
_SLANG_EROW_TO_ADJ_ENDINGS = {
    "え": ("あい", "いい", "おい", "うい"),
    "け": ("かい", "こい", "くい"),
    "げ": ("ごい", "がい", "ぐい"),
    "せ": ("さい", "そい", "すい"),
    "て": ("たい", "とい", "つい", "い"),
    "ね": ("ない", "のい", "ぬい"),
    "べ": ("ばい", "ぼい", "ぶい"),
    "め": ("まい", "もい", "むい"),
    "れ": ("らい", "ろい", "るい"),
    "ぜ": ("ざい", "ぞい", "ずい"),
    "で": ("だい", "どい", "づい"),
}

_COMPOUND_PARTICLES = frozenset({
    # 2-morpheme particles & sentence-final combinations
    "かな", "とか", "わね", "よね", "だよ", "だね", "かも", "かい", "っけ", "わよ",
    "のよ", "のか", "のね", "ものね", "もんね", "ものか", "もんか", "なんて", "なんか",
    "じゃない", "ではない", "じゃねえ", "じゃねー", "なくちゃ", "なきゃ", "という",
    "といった", "について", "にとって", "に対して", "に関して", "によって", "によると",
    "によれば", "として", "とともに", "ばかりか", "をはじめ", "をつうじて", "を通じて",
    "をとおして", "を通して", "にわたって", "にかけて", "にはんして", "に反して",
    "にもとづいて", "に基づいて", "にそって", "に沿って", "をめぐって", "にくらべて",
    "に比べて", "につれて", "にしたがって", "どころか", "せいで", "おかげで",
    "ばかり", "だけに", "からには", "以上は", "上は", "わりに", "割に", "ってば", "てか",
    # 3-morpheme particles & expressions
    "だよね", "のかい", "んかい", "のかな", "んだもん", "んだけど", "んだよね", "としては",
    "ばかりでなく", "だけでなく", "かもしれない",
    "に違いない", "にちがいない", "にすぎない", "にほかならない", "わけではない",
    "わけじゃない", "ということは", "というのは",
})

_vocab_set: set[str] | None = None


def _get_openjlpt_vocab() -> set[str]:
    global _vocab_set
    if _vocab_set is None:
        try:
            from app.services.jlpt_reference import resolve_jlpt_reference_db_path

            db_path = resolve_jlpt_reference_db_path()
            if db_path.exists():
                with sqlite3.connect(f"file:{db_path}?mode=ro", uri=True) as conn:
                    _vocab_set = set(r[0] for r in conn.execute("SELECT word FROM vocab"))
            else:
                _vocab_set = set()
        except Exception:
            _vocab_set = set()
    return _vocab_set


def _is_predicate(morpheme: Morpheme) -> bool:
    return bool(morpheme.pos) and morpheme.pos[0] in {"動詞", "形容詞", "形状詞"}


def _is_noun(morpheme: Morpheme) -> bool:
    return bool(morpheme.pos) and morpheme.pos[0] == "名詞"


def _is_pronoun(morpheme: Morpheme) -> bool:
    return bool(morpheme.pos) and morpheme.pos[0] == "代名詞"


def _is_proper_noun(morpheme: Morpheme) -> bool:
    return bool(morpheme.pos and len(morpheme.pos) > 1 and morpheme.pos[1] == "固有名詞")


def _is_adjective(morpheme: Morpheme) -> bool:
    return bool(morpheme.pos) and morpheme.pos[0] in {"形容詞", "形状詞"}


def _is_katakana_word(m: Morpheme) -> bool:
    return any("\u30a1" <= ch <= "\u30f6" for ch in m.surface)


def _is_prefix(morpheme: Morpheme) -> bool:
    return morpheme.surface in _PREFIXES or (
        bool(morpheme.pos) and morpheme.pos[0] == "接頭辞"
    )


def _is_suffix(morpheme: Morpheme) -> bool:
    return morpheme.surface in _SUFFIXES or (
        bool(morpheme.pos) and morpheme.pos[0] == "接尾辞"
    )


def _is_separated(morpheme: Morpheme) -> bool:
    return morpheme.surface in _SEPARATE or morpheme.lemma in _SEPARATE


def _is_verb_renyoukei(morpheme: Morpheme) -> bool:
    return (
        bool(morpheme.pos)
        and morpheme.pos[0] == "動詞"
        and len(morpheme.pos) >= 6
        and morpheme.pos[5].startswith("連用形")
    )


def _is_te_particle(morpheme: Morpheme) -> bool:
    """Return True for conjunctive て/で particles (including elongated forms), excluding てる/でる contractions."""
    base_surf = morpheme.surface.rstrip("".join(_SMALL_KANA | _PROLONGED_MARKS))
    if base_surf not in {"て", "で"}:
        return False
    if bool(morpheme.pos) and morpheme.pos[0] == "助動詞":
        return False
    return morpheme.lemma not in {"てる", "でる"}


def _is_auxiliary(morpheme: Morpheme) -> bool:
    if _is_separated(morpheme):
        return False
    return (
        (bool(morpheme.pos) and morpheme.pos[0] == "助動詞")
        or morpheme.lemma in _AUXILIARY_VERBS
        or morpheme.lemma in _CONTRACTION_LEMMAS
        or morpheme.lemma == "ない"
    )


def _consume_auxiliary_tail(
    morphemes: list[Morpheme],
    start_index: int,
    *,
    allow_nagara: bool = True,
) -> int:
    """Advance past contiguous auxiliary/contraction morphemes without crossing grammar boundaries."""
    end = start_index
    while end < len(morphemes):
        current = morphemes[end]
        if _is_separated(current):
            break
        if allow_nagara and current.surface == "ながら":
            end += 1
            break
        if current.surface in {"ちゃ", "じゃ"} and bool(current.pos) and current.pos[0] == "助詞":
            if end > start_index and morphemes[end - 1].lemma == "ない":
                end += 1
                continue
        if current.surface == "で" and bool(current.pos) and current.pos[0] == "助詞":
            if end > start_index and morphemes[end - 1].lemma == "ない":
                end += 1
                continue
        if _is_te_particle(current):
            if end + 1 < len(morphemes) and morphemes[end + 1].lemma in _AUXILIARY_VERBS:
                end += 2
                continue
            prev = morphemes[end - 1]
            if (
                end > start_index
                and prev.lemma in _CONTRACTION_LEMMAS
                and prev.surface.endswith("っ")
            ):
                end += 1
                continue
            # Sentence-final particle after te-form request (e.g. 待っ + て + よぉ -> 待って + よぉ)
            if end + 1 < len(morphemes) and bool(morphemes[end + 1].pos) and morphemes[end + 1].pos[0] == "助詞" and morphemes[end + 1].surface.startswith(("よ", "ね", "さ")):
                end += 1
                break
            # Elongated request/te-form at clause/utterance boundary (e.g. まっ + てぇ〜 -> まってぇ〜)
            if current.surface != current.surface.rstrip("".join(_SMALL_KANA | _PROLONGED_MARKS)):
                end += 1
                continue
            break
        if current.surface == "よっ" and current.lemma == "よる":
            break
        if _is_auxiliary(current):
            end += 1
            continue
        break
    return end


_AROW_TO_UROW = {
    "わ": "う", "か": "く", "が": "ぐ", "さ": "す", "た": "つ",
    "な": "ぬ", "ば": "ぶ", "ま": "む", "ら": "る",
}


def _resolve_potential_lemma(lemma: str, vocab: set[str], surface: str = "") -> str:
    """Normalize archaic ずる->じる, short-causative lemmas, and 一段 potential (…える) -> godan base."""
    if lemma.endswith("ずる") and len(lemma) >= 3:
        modern = f"{lemma[:-2]}じる"
        if modern in vocab:
            return modern
    # Short-causative godan lemma (e.g. 飲まさ/飲ます -> 飲む when 飲ます is not itself a vocab headword)
    if (
        surface.endswith("さ")
        and lemma not in vocab
        and lemma.endswith("す")
        and len(lemma) >= 3
        and lemma[-2] in _AROW_TO_UROW
    ):
        base = f"{lemma[:-2]}{_AROW_TO_UROW[lemma[-2]]}"
        if base in vocab:
            return base
    if lemma in vocab:
        return lemma
    candidates = deinflect(lemma)
    for c in candidates:
        if c.rule.startswith("v5") and "potential" in c.reasons and c.term != lemma:
            if c.term in vocab:
                return c.term
    return lemma


def _merged(
    head: Morpheme,
    tail: list[Morpheme],
    lemma: str | None = None,
    normalized: str | None = None,
) -> Morpheme:
    last = tail[-1]
    norm = normalized
    if norm is None:
        if _is_predicate(head):
            norm = head.normalized
        else:
            norm = "".join(part.normalized for part in [head, *tail])
    return Morpheme(
        surface="".join(part.surface for part in [head, *tail]),
        lemma=lemma or head.lemma,
        reading="".join(part.reading for part in [head, *tail]),
        pos=head.pos,
        start=head.start,
        end=last.end,
        normalized=norm,
        is_oov=head.is_oov or any(p.is_oov for p in tail),
    )


def _collapse_elongations_and_symbols(morphemes: list[Morpheme]) -> list[Morpheme]:
    """Collapse runs of repeated vowel kana, small kana, and prolonged sound marks."""
    if not morphemes:
        return morphemes

    collapsed: list[Morpheme] = []
    i = 0
    n = len(morphemes)

    while i < n:
        head = morphemes[i]
        j = i + 1

        while j < n:
            next_m = morphemes[j]

            # Case A: Consecutive prolonged marks (ー〜～―‐–—)
            if all(ch in _PROLONGED_MARKS for ch in next_m.surface):
                head = Morpheme(
                    surface=head.surface + next_m.surface,
                    lemma=head.lemma,
                    reading=head.reading + next_m.reading,
                    pos=head.pos,
                    start=head.start,
                    end=next_m.end,
                    normalized=head.normalized,
                    is_oov=head.is_oov or next_m.is_oov,
                )
                j += 1
                continue

            # Case B: Trailing small kana or glottal stop (ぁぃぅぇぉ / ッ) attached to previous morpheme
            is_small_kana_run = all(ch in _SMALL_KANA or ch in _PROLONGED_MARKS for ch in next_m.surface)
            if is_small_kana_run and (
                (bool(next_m.pos) and next_m.pos[0] in {"補助記号", "記号", "接尾辞"})
                or all(ch in _SMALL_KANA for ch in next_m.surface)
            ):
                head = Morpheme(
                    surface=head.surface + next_m.surface,
                    lemma=head.lemma,
                    reading=head.reading + next_m.reading,
                    pos=head.pos,
                    start=head.start,
                    end=next_m.end,
                    normalized=head.normalized,
                    is_oov=head.is_oov or next_m.is_oov,
                )
                j += 1
                continue

            # Case C: Vowel elongation shouts where next_m continues the vowel of head
            last_char = head.surface[-1] if head.surface else ""
            if last_char in _VOWEL_KANA and all(ch == last_char for ch in next_m.surface):
                is_pure_vowels = all(ch in _VOWEL_KANA for ch in head.surface)
                is_interjection = bool(head.pos) and head.pos[0] in {"感動詞", "副詞"}
                is_next_filler = bool(next_m.pos) and next_m.pos[0] in {"感動詞", "接頭辞", "補助記号"}
                if is_pure_vowels or is_interjection or is_next_filler:
                    head = Morpheme(
                        surface=head.surface + next_m.surface,
                        lemma=head.lemma,
                        reading=head.reading + next_m.reading,
                        pos=("感動詞", "フィラー", "*", "*", "*", "*") if is_pure_vowels else head.pos,
                        start=head.start,
                        end=next_m.end,
                        normalized=head.normalized,
                        is_oov=head.is_oov or next_m.is_oov,
                    )
                    j += 1
                    continue

            # Case D: Interjection fragment ending with small kana/vowel followed by another fragment
            if (bool(head.pos) and head.pos[0] == "感動詞") and (bool(next_m.pos) and next_m.pos[0] in {"感動詞", "補助記号"}):
                if any(ch in _SMALL_KANA or ch in _VOWEL_KANA for ch in head.surface) and any(ch in _SMALL_KANA or ch in _VOWEL_KANA for ch in next_m.surface):
                    head = Morpheme(
                        surface=head.surface + next_m.surface,
                        lemma=head.lemma,
                        reading=head.reading + next_m.reading,
                        pos=head.pos,
                        start=head.start,
                        end=next_m.end,
                        normalized=head.normalized,
                        is_oov=head.is_oov or next_m.is_oov,
                    )
                    j += 1
                    continue

            break

        collapsed.append(head)
        i = j

    return collapsed


def merge_morphemes(
    morphemes: list[Morpheme],
    extra_vocab: set[str] | None = None,
) -> list[Morpheme]:
    """Merge predicate and auxiliary chains, prefixes, and suffixes while preserving grammar boundaries."""
    vocab = _get_openjlpt_vocab()
    if extra_vocab:
        vocab = vocab | extra_vocab

    morphemes = _collapse_elongations_and_symbols(morphemes)

    result: list[Morpheme] = []
    index = 0
    while index < len(morphemes):
        head = morphemes[index]

        # 1. Prefix merge: 接頭辞 (お/ご/御) + following noun/adjective/verb-stem unit
        if _is_prefix(head) and index + 1 < len(morphemes):
            next_m = morphemes[index + 1]
            if not _is_separated(next_m) and (
                _is_noun(next_m) or _is_adjective(next_m) or _is_verb_renyoukei(next_m)
            ):
                merged_surface = head.surface + next_m.surface
                merged_reading = head.reading + next_m.reading
                merged_end = next_m.end
                is_oov = head.is_oov or next_m.is_oov

                if _is_verb_renyoukei(next_m):
                    # Honorific お/ご + verb stem (e.g. お + 願い -> お願い, never お願う / 願いする)
                    merged_pos: tuple[str, ...] = ("名詞", "普通名詞", "サ変可能", "*", "*", "*")
                    merged_normalized = merged_surface
                    lemma = merged_surface
                    end = index + 2
                else:
                    base_lemma = f"{head.surface}{next_m.lemma}"
                    merged_pos = next_m.pos
                    merged_normalized = head.normalized + next_m.normalized

                    end = index + 2
                    has_kinship_suffix = False
                    while end < len(morphemes) and _is_suffix(morphemes[end]):
                        suf = morphemes[end]
                        if suf.surface in _PERSON_PLURAL_SUFFIXES:
                            has_kinship_suffix = True
                        merged_surface += suf.surface
                        merged_reading += suf.reading
                        merged_end = suf.end
                        merged_normalized += suf.normalized
                        is_oov = is_oov or suf.is_oov
                        end += 1

                    if has_kinship_suffix and next_m.surface in _HONORIFIC_KINSHIP_READINGS:
                        kin_reading = _HONORIFIC_KINSHIP_READINGS[next_m.surface]
                        suf_reading = "".join(m.reading for m in morphemes[index + 2 : end])
                        merged_reading = f"{head.reading}{kin_reading}{suf_reading}"

                    if merged_surface in vocab:
                        lemma = merged_surface
                    elif has_kinship_suffix and merged_surface.startswith(("お", "ご")):
                        lemma = merged_surface
                    elif base_lemma in vocab:
                        lemma = base_lemma
                    elif next_m.lemma in vocab:
                        lemma = next_m.lemma
                    else:
                        lemma = base_lemma
                result.append(
                    Morpheme(
                        surface=merged_surface,
                        lemma=lemma,
                        reading=merged_reading,
                        pos=merged_pos,
                        start=head.start,
                        end=merged_end,
                        normalized=merged_normalized,
                        is_oov=is_oov,
                    )
                )
                index = end
                continue

        # 2. Suffix / zero-particle recovery: noun + auxiliary た (e.g. 爪割れ + た -> 爪 + 割れた)
        if _is_noun(head) and index + 1 < len(morphemes) and morphemes[index + 1].lemma == "た":
            recovered = False
            for k in range(1, len(head.surface)):
                p1 = head.surface[:k]
                p2 = head.surface[k:]
                cand_verb = p2 + morphemes[index + 1].surface
                deinf = [c.term for c in deinflect(cand_verb) if c.term in vocab and c.term != cand_verb]
                if p1 in vocab and deinf:
                    m1 = Morpheme(
                        surface=p1,
                        lemma=p1,
                        reading=p1,
                        pos=head.pos,
                        start=head.start,
                        end=head.start + len(p1),
                        normalized=p1,
                        is_oov=False,
                    )
                    m2 = Morpheme(
                        surface=cand_verb,
                        lemma=deinf[0],
                        reading=cand_verb,
                        pos=("動詞", "一般", "*", "*", "一段", "終止形-一般"),
                        start=head.start + len(p1),
                        end=morphemes[index + 1].end,
                        normalized=deinf[0],
                        is_oov=False,
                    )
                    result.append(m1)
                    result.append(m2)
                    index += 2
                    recovered = True
                    break
            if recovered:
                continue

        # 3. Prolonged sound mark / casual elongated speech merging (e.g. ありがと + ー + う -> ありがとーう)
        if (
            index + 1 < len(morphemes)
            and not _is_separated(head)
            and (
                morphemes[index + 1].surface in _PROLONGED_MARKS
                or (bool(morphemes[index + 1].pos) and morphemes[index + 1].pos[0] in {"補助記号", "記号"} and morphemes[index + 1].surface in _PROLONGED_MARKS)
            )
        ):
            end = index + 1
            while end < len(morphemes) and (
                morphemes[end].surface in _PROLONGED_MARKS
                or (bool(morphemes[end].pos) and morphemes[end].pos[0] in {"補助記号", "記号"} and morphemes[end].surface in _PROLONGED_MARKS)
            ):
                end += 1
            if end < len(morphemes) and morphemes[end].surface in {"あ", "い", "う", "え", "お", "ア", "イ", "ウ", "エ", "オ", "ぁ", "ぃ", "ぅ", "ぇ", "ぉ"}:
                end += 1

            tail = morphemes[index + 1 : end]
            cand_surface = head.surface + "".join(m.surface for m in tail)
            norm_surface = cand_surface.replace("ー", "").replace("〜", "").replace("～", "").replace("―", "").replace("‐", "")
            lemma = None
            if cand_surface in vocab:
                lemma = cand_surface
            elif norm_surface in vocab:
                lemma = norm_surface
            elif (head.surface + "う") in vocab:
                lemma = head.surface + "う"
            elif (head.surface + "い") in vocab:
                lemma = head.surface + "い"
            elif head.lemma in vocab:
                lemma = head.lemma
            else:
                lemma = head.lemma or cand_surface

            result.append(_merged(head, tail, lemma=lemma))
            index = end
            continue

        # 3b. Emphatic gemination / elongation across 2-3 morphemes (e.g. すっ + ごー + い -> すっごーい, lemma すごい)
        if not _is_separated(head) and (
            "っ" in head.surface
            or any(ch in _PROLONGED_MARKS for ch in head.surface)
            or (index + 1 < len(morphemes) and any(ch in _PROLONGED_MARKS for ch in morphemes[index + 1].surface))
        ):
            matched_emphatic = False
            for span in (3, 2):
                if index + span <= len(morphemes):
                    tail = morphemes[index + 1 : index + span]
                    if any(_is_separated(m) for m in tail):
                        continue
                    cand_surface = head.surface + "".join(m.surface for m in tail)
                    norm_no_prolong = "".join(ch for ch in cand_surface if ch not in _PROLONGED_MARKS)
                    norm_no_sokuon = norm_no_prolong.replace("っ", "")
                    if norm_no_prolong in vocab:
                        result.append(_merged(head, tail, lemma=norm_no_prolong, normalized=norm_no_prolong))
                        index += span
                        matched_emphatic = True
                        break
                    if norm_no_sokuon != norm_no_prolong and norm_no_sokuon in vocab:
                        result.append(_merged(head, tail, lemma=norm_no_sokuon, normalized=norm_no_sokuon))
                        index += span
                        matched_emphatic = True
                        break
            if matched_emphatic:
                continue

        # 3c. Colloquial e-row + ー adjective contractions (e.g. や + べ + ー -> やべー/やばい, 痛 + てー -> 痛てー/痛い)
        if not _is_separated(head) and index + 1 < len(morphemes):
            matched_slang = False
            for span in (3, 2):
                if index + span <= len(morphemes):
                    tail = morphemes[index + 1 : index + span]
                    if any(_is_separated(m) for m in tail):
                        continue
                    cand_surface = head.surface + "".join(m.surface for m in tail)
                    base_cand = cand_surface.rstrip("っッ")
                    if len(base_cand) >= 3 and base_cand.endswith("ー") and base_cand[-2] in _SLANG_EROW_TO_ADJ_ENDINGS:
                        stem = base_cand[:-2]
                        for ending in _SLANG_EROW_TO_ADJ_ENDINGS[base_cand[-2]]:
                            cand_adj = stem + ending
                            if cand_adj in vocab or cand_adj in _SLANG_ADJ_EXTRA_VOCAB:
                                m_slang = _merged(head, tail, lemma=cand_adj, normalized=cand_adj)
                                slang_reading = (
                                    "イ" + "".join(m.reading for m in tail)
                                    if head.surface == "痛" and head.reading == "ツウ"
                                    else m_slang.reading
                                )
                                result.append(
                                    Morpheme(
                                        surface=m_slang.surface,
                                        lemma=m_slang.lemma,
                                        reading=slang_reading,
                                        pos=("形容詞", "一般", "*", "*", "形容詞", "終止形-一般"),
                                        start=m_slang.start,
                                        end=m_slang.end,
                                        normalized=m_slang.normalized,
                                        is_oov=m_slang.is_oov,
                                    )
                                )
                                index += span
                                matched_slang = True
                                break
                        if matched_slang:
                            break
            if matched_slang:
                continue

        # 4. Known compound expressions in vocab and compound particles/grammar (e.g. これ + から -> これから, か + な -> かな)
        if (
            index + 1 < len(morphemes)
            and head.surface == "なん"
            and _is_pronoun(head)
            and morphemes[index + 1].surface == "で"
        ):
            tail_de = morphemes[index + 1]
            result.append(
                Morpheme(
                    surface="なんで",
                    lemma="何で",
                    reading="ナンデ",
                    pos=("副詞", "一般", "*", "*", "*", "*"),
                    start=head.start,
                    end=tail_de.end,
                    normalized="何で",
                    is_oov=head.is_oov or tail_de.is_oov,
                )
            )
            index += 2
            continue
        # Explanatory copula: な (助動詞) + ん (準体助詞) + だ/だー/です/だろ/だろう -> なんだ/なんだー/なんです
        if (
            index + 2 < len(morphemes)
            and head.surface == "な"
            and bool(head.pos)
            and head.pos[0] == "助動詞"
            and morphemes[index + 1].surface == "ん"
            and bool(morphemes[index + 1].pos)
            and morphemes[index + 1].pos[0] == "助詞"
            and bool(morphemes[index + 2].pos)
            and morphemes[index + 2].pos[0] == "助動詞"
        ):
            m1, m2 = morphemes[index + 1], morphemes[index + 2]
            da_base = m2.surface.rstrip("".join(_PROLONGED_MARKS))
            if da_base in {"だ", "です", "だろ", "だろう"}:
                surf = head.surface + m1.surface + m2.surface
                lemma = "なんです" if da_base == "です" else "なんだ"
                result.append(
                    Morpheme(
                        surface=surf,
                        lemma=lemma,
                        reading=(head.reading or "") + (m1.reading or "") + (m2.reading or ""),
                        pos=("助動詞", "*", "*", "*", "*", "*"),
                        start=head.start,
                        end=m2.end,
                        normalized=lemma,
                        is_oov=head.is_oov or m1.is_oov or m2.is_oov,
                    )
                )
                index += 3
                continue
        # Explanatory: ん (準体助詞) + だ/だー/です/だろ/だろう -> んだ/んだー/んです
        if (
            index + 1 < len(morphemes)
            and head.surface == "ん"
            and bool(head.pos)
            and head.pos[0] == "助詞"
            and bool(morphemes[index + 1].pos)
            and morphemes[index + 1].pos[0] == "助動詞"
        ):
            m1 = morphemes[index + 1]
            da_base = m1.surface.rstrip("".join(_PROLONGED_MARKS))
            if da_base in {"だ", "です", "だろ", "だろう"}:
                surf = head.surface + m1.surface
                lemma = "んです" if da_base == "です" else "んだ"
                result.append(
                    Morpheme(
                        surface=surf,
                        lemma=lemma,
                        reading=(head.reading or "") + (m1.reading or ""),
                        pos=("助動詞", "*", "*", "*", "*", "*"),
                        start=head.start,
                        end=m1.end,
                        normalized=lemma,
                        is_oov=head.is_oov or m1.is_oov,
                    )
                )
                index += 2
                continue
        if (
            index + 2 < len(morphemes)
            and not _is_separated(head)
            and not _is_separated(morphemes[index + 1])
            and not _is_separated(morphemes[index + 2])
        ):
            cand_triple = head.surface + morphemes[index + 1].surface + morphemes[index + 2].surface
            cand_triple_base = cand_triple.rstrip("".join(_PROLONGED_MARKS | _SMALL_KANA))
            is_inflected_predicate = _is_predicate(head) and head.surface != head.lemma
            if not is_inflected_predicate and (cand_triple in vocab or cand_triple_base in _COMPOUND_PARTICLES):
                tail = [morphemes[index + 1], morphemes[index + 2]]
                lemma_triple = cand_triple_base if cand_triple_base in _COMPOUND_PARTICLES else cand_triple
                result.append(_merged(head, tail, lemma=lemma_triple))
                index += 3
                continue

        if (
            index + 1 < len(morphemes)
            and not _is_separated(head)
            and not _is_separated(morphemes[index + 1])
        ):
            cand_pair = head.surface + morphemes[index + 1].surface
            cand_pair_base = cand_pair.rstrip("".join(_PROLONGED_MARKS | _SMALL_KANA))
            is_inflected_predicate = _is_predicate(head) and head.surface != head.lemma
            is_broken_particle = head.surface in {"んだ", "んだっ"} and cand_pair in {"んだって", "んだから"}
            if not is_inflected_predicate and not is_broken_particle and (cand_pair in vocab or cand_pair_base in _COMPOUND_PARTICLES):
                tail = [morphemes[index + 1]]
                lemma_pair = cand_pair_base if cand_pair_base in _COMPOUND_PARTICLES else cand_pair
                merged_pair = _merged(head, tail, lemma=lemma_pair)
                if _is_noun(head) and tail[0].surface == "に" and cand_pair in vocab:
                    merged_pair = Morpheme(
                        surface=merged_pair.surface,
                        lemma=merged_pair.lemma,
                        reading=merged_pair.reading,
                        pos=("副詞", "一般", "*", "*", "*", "*"),
                        start=merged_pair.start,
                        end=merged_pair.end,
                        normalized=merged_pair.normalized,
                        is_oov=merged_pair.is_oov,
                    )
                result.append(merged_pair)
                index += 2
                continue

        # 3c. All-kana te-form verb split by Sudachi as <1-kana> + って + <auxiliary verb>
        # e.g. カメラ か って もらった -> カメラ かって もらった
        if (
            index + 2 < len(morphemes)
            and len(head.surface) == 1
            and "\u3041" <= head.surface <= "\u3096"
            and bool(head.pos)
            and head.pos[0] in {"助詞", "名詞"}
            and morphemes[index + 1].surface == "って"
            and bool(morphemes[index + 2].pos)
            and morphemes[index + 2].pos[0] == "動詞"
            and morphemes[index + 2].lemma in _AUXILIARY_VERBS
        ):
            te_m = morphemes[index + 1]
            cand_surface = head.surface + te_m.surface
            _TE_LEMMA_HINTS = {"か": "かう", "あ": "あう", "と": "とる", "ま": "まつ", "よ": "よる", "し": "しる", "や": "やる", "の": "のる"}
            cand_lemma = _TE_LEMMA_HINTS.get(head.surface, cand_surface)
            merged_te = _merged(head, [te_m], lemma=cand_lemma, normalized=cand_lemma)
            result.append(
                Morpheme(
                    surface=merged_te.surface,
                    lemma=merged_te.lemma,
                    reading=merged_te.reading,
                    pos=("動詞", "一般", "*", "*", "*", "*"),
                    start=merged_te.start,
                    end=merged_te.end,
                    normalized=merged_te.normalized,
                    is_oov=merged_te.is_oov,
                )
            )
            index += 2
            continue

        # 4. Katakana loanword merging (e.g. スマート + フォン -> スマートフォン)
        if _is_katakana_word(head):
            end = index + 1
            while end < len(morphemes) and _is_katakana_word(morphemes[end]):
                end += 1
            if end > index + 1:
                tail = morphemes[index + 1 : end]
                cand_surface = head.surface + "".join(m.surface for m in tail)
                cand_normalized = head.normalized + "".join(m.normalized for m in tail)
                result.append(_merged(head, tail, lemma=cand_surface, normalized=cand_surface))
                index = end
                continue

        # 4b. Numeral + Counter (e.g. ２０２６ + 年 -> ２０２６年, lemma 2026年)
        if (
            index + 1 < len(morphemes)
            and bool(head.pos)
            and len(head.pos) >= 2
            and head.pos[0] == "名詞"
            and head.pos[1] == "数詞"
            and bool(morphemes[index + 1].pos)
            and morphemes[index + 1].pos[0] in {"名詞", "接尾辞"}
            and (
                (len(morphemes[index + 1].pos) >= 3 and morphemes[index + 1].pos[2] == "助数詞可能")
                or (len(morphemes[index + 1].pos) >= 2 and morphemes[index + 1].pos[1] == "助数詞")
            )
        ):
            counter_m = morphemes[index + 1]
            cand_surface = head.surface + counter_m.surface
            norm_num = unicodedata.normalize("NFKC", cand_surface)
            result.append(_merged(head, [counter_m], lemma=norm_num, normalized=norm_num))
            index += 2
            continue

        # 5. Consecutive noun merging (compound nouns like 地域社会, 高齢者, 情報共有, 個人情報)
        _head_is_adv_noun = len(head.pos) >= 3 and head.pos[2] == "副詞可能"
        if (
            _is_noun(head)
            and not _is_separated(head)
            and not _head_is_adv_noun
            and head.surface not in _GENERIC_FORMAL_NOUNS
        ):
            is_proper = _is_proper_noun(head)
            end = index + 1
            saw_suffix = False
            while end < len(morphemes) and not _is_separated(morphemes[end]):
                curr = morphemes[end]
                if _is_suffix(curr):
                    saw_suffix = True
                    end += 1
                    break
                elif (
                    not is_proper
                    and not saw_suffix
                    and _is_noun(curr)
                    and not _is_proper_noun(curr)
                    and not _is_pronoun(curr)
                    and not (len(curr.pos) >= 3 and curr.pos[2] == "副詞可能")
                    and curr.surface not in _GENERIC_FORMAL_NOUNS
                    and (
                        (head.surface + curr.surface) in vocab
                        or (len(head.surface) >= 2 and len(curr.surface) >= 2)
                    )
                ):
                    end += 1
                else:
                    break
            if end > index + 1:
                tail = morphemes[index + 1 : end]
                cand_surface = head.surface + "".join(m.surface for m in tail)
                if any(m.surface in _PERSON_PLURAL_SUFFIXES for m in tail):
                    cand_lemma = cand_surface if cand_surface in vocab else head.lemma
                else:
                    cand_lemma = cand_surface
                result.append(_merged(head, tail, lemma=cand_lemma, normalized=cand_surface))
                index = end
                continue

        # 7. Adjective stem + しい / い (e.g. 美味 + しい -> 美味しい)
        if (
            index + 1 < len(morphemes)
            and not _is_separated(head)
            and morphemes[index + 1].surface in {"しい", "い"}
        ):
            next_m = morphemes[index + 1]
            cand_surface = head.surface + next_m.surface
            if cand_surface in vocab:
                merged_adj = Morpheme(
                    surface=cand_surface,
                    lemma=cand_surface,
                    reading=head.reading + next_m.reading,
                    pos=("形容詞", "一般", "*", "*", "形容詞", "終止形-一般"),
                    start=head.start,
                    end=next_m.end,
                    normalized=cand_surface,
                    is_oov=head.is_oov or next_m.is_oov,
                )
                head = merged_adj
                index += 1
                end = _consume_auxiliary_tail(morphemes, index + 1, allow_nagara=False)
                if end > index + 1:
                    result.append(_merged(head, morphemes[index + 1 : end]))
                    index = end
                else:
                    result.append(head)
                    index += 1
                continue

        # 8. Existing special pattern: ...につく
        if (
            index + 2 < len(morphemes)
            and morphemes[index + 1].surface == "に"
            and morphemes[index + 2].lemma == "つく"
        ):
            end = _consume_auxiliary_tail(morphemes, index + 3, allow_nagara=False)
            if end > index + 3:
                result.append(
                    _merged(
                        head,
                        morphemes[index + 1 : end],
                        lemma=f"{head.surface}につく",
                    )
                )
                index = end
                continue

        # 9. Non-predicates / separated words
        if _is_separated(head) or not _is_predicate(head):
            result.append(head)
            index += 1
            continue

        # 10. Potential-form & archaic/causative lemma resolution for predicates (e.g. 待てる -> 待つ)
        is_obligation_ikenai = (
            head.surface == "いけ"
            and index + 1 < len(morphemes)
            and morphemes[index + 1].lemma == "ない"
            and result
            and result[-1].surface.endswith(("なきゃ", "なくちゃ", "ては", "ちゃ", "じゃ"))
        )
        pot_lemma = (
            "いけない"
            if is_obligation_ikenai
            else _resolve_potential_lemma(head.lemma, vocab, surface=head.surface)
        )
        if pot_lemma != head.lemma:
            head = Morpheme(
                surface=head.surface,
                lemma=pot_lemma,
                reading=head.reading,
                pos=head.pos,
                start=head.start,
                end=head.end,
                normalized=head.normalized,
                is_oov=head.is_oov,
            )

        # 11. Compound verbs (e.g. 見 + 間違えた -> 見間違えた, lemma 見間違える)
        if index + 1 < len(morphemes):
            next_m = morphemes[index + 1]
            head_base = _resolve_potential_lemma(head.lemma, vocab)
            next_base = _resolve_potential_lemma(next_m.lemma, vocab)
            # GUARD: Repetitions of identical verbs (e.g. 走れ走れ走れ) must not form compound verbs
            if head_base == next_base:
                result.append(head)
                index += 1
                continue
            is_lexical_v2 = (
                not _is_separated(next_m)
                and bool(next_m.pos)
                and next_m.pos[0] == "動詞"
                and (
                    next_m.lemma not in _LIGHT_COMPOUND_BLOCKLIST
                    or (head.surface + next_m.lemma in vocab)
                )
            )
            if is_lexical_v2 and (
                (bool(head.pos) and head.pos[0] == "動詞" and len(head.pos) >= 6 and head.pos[5].startswith("連用形"))
                or (head.surface + next_m.lemma in vocab)
            ):
                cand_verb_lemma = head.surface + next_m.lemma
                end = _consume_auxiliary_tail(morphemes, index + 2)
                tail = morphemes[index + 1 : end]
                result.append(_merged(head, tail, lemma=cand_verb_lemma))
                index = end
                continue

        # 12. Merge auxiliary chains for predicates (including contractions and ながら)
        end = _consume_auxiliary_tail(morphemes, index + 1)

        if end > index + 1:
            result.append(_merged(head, morphemes[index + 1 : end]))
            index = end
        else:
            result.append(head)
            index += 1

    return result
