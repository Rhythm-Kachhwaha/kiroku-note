"""Tests for morpheme merging rules and lemma normalization."""
from __future__ import annotations

import pytest

from app.services.tokenizers.base import Morpheme
from app.services.tokenizers.merge import merge_morphemes
from app.services.tokenizers.sudachi import get_sudachi_tokenizer


@pytest.fixture(scope="module")
def sudachi():
    return get_sudachi_tokenizer("small")


def test_merge_assert_table(sudachi):
    """Assert table required by Slice 9:
    お茶, お母さん, 先生たち, 待てない->待つ, 美味しい
    """
    cases = [
        ("お茶", "お茶", "お茶"),
        ("お母さん", "お母さん", "お母さん"),
        ("先生たち", "先生たち", "先生"),
        ("待てない", "待てない", "待つ"),
        ("美味しい", "美味しい", "美味しい"),
    ]
    for text, expected_surface, expected_lemma in cases:
        tokens = sudachi.tokenize(text)
        merged = merge_morphemes(tokens)
        assert len(merged) == 1, f"Expected 1 merged unit for {text}, got {merged}"
        assert merged[0].surface == expected_surface
        assert merged[0].lemma == expected_lemma


def test_adjective_stem_not_split(sudachi):
    """Verify 美味しい, 楽しい, 難しい are not split into stem + しい/い."""
    for word in ["美味しい", "楽しい", "難しい"]:
        tokens = sudachi.tokenize(word)
        merged = merge_morphemes(tokens)
        assert len(merged) == 1
        assert merged[0].surface == word
        assert merged[0].lemma == word

    # Also test handling when split morphemes are directly passed
    m_bimi = Morpheme("美味", "美味", "オイシ", ("名詞",), 0, 2, "美味")
    m_shii = Morpheme("しい", "しい", "シイ", ("接尾辞",), 2, 4, "しい")
    merged_split_bimi = merge_morphemes([m_bimi, m_shii])
    assert len(merged_split_bimi) == 1
    assert merged_split_bimi[0].surface == "美味しい"
    assert merged_split_bimi[0].lemma == "美味しい"

    m_tanoshi = Morpheme("楽し", "楽し", "タノシ", ("形容詞",), 0, 2, "楽し")
    m_i = Morpheme("い", "い", "イ", ("助動詞",), 2, 3, "い")
    merged_split_tanoshi = merge_morphemes([m_tanoshi, m_i])
    assert len(merged_split_tanoshi) == 1
    assert merged_split_tanoshi[0].surface == "楽しい"
    assert merged_split_tanoshi[0].lemma == "楽しい"

    m_muzukashi = Morpheme("難し", "難し", "ムズカシ", ("形容詞",), 0, 2, "難し")
    merged_split_muzukashi = merge_morphemes([m_muzukashi, m_i])
    assert len(merged_split_muzukashi) == 1
    assert merged_split_muzukashi[0].surface == "難しい"
    assert merged_split_muzukashi[0].lemma == "難しい"


def test_potential_form_lemma_normalization(sudachi):
    """一段 potential of godan verbs in vocab normalize to godan base."""
    cases = [
        ("読める", "読む"),
        ("話せる", "話す"),
        ("行けない", "行く"),
        ("買えない", "買う"),
    ]
    for text, expected_lemma in cases:
        tokens = sudachi.tokenize(text)
        merged = merge_morphemes(tokens)
        assert len(merged) == 1
        assert merged[0].lemma == expected_lemma


def test_contraction_merges_including_inflected_forms(sudachi):
    """てる/でる/ちゃう/じゃう contractions merge cleanly across inflections."""
    cases = [
        ("歩いてる", "歩いてる", "歩く"),
        ("歩いてた", "歩いてた", "歩く"),
        ("歩いてたら", "歩いてたら", "歩く"),
        ("飲んでる", "飲んでる", "飲む"),
        ("飲んでた", "飲んでた", "飲む"),
        ("飲んでたら", "飲んでたら", "飲む"),
        ("食べちゃう", "食べちゃう", "食べる"),
        ("食べちゃった", "食べちゃった", "食べる"),
        ("食べちゃって", "食べちゃって", "食べる"),
        ("食べちゃったら", "食べちゃったら", "食べる"),
        ("飲んじゃう", "飲んじゃう", "飲む"),
        ("飲んじゃった", "飲んじゃった", "飲む"),
        ("飲んじゃって", "飲んじゃって", "飲む"),
        ("飲んじゃったら", "飲んじゃったら", "飲む"),
    ]
    for text, expected_surface, expected_lemma in cases:
        merged = merge_morphemes(sudachi.tokenize(text))
        assert len(merged) == 1, f"Expected 1 token for {text}, got {merged}"
        assert merged[0].surface == expected_surface
        assert merged[0].lemma == expected_lemma


def test_honorific_prefixes_and_suru_nouns(sudachi):
    """Honorific お/ご + suru-nouns never produce fake lemmas like 願いする or お願う."""
    merged_onegaishimasu = merge_morphemes(sudachi.tokenize("お願いします"))
    assert [(m.surface, m.lemma) for m in merged_onegaishimasu] == [
        ("お願い", "お願い"),
        ("します", "する"),
    ]
    assert all("願いする" not in m.lemma and "お願う" not in m.lemma for m in merged_onegaishimasu)

    merged_itasu = merge_morphemes(sudachi.tokenize("お願いいたします"))
    assert [(m.surface, m.lemma) for m in merged_itasu] == [
        ("お願い", "お願い"),
        ("いたします", "いたす"),
    ]

    merged_denwa = merge_morphemes(sudachi.tokenize("お電話します"))
    assert [(m.surface, m.lemma) for m in merged_denwa] == [
        ("お電話", "電話"),
        ("します", "する"),
    ]

    merged_renraku = merge_morphemes(sudachi.tokenize("ご連絡します"))
    assert [(m.surface, m.lemma) for m in merged_renraku] == [
        ("ご連絡", "連絡"),
        ("します", "する"),
    ]


def test_auxiliary_suffixes_stay_separable(sudachi):
    """らしい, そう, みたい, なさい stay separable grammar tokens."""
    merged_rashii = merge_morphemes(sudachi.tokenize("食べさせられたくなかったらしい"))
    assert [(m.surface, m.lemma) for m in merged_rashii] == [
        ("食べさせられたくなかった", "食べる"),
        ("らしい", "らしい"),
    ]

    merged_sou = merge_morphemes(sudachi.tokenize("雨が降りそうだ"))
    assert [(m.surface, m.lemma) for m in merged_sou] == [
        ("雨", "雨"),
        ("が", "が"),
        ("降り", "降る"),
        ("そう", "そう"),
        ("だ", "だ"),
    ]

    merged_mitai = merge_morphemes(sudachi.tokenize("学生みたいだ"))
    assert [(m.surface, m.lemma) for m in merged_mitai] == [
        ("学生", "学生"),
        ("みたい", "みたい"),
        ("だ", "だ"),
    ]

    merged_genki_sou = merge_morphemes(sudachi.tokenize("元気そう"))
    assert [(m.surface, m.lemma) for m in merged_genki_sou] == [
        ("元気", "元気"),
        ("そう", "そう"),
    ]

    merged_shinasai = merge_morphemes(sudachi.tokenize("しなさい"))
    assert [(m.surface, m.lemma) for m in merged_shinasai] == [
        ("し", "する"),
        ("なさい", "なさる"),
    ]


def test_audit_regressions_fixed(sudachi):
    """Regression tests for tokenizer blind-audit issues (no bogus compounds, slang, auxiliaries, lemmas)."""
    # 1. Generic formal nouns must not merge into bogus compounds like こと気
    m_ki = merge_morphemes(sudachi.tokenize("そんなこと気にするな"))
    surfaces_ki = [m.surface for m in m_ki]
    assert "こと気" not in surfaces_ki
    assert "こと" in surfaces_ki and "気" in surfaces_ki

    # 2. Honorific kinship readings & lemmas
    m_haha = merge_morphemes(sudachi.tokenize("お母さんのご飯"))
    assert m_haha[0].surface == "お母さん"
    assert m_haha[0].reading == "オカアサン"

    m_ane = merge_morphemes(sudachi.tokenize("お姉ちゃんにお願いする"))
    assert m_ane[0].surface == "お姉ちゃん"
    assert m_ane[0].lemma == "お姉ちゃん"
    assert m_ane[0].reading == "オネエチャン"

    # 3. 勉強していた must not be a hardcoded Noun
    m_study = merge_morphemes(sudachi.tokenize("日本語を勉強していた"))
    assert "勉強していた" not in [m.surface for m in m_study]

    # 4. Obligation いけない must not rewrite to いく
    m_ikenai = merge_morphemes(sudachi.tokenize("行かなきゃいけない"))
    assert [(m.surface, m.lemma) for m in m_ikenai] == [
        ("行かなきゃ", "行く"),
        ("いけない", "いけない"),
    ]

    # 5. Archaic ずる -> じる and causative-split lemmas
    m_believe = merge_morphemes(sudachi.tokenize("そんなの信じられない"))
    assert any(m.lemma == "信じる" for m in m_believe)

    m_drink = merge_morphemes(sudachi.tokenize("お酒を飲まされた"))
    assert any(m.lemma == "飲む" for m in m_drink)

    # 6. 〜なくちゃ merges onto the verb
    m_naku = merge_morphemes(sudachi.tokenize("もう帰らなくちゃ"))
    assert ("帰らなくちゃ", "帰る") in [(m.surface, m.lemma) for m in m_naku]

    # 7. Colloquial e-row slang elongations
    m_slang = merge_morphemes(sudachi.tokenize("すげーやべー痛てー"))
    slang_pairs = [(m.surface, m.lemma) for m in m_slang]
    assert ("やべー", "やばい") in slang_pairs
    assert ("痛てー", "痛い") in slang_pairs

    # 8. Compound particles のかい / んかい
    m_q = merge_morphemes(sudachi.tokenize("行くのかい？行くんかい"))
    q_surfaces = [m.surface for m in m_q]
    assert "のかい" in q_surfaces
    assert "んかい" in q_surfaces

    # 9. Auxiliary verbs ていく / てみる / てしまう
    for sent, exp in [
        ("歩いていく", ("歩いていく", "歩く")),
        ("食べてみる", ("食べてみる", "食べる")),
        ("落としてしまう", ("落としてしまう", "落とす")),
    ]:
        res = merge_morphemes(sudachi.tokenize(sent))
        assert exp in [(m.surface, m.lemma) for m in res], f"Expected {exp} in {res}"

    # 10. 先に should be 副詞, not 名詞
    m_saki = merge_morphemes(sudachi.tokenize("先に読んどく"))
    assert m_saki[0].surface == "先に"
    assert m_saki[0].pos[0] == "副詞"

    # 11. Re-audit fixes: 痛てー reading/POS, やべー POS, なんで, 待ってよぉ, 忘れないで, てか, のかな
    assert ("痛てー", "痛い", "イテー", "形容詞") in [(m.surface, m.lemma, m.reading, m.pos[0]) for m in m_slang]
    assert ("やべー", "やばい", "ヤベー", "形容詞") in [(m.surface, m.lemma, m.reading, m.pos[0]) for m in m_slang]

    m_nande = merge_morphemes(sudachi.tokenize("なんでそんなこと言うの"))
    assert (m_nande[0].surface, m_nande[0].lemma, m_nande[0].pos[0]) == ("なんで", "何で", "副詞")

    m_matte = merge_morphemes(sudachi.tokenize("待ってよぉ"))
    assert [m.surface for m in m_matte] == ["待って", "よぉ"]

    m_naide = merge_morphemes(sudachi.tokenize("忘れないで"))
    assert [(m.surface, m.lemma) for m in m_naide] == [("忘れないで", "忘れる")]

    m_teka = merge_morphemes(sudachi.tokenize("てか、どうしたの？"))
    assert m_teka[0].surface == "てか"

    m_nokana = merge_morphemes(sudachi.tokenize("言っちゃっていいのかな"))
    assert "のかな" in [m.surface for m in m_nokana]

    # 12. Explanatory copula な+ん+だー / ん+だー / な+ん+です -> なんだー / んだー / なんです
    m_nanda = merge_morphemes(sudachi.tokenize("あれなんだー？"))
    assert [m.surface for m in m_nanda] == ["あれ", "なんだー", "？"]

    m_nandesu = merge_morphemes(sudachi.tokenize("そうなんです"))
    assert "なんです" in [m.surface for m in m_nandesu]

    # 13. Real manga dialogue batch: elongated slang + っ, よっ boundary, elongated compound particles
    m_yabee = merge_morphemes(sudachi.tokenize("やべーっ"))
    assert [(m.surface, m.lemma) for m in m_yabee] == [("やべーっ", "やばい")]

    m_shiranaiyo = merge_morphemes(sudachi.tokenize("しらないよっ"))
    assert [m.surface for m in m_shiranaiyo] == ["しらない", "よっ"]

    m_noka = merge_morphemes(sudachi.tokenize("いくのかー？"))
    assert [(m.surface, m.lemma) for m in m_noka] == [("いく", "いく"), ("のかー", "のか"), ("？", "?")]

    m_kamo = merge_morphemes(sudachi.tokenize("そうかもー"))
    assert [(m.surface, m.lemma) for m in m_kamo] == [("そう", "そう"), ("かもー", "かも")]

    m_nani = merge_morphemes(sudachi.tokenize("なにしてんだろう…"))
    assert [m.surface for m in m_nani] == ["なに", "して", "んだろう", "…"]

    m_tabecha = merge_morphemes(sudachi.tokenize("食べちゃったの！？"))
    assert [(m.surface, m.lemma) for m in m_tabecha] == [("食べちゃった", "食べる"), ("の", "の"), ("！", "!"), ("？", "?")]

    # 14. Adverbial/time noun + katakana noun must not merge (きょう + リボン),
    # and all-kana te-form verb before auxiliary verb must not split as か + って
    m_ribbon = merge_morphemes(sudachi.tokenize("きょうリボンもつけてくれた！"))
    surfaces_ribbon = [m.surface for m in m_ribbon]
    assert "きょう" in surfaces_ribbon
    assert "リボン" in surfaces_ribbon
    assert "きょうリボン" not in surfaces_ribbon

    m_katte = merge_morphemes(sudachi.tokenize("カメラかってもらった！！"))
    surfaces_katte = [m.surface for m in m_katte]
    assert "か" not in surfaces_katte
    assert "って" not in surfaces_katte
    assert any(s in surfaces_katte for s in ("かって", "かってもらった"))
