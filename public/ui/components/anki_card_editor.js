/**
 * Kiroku Anki Card Editor Mode — Full-Screen Sumi & Washi Neo-Tactile Studio
 * Visual Studio + Presets + Field Ordering + Advanced HTML/CSS + Live Preview
 */
import { apiClient } from '../services/api_client.js';

const SAMPLE_CARD = {
  Word: '食べる',
  Reading: 'たべる',
  Furigana: '食[た]べる',
  WordType: 'Ichidan verb',
  JLPT: 'N5',
  Hint: 'Verb — daily action',
  Meaning: '<div><b>1.</b> to eat (Ichidan verb, transitive)</div><div><b>2.</b> to live on (e.g. a salary); to make a living</div>',
  Sentence: '毎日美味しいご飯を<b>食べる</b>のが楽しみです。',
  SentenceFurigana: '毎日[まいにち]美味[おい]しいご飯[はん]を<b>食[た]べる</b>のが楽[たの]しみです。',
  SentenceTranslation: 'I look forward to eating delicious meals every day.',
  KanjiBreakdown: '<div class="kn-kanji-header"><span class="kn-kanji-char">食</span></div><div><b>On:</b> ショク, ジキ &nbsp;|&nbsp; <b>Kun:</b> た.べる, く.う</div><div>eat, food</div>',
  Image: '<div class="kae-sample-img">Sample Scene Image</div>',
  Notes: 'Common JLPT N5 verb',
  Tags: 'kiroku anime-mining',
};

const ALL_FIELDS = ['Word', 'WordType', 'JLPT', 'Reading', 'Hint', 'Sentence', 'SentenceTranslation', 'Meaning', 'KanjiBreakdown', 'Image', 'Notes', 'Tags'];

const SVG_ICONS = {
  close: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"><path d="M18 6L6 18M6 6l12 12"/></svg>',
  flip: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"><path d="M3 12a9 9 0 0 1 15.5-6.36L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.36L3 16"/><path d="M3 21v-5h5"/></svg>',
  desktop: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  mobile: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="2" width="12" height="20" rx="2"/><path d="M12 18h.01"/></svg>',
  sync: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>',
  save: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>',
  grip: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" opacity="0.55"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>',
};

function renderMustachePreview(template, data) {
  let out = String(template || '');
  out = out.replace(/\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_, key, inner) => (data[key] ? inner : ''));
  out = out.replace(/\{\{\^(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_, key, inner) => (!data[key] ? inner : ''));
  out = out.replace(/\{\{furigana:(\w+)\}\}/g, (_, key) => {
    const val = String(data[key] || '');
    return val.replace(/([^\s[\]<>]+)\[([^\]]+)\]/g, '<ruby>$1<rt>$2</rt></ruby>');
  });
  out = out.replace(/\{\{(\w+)\}\}/g, (_, key) => (data[key] !== undefined ? String(data[key]) : ''));
  return out;
}

function renderFieldBlock(field, furiganaMode) {
  if (field === 'Word') {
    if (furiganaMode === 'hover') {
      return "{{#Furigana}}<div class='kiroku-word kiroku-furi-hover'>{{furigana:Furigana}}</div>{{/Furigana}}{{^Furigana}}<div class='kiroku-word'>{{Word}}</div>{{/Furigana}}";
    }
    if (furiganaMode === 'always') {
      return "{{#Furigana}}<div class='kiroku-word'>{{furigana:Furigana}}</div>{{/Furigana}}{{^Furigana}}<div class='kiroku-word'>{{Word}}</div>{{/Furigana}}";
    }
    return "<div class='kiroku-word'>{{Word}}</div>";
  }
  if (field === 'Reading') return "{{#Reading}}<div class='kiroku-reading'>{{Reading}}</div>{{/Reading}}";
  if (field === 'WordType') return "{{#WordType}}<span class='kiroku-badge kiroku-badge-pos'>{{WordType}}</span>{{/WordType}}";
  if (field === 'JLPT') return "{{#JLPT}}<span class='kiroku-badge kiroku-badge-jlpt'>{{JLPT}}</span>{{/JLPT}}";
  if (field === 'Hint') return "{{#Hint}}<div class='kiroku-hint'>{{Hint}}</div>{{/Hint}}";
  if (field === 'Sentence') {
    if (furiganaMode === 'hover') {
      return "{{#SentenceFurigana}}<div class='kiroku-sentence kiroku-furi-hover'>{{furigana:SentenceFurigana}}</div>{{/SentenceFurigana}}{{^SentenceFurigana}}{{#Sentence}}<div class='kiroku-sentence'>{{Sentence}}</div>{{/Sentence}}{{/SentenceFurigana}}";
    }
    if (furiganaMode === 'always') {
      return "{{#SentenceFurigana}}<div class='kiroku-sentence'>{{furigana:SentenceFurigana}}</div>{{/SentenceFurigana}}{{^SentenceFurigana}}{{#Sentence}}<div class='kiroku-sentence'>{{Sentence}}</div>{{/Sentence}}{{/SentenceFurigana}}";
    }
    return "{{#Sentence}}<div class='kiroku-sentence'>{{Sentence}}</div>{{/Sentence}}";
  }
  if (field === 'SentenceTranslation') return "{{#SentenceTranslation}}<div class='kiroku-sentence-trans'>{{SentenceTranslation}}</div>{{/SentenceTranslation}}";
  if (field === 'Meaning') return "{{#Meaning}}<div class='kiroku-meaning-box'>{{Meaning}}</div>{{/Meaning}}";
  if (field === 'KanjiBreakdown') return "{{#KanjiBreakdown}}<div class='kiroku-kanji-box'>{{KanjiBreakdown}}</div>{{/KanjiBreakdown}}";
  if (field === 'Audio') return "{{#Audio}}<div class='kiroku-audio'>{{Audio}}</div>{{/Audio}}";
  if (field === 'SentenceAudio') return "{{#SentenceAudio}}<div class='kiroku-audio kiroku-audio-sentence'>{{SentenceAudio}}</div>{{/SentenceAudio}}";
  if (field === 'Image') return "{{#Image}}<div class='kiroku-image'>{{Image}}</div>{{/Image}}";
  if (field === 'Notes') return "{{#Notes}}<div class='kiroku-notes'>{{Notes}}</div>{{/Notes}}";
  if (field === 'Tags') return "{{#Tags}}<div class='kiroku-tags'>{{Tags}}</div>{{/Tags}}";
  return `{{#${field}}}<div class='kiroku-extra'>{{${field}}}</div>{{/${field}}}`;
}

function compileVisualPreview(config) {
  if (config.customMode && config.customFrontHtml && config.customBackHtml) {
    return {
      front_html: String(config.customFrontHtml),
      back_html: String(config.customBackHtml),
      css: String(config.customCss || ''),
    };
  }
  const furiganaMode = String(config.furiganaMode || 'hover');
  const frontFields = config.frontFields || ['Word', 'Sentence', 'Audio'];
  const backFields = config.backFields || ['Word', 'Reading', 'Sentence', 'Meaning', 'Image', 'Audio', 'Notes'];
  const joinBlocks = (fields) => {
    const parts = [];
    let metaBuf = [];
    for (const f of fields) {
      if (f === 'WordType' || f === 'JLPT') {
        metaBuf.push(renderFieldBlock(f, furiganaMode));
      } else {
        if (metaBuf.length) {
          parts.push(`<div class='kiroku-meta-row'>${metaBuf.join('')}</div>`);
          metaBuf = [];
        }
        parts.push(renderFieldBlock(f, furiganaMode));
      }
    }
    if (metaBuf.length) parts.push(`<div class='kiroku-meta-row'>${metaBuf.join('')}</div>`);
    return parts.join('\n  ');
  };
  const frontInner = joinBlocks(frontFields);
  const backInner = joinBlocks(backFields);
  const css = `
:root {
  --kiroku-accent: ${config.accentColor || '#D94B38'};
  --kiroku-bg: ${config.bgColor || '#141311'};
  --kiroku-card-bg: ${config.cardBgColor || '#1C1B19'};
  --kiroku-text: ${config.textColor || '#F5F1E8'};
  --kiroku-muted: ${config.mutedColor || 'rgba(245, 241, 232, 0.65)'};
  --kiroku-font: ${config.fontFamily || "'Noto Sans JP', sans-serif"};
  --kiroku-pc-word: ${Number(config.pcWordSize || 42)}px;
  --kiroku-pc-sentence: ${Number(config.pcSentenceSize || 22)}px;
  --kiroku-pc-meaning: ${Number(config.pcMeaningSize || 15)}px;
  --kiroku-mobile-word: ${Number(config.mobileWordSize || 32)}px;
  --kiroku-mobile-sentence: ${Number(config.mobileSentenceSize || 18)}px;
  --kiroku-mobile-meaning: ${Number(config.mobileMeaningSize || 14)}px;
  --kiroku-radius: ${Number(config.borderRadius ?? 12)}px;
  --kiroku-def-max-h: ${Number(config.definitionMaxHeight || 240)}px;
}
.card { margin:0; min-height:100vh; box-sizing:border-box; padding:24px; background:var(--kiroku-bg); color:var(--kiroku-text); font-family:var(--kiroku-font); text-align:${config.alignment || 'center'}; line-height:1.6; }
.kiroku-card { max-width:680px; margin:0 auto; padding:28px 24px; background:var(--kiroku-card-bg); border-radius:var(--kiroku-radius); border:1.5px solid rgba(245,241,232,0.14); box-shadow:4px 4px 0 #0b0a09; display:flex; flex-direction:column; gap:14px; }
.kiroku-word { font-size:var(--kiroku-pc-word); font-weight:700; letter-spacing:0.02em; color:var(--kiroku-text); }
.kiroku-reading { font-size:18px; color:var(--kiroku-accent); font-weight:600; }
.kiroku-hint { font-size:13px; color:var(--kiroku-muted); font-style:italic; }
.kiroku-sentence { font-size:var(--kiroku-pc-sentence); padding:12px 14px; border-radius:8px; background:rgba(128,128,128,0.1); border:1px solid rgba(245,241,232,0.08); }
.kiroku-sentence b, .kiroku-sentence strong { color:var(--kiroku-accent); }
.kiroku-sentence-trans { font-size:14px; color:var(--kiroku-muted); margin-top:-6px; }
.kiroku-meaning-box { font-size:var(--kiroku-pc-meaning); text-align:left; max-height:var(--kiroku-def-max-h); overflow-y:auto; padding:12px 14px; border-radius:8px; background:rgba(128,128,128,0.08); border-left:3px solid var(--kiroku-accent); }
.kiroku-kanji-box { font-size:13px; text-align:left; padding:12px 14px; border-radius:8px; background:rgba(128,128,128,0.06); border:1px solid rgba(128,128,128,0.22); }
.kn-kanji-header { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px; }
.kn-kanji-char { font-size:26px; font-weight:700; color:var(--kiroku-accent); line-height:1; }
.kiroku-meta-row { display:flex; flex-wrap:wrap; align-items:center; justify-content:${config.alignment === 'left' ? 'flex-start' : 'center'}; gap:8px; }
.kn-tag, .kiroku-badge { display:inline-block; width:fit-content; align-self:${config.alignment === 'left' ? 'flex-start' : 'center'}; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:700; letter-spacing:0.03em; background:rgba(128,128,128,0.16); border:1px solid rgba(128,128,128,0.3); color:var(--kiroku-text); }
.kiroku-badge-pos { border-color:var(--kiroku-accent); color:var(--kiroku-accent); }
.kiroku-badge-jlpt { background:var(--kiroku-accent); border-color:var(--kiroku-accent); color:#141311; }
.kiroku-notes { font-size:13px; color:var(--kiroku-muted); }
.kiroku-tags { font-size:12px; color:var(--kiroku-muted); }
.kae-sample-audio { padding:5px 12px; border-radius:6px; border:1.5px solid currentColor; background:transparent; color:inherit; font-size:12px; }
.kae-sample-img { padding:18px; border-radius:8px; border:1.5px dashed rgba(128,128,128,0.45); font-size:12px; opacity:0.75; }
.kiroku-furi-hover ruby rt { opacity:0; transition:opacity 0.18s ease; }
.kiroku-furi-hover:hover ruby rt { opacity:1; }
.mobile .kiroku-word { font-size:var(--kiroku-mobile-word); }
.mobile .kiroku-sentence { font-size:var(--kiroku-mobile-sentence); }
.mobile .kiroku-meaning-box { font-size:var(--kiroku-mobile-meaning); }
`.trim();
  return {
    front_html: `<div class='kiroku-card kiroku-front'>\n  ${frontInner}\n</div>`,
    back_html: `<div class='kiroku-card kiroku-back'>\n  ${backInner}\n</div>`,
    css,
  };
}

function injectStyles() {
  if (document.getElementById('kiroku-anki-editor-styles')) return;
  const style = document.createElement('style');
  style.id = 'kiroku-anki-editor-styles';
  style.textContent = `
    .kae-screen {
      position: fixed; inset: 0; z-index: 999999;
      background: var(--ink-black, #141311);
      color: var(--warm-paper, #F5F1E8);
      display: grid; grid-template-rows: auto 1fr auto;
      font-family: var(--font-sans, system-ui, sans-serif);
      opacity: 0;
      transform: translateY(10px);
      transition: opacity 180ms var(--ease-out-expo, cubic-bezier(0.22, 1, 0.36, 1)),
                  transform 200ms var(--ease-out-expo, cubic-bezier(0.22, 1, 0.36, 1));
    }
    .kae-screen.is-open { opacity: 1; transform: translateY(0); }
    @media (prefers-reduced-motion: reduce) {
      .kae-screen { transition: none !important; }
    }
    .kae-header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 12px 24px;
      background: var(--ink-surface, #1C1B19);
      border-bottom: 1.5px solid var(--tactile-stroke, #151413);
    }
    .kae-title-group { display: flex; align-items: center; gap: 12px; }
    .kae-stamp {
      padding: 3px 8px;
      background: var(--vermilion, #D94B38);
      color: var(--warm-paper, #F5F1E8);
      border: 1.5px solid var(--tactile-stroke, #151413);
      box-shadow: 2px 2px 0 var(--tactile-stroke, #151413);
      font-family: var(--font-mono, monospace);
      font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase;
    }
    .kae-title { font-size: 15px; font-weight: 700; letter-spacing: 0.01em; }
    .kae-body { display: grid; grid-template-columns: 460px 1fr; min-height: 0; }
    .kae-controls {
      padding: 0 22px 18px; overflow-y: auto;
      background: var(--ink-surface, #1C1B19);
      border-right: 1.5px solid var(--tactile-stroke, #151413);
      display: flex; flex-direction: column; gap: 16px;
    }
    .kae-tabs {
      position: sticky; top: 0; z-index: 2;
      padding: 14px 0 10px;
      background: var(--ink-surface, #1C1B19);
      display: grid; grid-template-columns: 1fr 1fr; gap: 8px;
    }
    .kae-preset-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .kae-preset-card {
      display: flex; flex-direction: column; gap: 6px; text-align: left;
      padding: 10px; border-radius: 6px;
      background: var(--ink-black, #141311);
      border: 1.5px solid var(--slate-stroke, #4A473F);
      color: var(--warm-paper, #F5F1E8);
      cursor: pointer;
      box-shadow: 2px 2px 0 var(--tactile-stroke, #151413);
      transition: transform 120ms ease-out, border-color 120ms ease-out;
    }
    .kae-preset-card:active { transform: translate(1px, 1px); box-shadow: 1px 1px 0 var(--tactile-stroke, #151413); }
    .kae-preset-card.is-active {
      border-color: var(--vermilion, #D94B38);
      box-shadow: 3px 3px 0 var(--vermilion, #D94B38);
    }
    .kae-preset-swatches { display: flex; gap: 4px; }
    .kae-swatch { width: 14px; height: 14px; border-radius: 3px; border: 1px solid rgba(255,255,255,0.22); }
    .kae-preset-name { font-size: 11px; font-weight: 700; letter-spacing: 0.02em; }
    .kae-check {
      appearance: none; -webkit-appearance: none;
      width: 16px; height: 16px; border-radius: 4px;
      border: 1.5px solid var(--slate-stroke, #4A473F);
      background: var(--elevated-surface, #2A2926);
      display: inline-grid; place-items: center; cursor: pointer;
    }
    .kae-check:checked {
      background: var(--vermilion, #D94B38);
      border-color: var(--tactile-stroke, #151413);
    }
    .kae-check:checked::after {
      content: ''; width: 8px; height: 5px;
      border-left: 2px solid #F5F1E8; border-bottom: 2px solid #F5F1E8;
      transform: rotate(-45deg) translate(1px, -1px);
    }
    .kae-tab {
      padding: 8px 10px; border: 1.5px solid var(--slate-stroke, #4A473F);
      border-radius: 4px; background: var(--elevated-surface, #2A2926);
      color: var(--paper-muted, rgba(245,241,232,0.7));
      font-size: 11px; font-weight: 700; white-space: nowrap; cursor: pointer;
      box-shadow: 2px 2px 0 var(--tactile-stroke, #151413);
    }
    .kae-tab.is-active {
      background: var(--vermilion, #D94B38);
      border-color: var(--tactile-stroke, #151413);
      color: var(--warm-paper, #F5F1E8);
    }
    .kae-section {
      padding: 14px; border-radius: 8px;
      background: var(--elevated-surface, #2A2926);
      border: 1.5px solid var(--tactile-stroke, #151413);
      box-shadow: 3px 3px 0 var(--tactile-stroke, #151413);
      display: flex; flex-direction: column; gap: 12px;
    }
    .kae-section-title {
      font-family: var(--font-mono, monospace);
      font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em;
      color: var(--industrial-aqua, #4FBBBC);
    }
    .kae-field { display: flex; flex-direction: column; gap: 6px; font-size: 12px; color: var(--warm-paper, #F5F1E8); }
    .kae-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .kae-input, .kae-select, .kae-textarea {
      width: 100%; box-sizing: border-box;
      background: var(--ink-black, #141311);
      color: var(--warm-paper, #F5F1E8);
      border: 1.5px solid var(--slate-stroke, #4A473F);
      border-radius: 6px; padding: 8px 10px; font-size: 12px;
    }
    .kae-color-wrap {
      display: flex; align-items: center; gap: 8px;
      background: var(--ink-black, #141311);
      border: 1.5px solid var(--slate-stroke, #4A473F);
      border-radius: 6px; padding: 4px 8px;
    }
    .kae-color {
      width: 28px; height: 24px; padding: 0; border: 1.5px solid var(--tactile-stroke, #151413);
      border-radius: 4px; background: transparent; cursor: pointer;
    }
    .kae-color-hex {
      flex: 1; min-width: 0; background: transparent; border: 0; outline: none;
      font-family: var(--font-mono, monospace); font-size: 11px; color: var(--warm-paper, #F5F1E8);
    }
    .kae-textarea { font-family: var(--font-mono, monospace); min-height: 150px; resize: vertical; }
    .kae-field-list { display: flex; flex-direction: column; gap: 6px; }
    .kae-field-item {
      display: flex; align-items: center; justify-content: space-between;
      padding: 7px 10px; border-radius: 6px;
      background: var(--ink-black, #141311);
      border: 1.5px solid var(--slate-stroke, #4A473F);
      font-size: 12px;
      transition: transform 140ms var(--ease-out-expo, cubic-bezier(0.22, 1, 0.36, 1)),
                  border-color 140ms ease-out,
                  opacity 140ms ease-out;
    }
    .kae-field-item[draggable="true"] { cursor: grab; }
    .kae-field-item[draggable="true"]:active { cursor: grabbing; }
    .kae-field-item.is-dragging { opacity: 0.4; transform: scale(0.98); }
    .kae-field-item.is-drag-over {
      border-color: var(--vermilion, #D94B38);
      box-shadow: 0 -2px 0 var(--vermilion, #D94B38);
      transform: translateY(2px);
    }
    .kae-field-item label { display: flex; align-items: center; gap: 8px; cursor: pointer; }
    .kae-grip { display: inline-flex; align-items: center; pointer-events: none; }
    .kae-icon-btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      padding: 6px 10px; border-radius: 6px;
      border: 1.5px solid var(--tactile-stroke, #151413);
      background: var(--elevated-surface, #2A2926);
      color: var(--warm-paper, #F5F1E8);
      box-shadow: 2px 2px 0 var(--tactile-stroke, #151413);
      cursor: pointer; font-size: 12px; font-weight: 600;
    }
    .kae-icon-btn:active { transform: translate(1px, 1px); box-shadow: 1px 1px 0 var(--tactile-stroke, #151413); }
    .kae-icon-btn.is-active { background: var(--industrial-aqua, #4FBBBC); color: var(--ink-black, #141311); }
    .kae-preview-pane { display: flex; flex-direction: column; background: var(--pure-black, #000); min-height: 0; }
    .kae-preview-bar {
      display: flex; align-items: center; justify-content: space-between;
      padding: 12px 20px;
      background: var(--ink-surface, #1C1B19);
      border-bottom: 1.5px solid var(--tactile-stroke, #151413);
    }
    .kae-btn-group { display: flex; gap: 8px; align-items: center; }
    .kae-iframe-wrap {
      flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px; overflow: auto;
    }
    .kae-iframe {
      width: 100%; height: 100%;
      border: 1.5px solid var(--slate-stroke, #4A473F);
      border-radius: 10px; background: transparent;
      box-shadow: 6px 6px 0 var(--tactile-stroke, #151413);
      transition: width 180ms var(--ease-out-expo, cubic-bezier(0.22, 1, 0.36, 1));
    }
    .kae-iframe.is-mobile { width: 390px; }
    .kae-footer {
      display: flex; align-items: center; justify-content: space-between;
      padding: 12px 24px;
      background: var(--ink-surface, #1C1B19);
      border-top: 1.5px solid var(--tactile-stroke, #151413);
    }
    .kae-status { font-family: var(--font-mono, monospace); font-size: 12px; color: var(--paper-muted); }
    .kae-primary-btn {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 8px 16px; border-radius: 6px;
      border: 1.5px solid var(--tactile-stroke, #151413);
      background: var(--vermilion, #D94B38); color: var(--warm-paper, #F5F1E8);
      box-shadow: 3px 3px 0 var(--tactile-stroke, #151413);
      font-size: 13px; font-weight: 700; cursor: pointer;
    }
    .kae-primary-btn:active { transform: translate(1px, 1px); box-shadow: 1px 1px 0 var(--tactile-stroke, #151413); }
  `;
  document.head.appendChild(style);
}

export const KirokuAnkiCardEditor = {
  async open() {
    injectStyles();
    let data = {
      presets: {
        neo_brutalist: { label: 'Kiroku Neo-Brutalist', accentColor: '#D94B38', bgColor: '#0E0D0C', cardBgColor: '#1C1B19', textColor: '#F5F1E8', pcWordSize: 44, pcSentenceSize: 22, pcMeaningSize: 15, furiganaMode: 'hover', alignment: 'center', borderRadius: 8, definitionMaxHeight: 240, frontFields: ['Word', 'Sentence', 'Audio'], backFields: ['Word', 'Reading', 'Sentence', 'Meaning', 'Image', 'Audio', 'Notes'] },
        minimal: { label: 'Midnight Minimal', accentColor: '#4FBBBC', bgColor: '#000000', cardBgColor: '#0D0D0D', textColor: '#F5F1E8', pcWordSize: 42, pcSentenceSize: 20, pcMeaningSize: 15, furiganaMode: 'hover', alignment: 'center', borderRadius: 4, definitionMaxHeight: 220, frontFields: ['Word'], backFields: ['Word', 'Reading', 'Meaning', 'Sentence', 'Audio', 'Image', 'Notes'] },
        lapis: { label: 'Lapis Dark', accentColor: '#FF79C6', bgColor: '#161821', cardBgColor: '#1E2130', textColor: '#EEF1F7', pcWordSize: 42, pcSentenceSize: 22, pcMeaningSize: 15, furiganaMode: 'hover', alignment: 'center', borderRadius: 14, definitionMaxHeight: 240, frontFields: ['Word', 'Sentence', 'Audio'], backFields: ['Word', 'Reading', 'Sentence', 'Meaning', 'Image', 'Audio', 'Notes'] },
        terminal: { label: 'Terminal Mono', accentColor: '#13E872', bgColor: '#070B09', cardBgColor: '#0F1713', textColor: '#E2F5EA', pcWordSize: 40, pcSentenceSize: 20, pcMeaningSize: 14, furiganaMode: 'always', alignment: 'left', borderRadius: 2, definitionMaxHeight: 250, frontFields: ['Word', 'Sentence'], backFields: ['Word', 'Reading', 'Meaning', 'Sentence', 'Audio', 'Image', 'Notes', 'Tags'] },
      },
      config: { preset: 'neo_brutalist', accentColor: '#D94B38', bgColor: '#0E0D0C', cardBgColor: '#1C1B19', textColor: '#F5F1E8', pcWordSize: 44, pcSentenceSize: 22, pcMeaningSize: 15, furiganaMode: 'hover', alignment: 'center', borderRadius: 8, definitionMaxHeight: 240, frontFields: ['Word', 'Sentence', 'Audio'], backFields: ['Word', 'Reading', 'Sentence', 'Meaning', 'Image', 'Audio', 'Notes'] },
      compiled: null,
    };
    let loadError = null;
    try {
      data = await apiClient.request('/api/anki/template');
    } catch (err) {
      loadError = err.message;
    }

    let config = { ...data.config };
    let compiled = (config.customMode && data.compiled) ? { ...data.compiled } : compileVisualPreview(config);
    let activeTab = config.customMode ? 'advanced' : 'visual';
    let side = 'front';
    let viewport = 'desktop';

    const screen = document.createElement('div');
    screen.className = 'kae-screen';
    screen.setAttribute('role', 'dialog');
    screen.setAttribute('aria-label', 'Anki Card Editor');
    screen.innerHTML = `
      <div class="kae-header">
        <div class="kae-title-group">
          <span class="kae-stamp">ANKI STUDIO</span>
          <span class="kae-title">Kiroku Card Editor</span>
        </div>
        <button type="button" class="kae-icon-btn" data-kae-close aria-label="Close editor">
          ${SVG_ICONS.close}<span>Close</span>
        </button>
      </div>
      <div class="kae-body">
        <div class="kae-controls">
          <div class="kae-tabs">
            <button type="button" class="kae-tab ${activeTab === 'visual' ? 'is-active' : ''}" data-kae-tab="visual">Visual Studio</button>
            <button type="button" class="kae-tab ${activeTab === 'advanced' ? 'is-active' : ''}" data-kae-tab="advanced">Advanced HTML/CSS</button>
          </div>
          <div data-kae-panel style="display:flex;flex-direction:column;gap:14px;"></div>
        </div>
        <div class="kae-preview-pane">
          <div class="kae-preview-bar">
            <div class="kae-btn-group">
              <button type="button" class="kae-icon-btn is-active" data-kae-side="front">Front</button>
              <button type="button" class="kae-icon-btn" data-kae-side="back">Back</button>
              <button type="button" class="kae-icon-btn" data-kae-flip title="Flip card">${SVG_ICONS.flip}<span>Flip</span></button>
            </div>
            <div class="kae-btn-group">
              <button type="button" class="kae-icon-btn is-active" data-kae-vp="desktop">${SVG_ICONS.desktop}<span>Desktop</span></button>
              <button type="button" class="kae-icon-btn" data-kae-vp="mobile">${SVG_ICONS.mobile}<span>Mobile</span></button>
            </div>
          </div>
          <div class="kae-iframe-wrap">
            <iframe class="kae-iframe" sandbox="allow-same-origin" title="Anki Card Preview"></iframe>
          </div>
        </div>
      </div>
      <div class="kae-footer">
        <div class="kae-status" data-kae-status>${loadError ? `Backend offline (${loadError})` : (config.ankiSyncPending ? 'Saved locally - Anki sync pending' : 'Connected to Kiroku backend')}</div>
        <div class="kae-btn-group">
          <button type="button" class="kae-icon-btn" data-kae-sync>${SVG_ICONS.sync}<span>Sync to Anki</span></button>
          <button type="button" class="kae-primary-btn" data-kae-save>${SVG_ICONS.save}<span>Save &amp; Sync to Anki</span></button>
        </div>
      </div>
    `;

    const dockEl = document.getElementById('bottom-dock-container');
    const prevDockDisplay = dockEl ? dockEl.style.display : '';
    if (dockEl) dockEl.style.display = 'none';

    document.body.appendChild(screen);
    requestAnimationFrame(() => screen.classList.add('is-open'));

    const controlsEl = screen.querySelector('.kae-controls');
    const panelEl = screen.querySelector('[data-kae-panel]');
    const iframeEl = screen.querySelector('.kae-iframe');
    const statusEl = screen.querySelector('[data-kae-status]');

    const updatePreview = (animateFlip = false) => {
      const html = side === 'front' ? compiled.front_html : compiled.back_html;
      const rendered = renderMustachePreview(html, SAMPLE_CARD);
      const bodyClass = viewport === 'mobile' ? 'card mobile' : 'card';
      iframeEl.className = viewport === 'mobile' ? 'kae-iframe is-mobile' : 'kae-iframe';
      iframeEl.srcdoc = `<!doctype html><html><head><style>${compiled.css}</style></head><body class="${bodyClass}">${rendered}</body></html>`;
      if (animateFlip && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        iframeEl.animate(
          [{ opacity: 0.45, transform: 'scale(0.985)' }, { opacity: 1, transform: 'scale(1)' }],
          { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
        );
      }
    };

    const renderFieldOrderList = (listKey, title) => {
      const activeList = config[listKey] || [];
      const ordered = [...activeList, ...ALL_FIELDS.filter((f) => !activeList.includes(f))];
      return `
        <div class="kae-section">
          <div class="kae-section-title">${title} (Drag to Reorder)</div>
          <div class="kae-field-list">
            ${ordered.map((f) => {
              const checked = activeList.includes(f);
              return `
                <div class="kae-field-item" ${checked ? `draggable="true" data-drag-item="${listKey}:${f}"` : ''}>
                  <label><input type="checkbox" class="kae-check" data-field-toggle="${listKey}:${f}" ${checked ? 'checked' : ''}><span>${f}</span></label>
                  ${checked ? `<span class="kae-grip">${SVG_ICONS.grip}</span>` : ''}
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    };

    const renderPanel = () => {
      const prevScroll = controlsEl ? controlsEl.scrollTop : 0;
      if (activeTab === 'visual') {
        panelEl.innerHTML = `
          <div class="kae-section">
            <div class="kae-section-title">Card Presets</div>
            <div class="kae-preset-grid">
              ${Object.entries(data.presets).map(([k, p]) => `
                <button type="button" class="kae-preset-card ${config.preset === k ? 'is-active' : ''}" data-preset-pick="${k}">
                  <div class="kae-preset-swatches">
                    <span class="kae-swatch" style="background:${p.bgColor}"></span>
                    <span class="kae-swatch" style="background:${p.cardBgColor}"></span>
                    <span class="kae-swatch" style="background:${p.accentColor}"></span>
                  </div>
                  <span class="kae-preset-name">${p.label}</span>
                </button>
              `).join('')}
            </div>
            <div class="kae-row">
              <div class="kae-field"><label>Accent</label><div class="kae-color-wrap"><input class="kae-color" type="color" data-k="accentColor" value="${config.accentColor}"><input class="kae-color-hex" type="text" data-hex="accentColor" value="${config.accentColor}"></div></div>
              <div class="kae-field"><label>Card Surface</label><div class="kae-color-wrap"><input class="kae-color" type="color" data-k="cardBgColor" value="${config.cardBgColor}"><input class="kae-color-hex" type="text" data-hex="cardBgColor" value="${config.cardBgColor}"></div></div>
            </div>
            <div class="kae-row">
              <div class="kae-field"><label>Outer Background</label><div class="kae-color-wrap"><input class="kae-color" type="color" data-k="bgColor" value="${config.bgColor || '#0E0D0C'}"><input class="kae-color-hex" type="text" data-hex="bgColor" value="${config.bgColor || '#0E0D0C'}"></div></div>
              <div class="kae-field"><label>Text Color</label><div class="kae-color-wrap"><input class="kae-color" type="color" data-k="textColor" value="${config.textColor || '#F5F1E8'}"><input class="kae-color-hex" type="text" data-hex="textColor" value="${config.textColor || '#F5F1E8'}"></div></div>
            </div>
          </div>

          <div class="kae-section">
            <div class="kae-section-title">Typography &amp; Japanese</div>
            <div class="kae-row">
              <div class="kae-field"><label>Word Size (px)</label><input class="kae-input" type="number" data-k="pcWordSize" value="${config.pcWordSize}"></div>
              <div class="kae-field"><label>Sentence Size (px)</label><input class="kae-input" type="number" data-k="pcSentenceSize" value="${config.pcSentenceSize}"></div>
            </div>
            <div class="kae-row">
              <div class="kae-field">
                <label>Furigana Mode</label>
                <select class="kae-select" data-k="furiganaMode">
                  <option value="hover" ${config.furiganaMode === 'hover' ? 'selected' : ''}>Show on Hover</option>
                  <option value="always" ${config.furiganaMode === 'always' ? 'selected' : ''}>Always Visible</option>
                  <option value="hidden" ${config.furiganaMode === 'hidden' ? 'selected' : ''}>Hidden</option>
                </select>
              </div>
              <div class="kae-field">
                <label>Alignment</label>
                <select class="kae-select" data-k="alignment">
                  <option value="center" ${config.alignment === 'center' ? 'selected' : ''}>Centered</option>
                  <option value="left" ${config.alignment === 'left' ? 'selected' : ''}>Left</option>
                </select>
              </div>
            </div>
            <div class="kae-row">
              <div class="kae-field"><label>Corner Radius (px)</label><input class="kae-input" type="number" data-k="borderRadius" value="${config.borderRadius ?? 16}"></div>
              <div class="kae-field"><label>Meaning Max Height (px)</label><input class="kae-input" type="number" data-k="definitionMaxHeight" value="${config.definitionMaxHeight || 240}"></div>
            </div>
          </div>

          ${renderFieldOrderList('frontFields', 'Front Card Fields')}
          ${renderFieldOrderList('backFields', 'Back Card Fields')}
        `;
      } else {
        panelEl.innerHTML = `
          <div class="kae-section">
            <div class="kae-section-title">Raw Anki Template Code</div>
            <div class="kae-field"><label>Front HTML</label><textarea class="kae-textarea" data-raw="customFrontHtml">${config.customFrontHtml || compiled.front_html}</textarea></div>
            <div class="kae-field"><label>Back HTML</label><textarea class="kae-textarea" data-raw="customBackHtml">${config.customBackHtml || compiled.back_html}</textarea></div>
            <div class="kae-field"><label>CSS Styling</label><textarea class="kae-textarea" data-raw="customCss">${config.customCss || compiled.css}</textarea></div>
          </div>
        `;
      }
      if (controlsEl) controlsEl.scrollTop = prevScroll;
    };

    panelEl.addEventListener('input', (e) => {
      const key = e.target.getAttribute('data-k');
      const hexKey = e.target.getAttribute('data-hex');
      const rawKey = e.target.getAttribute('data-raw');
      if (key) {
        if (key === 'preset' && data.presets[e.target.value]) {
          config = { ...config, ...data.presets[e.target.value], preset: e.target.value, customMode: false };
          renderPanel();
        } else {
          config[key] = e.target.type === 'number' ? Number(e.target.value) : e.target.value;
          config.customMode = false;
          if (e.target.type === 'color') {
            const hexEl = e.target.parentElement.querySelector('.kae-color-hex');
            if (hexEl) hexEl.value = e.target.value;
          }
        }
        compiled = compileVisualPreview(config);
      } else if (hexKey) {
        const val = e.target.value.trim();
        config[hexKey] = val;
        config.customMode = false;
        if (/^#[0-9a-fA-F]{6}$/.test(val)) {
          const picker = e.target.parentElement.querySelector('.kae-color');
          if (picker) picker.value = val;
        }
        compiled = compileVisualPreview(config);
      } else if (rawKey) {
        config.customMode = true;
        config[rawKey] = e.target.value;
        if (rawKey === 'customFrontHtml') compiled.front_html = e.target.value;
        if (rawKey === 'customBackHtml') compiled.back_html = e.target.value;
        if (rawKey === 'customCss') compiled.css = e.target.value;
      }
      updatePreview();
    });

    let dragSource = null;
    panelEl.addEventListener('dragstart', (e) => {
      const item = e.target.closest('[data-drag-item]');
      if (!item) return;
      dragSource = item.getAttribute('data-drag-item');
      item.classList.add('is-dragging');
    });
    panelEl.addEventListener('dragend', () => {
      dragSource = null;
      panelEl.querySelectorAll('.is-dragging, .is-drag-over').forEach((el) => {
        el.classList.remove('is-dragging', 'is-drag-over');
      });
    });
    panelEl.addEventListener('dragover', (e) => {
      const targetItem = e.target.closest('[data-drag-item]');
      if (!dragSource || !targetItem) return;
      e.preventDefault();
      panelEl.querySelectorAll('.is-drag-over').forEach((el) => {
        if (el !== targetItem) el.classList.remove('is-drag-over');
      });
      targetItem.classList.add('is-drag-over');
    });
    panelEl.addEventListener('drop', (e) => {
      const targetItem = e.target.closest('[data-drag-item]');
      if (!dragSource || !targetItem) return;
      e.preventDefault();
      const [srcList, srcField] = dragSource.split(':');
      const [dstList, dstField] = targetItem.getAttribute('data-drag-item').split(':');
      dragSource = null;
      if (srcList !== dstList || srcField === dstField) return;
      const list = [...(config[srcList] || [])];
      const fromIdx = list.indexOf(srcField);
      const toIdx = list.indexOf(dstField);
      if (fromIdx === -1 || toIdx === -1) return;
      list.splice(fromIdx, 1);
      list.splice(toIdx, 0, srcField);
      config[srcList] = list;
      config.customMode = false;
      compiled = compileVisualPreview(config);
      renderPanel();
      updatePreview();
    });

    panelEl.addEventListener('change', (e) => {
      const toggle = e.target.getAttribute('data-field-toggle');
      if (!toggle) return;
      const [listKey, field] = toggle.split(':');
      const current = [...(config[listKey] || [])];
      if (e.target.checked && !current.includes(field)) current.push(field);
      if (!e.target.checked) {
        const idx = current.indexOf(field);
        if (idx !== -1) current.splice(idx, 1);
      }
      config[listKey] = current;
      config.customMode = false;
      compiled = compileVisualPreview(config);
      renderPanel();
      updatePreview();
    });

    screen.addEventListener('click', async (e) => {
      const closeBtn = e.target.closest('[data-kae-close]');
      if (closeBtn) {
        if (dockEl) dockEl.style.display = prevDockDisplay;
        screen.remove();
        return;
      }
      const presetBtn = e.target.closest('[data-preset-pick]');
      if (presetBtn) {
        const key = presetBtn.getAttribute('data-preset-pick');
        if (data.presets[key]) {
          config = { ...config, ...data.presets[key], preset: key, customMode: false };
          compiled = compileVisualPreview(config);
          renderPanel();
          updatePreview();
        }
        return;
      }
      const moveBtn = e.target.closest('[data-field-move]');
      if (moveBtn) {
        const [listKey, field, dirStr] = moveBtn.getAttribute('data-field-move').split(':');
        const dir = Number(dirStr);
        const list = [...(config[listKey] || [])];
        const idx = list.indexOf(field);
        const next = idx + dir;
        if (idx !== -1 && next >= 0 && next < list.length) {
          [list[idx], list[next]] = [list[next], list[idx]];
          config[listKey] = list;
          config.customMode = false;
          compiled = compileVisualPreview(config);
          renderPanel();
          updatePreview();
        }
        return;
      }
      const tabBtn = e.target.closest('[data-kae-tab]');
      if (tabBtn) {
        activeTab = tabBtn.getAttribute('data-kae-tab');
        screen.querySelectorAll('[data-kae-tab]').forEach((b) => b.classList.toggle('is-active', b === tabBtn));
        renderPanel();
        return;
      }
      const sideBtn = e.target.closest('[data-kae-side]');
      if (sideBtn) {
        side = sideBtn.getAttribute('data-kae-side');
        screen.querySelectorAll('[data-kae-side]').forEach((b) => b.classList.toggle('is-active', b === sideBtn));
        updatePreview(true);
        return;
      }
      if (e.target.closest('[data-kae-flip]')) {
        side = side === 'front' ? 'back' : 'front';
        screen.querySelectorAll('[data-kae-side]').forEach((b) => b.classList.toggle('is-active', b.getAttribute('data-kae-side') === side));
        updatePreview(true);
        return;
      }
      const vpBtn = e.target.closest('[data-kae-vp]');
      if (vpBtn) {
        viewport = vpBtn.getAttribute('data-kae-vp');
        screen.querySelectorAll('[data-kae-vp]').forEach((b) => b.classList.toggle('is-active', b === vpBtn));
        updatePreview();
        return;
      }
      if (e.target.closest('[data-kae-save]')) {
        statusEl.textContent = 'Saving and syncing to Anki...';
        try {
          const out = await apiClient.request('/api/anki/template', {
            method: 'PUT',
            body: JSON.stringify({ config, syncToAnki: true }),
          });
          compiled = out.compiled;
          config = out.config;
          updatePreview();
          statusEl.textContent = out.sync.synced ? `Synced to Anki (${out.sync.action})` : 'Saved locally - Anki offline';
        } catch (err) {
          statusEl.textContent = `Save failed: ${err.message}`;
        }
      }
      if (e.target.closest('[data-kae-sync]')) {
        statusEl.textContent = 'Syncing to Anki...';
        try {
          const out = await apiClient.request('/api/anki/template/sync', { method: 'POST' });
          statusEl.textContent = out.sync.synced ? `Synced to Anki (${out.sync.action})` : `Anki offline: ${out.sync.error}`;
        } catch (err) {
          statusEl.textContent = `Sync failed: ${err.message}`;
        }
      }
    });

    renderPanel();
    updatePreview();
  },
};

if (typeof window !== 'undefined') {
  window.KirokuAnkiCardEditor = KirokuAnkiCardEditor;
}
