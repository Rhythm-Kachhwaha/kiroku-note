/**
 * Kiroku Note Desktop — Unified Learner JLPT Level State & Dispatcher
 * Provides universal study level synchronization across all tabs (Settings, Vocab,
 * Grammar, Kanji, Practice, and Exam Simulation).
 */

import { apiClient } from '../services/api_client.js';
import { isCloudWebMode } from './platform.js';

const VALID_JLPT_LEVELS = ['N5', 'N4', 'N3', 'N2', 'N1'];

function normalizeJlptLevel(lvl) {
  if (!lvl) return null;
  const upper = String(lvl).trim().toUpperCase();
  return VALID_JLPT_LEVELS.includes(upper) ? upper : null;
}

// 0. Synchronous fast cache initialization from local storage
let cachedLevel = normalizeJlptLevel(
  typeof localStorage !== 'undefined' &&
  (localStorage.getItem('learner_jlpt_level') || localStorage.getItem('learner.jlptLevel'))
);

export function getCachedJlptLevel() {
  if (cachedLevel) return cachedLevel;
  if (typeof localStorage !== 'undefined') {
    try {
      const local = normalizeJlptLevel(
        localStorage.getItem('learner_jlpt_level') || localStorage.getItem('learner.jlptLevel')
      );
      if (local) {
        cachedLevel = local;
        return local;
      }
    } catch (_) {}
  }
  return null;
}

export async function getUniversalJlptLevel() {
  if (cachedLevel) return cachedLevel;

  // 1. Try fast synchronous localStorage
  const local = getCachedJlptLevel();
  if (local) return local;

  // 2. Try chrome storage local (extension / shim)
  if (typeof window !== 'undefined' && window.chrome?.storage?.local) {
    try {
      const stored = await new Promise((resolve) => {
        window.chrome.storage.local.get(['learner.jlptLevel', 'learner_jlpt_level'], resolve);
      });
      const lvl = normalizeJlptLevel(stored?.['learner.jlptLevel'] || stored?.['learner_jlpt_level']);
      if (lvl) {
        cachedLevel = lvl;
        if (typeof localStorage !== 'undefined') {
          try { localStorage.setItem('learner_jlpt_level', lvl); } catch (e) { console.debug('[Learner] sync err:', e); }
        }
        return lvl;
      }
    } catch (err) {
      console.debug('[Learner] Read stored level error:', err);
    }
  }

  // 3. Try backend (and progress summary in cloud mode if /api/learner returns empty)
  try {
    const res = await apiClient.getLearnerSettings();
    let backendLevel = normalizeJlptLevel(res?.preferences?.learner_level || res?.learner_level);
    if (!backendLevel && isCloudWebMode()) {
      const sumRes = await apiClient.getUserProgressSummary().catch(() => null);
      backendLevel = normalizeJlptLevel(sumRes?.learner_level || sumRes?.preferences?.learner_level);
    }
    if (backendLevel) {
      cachedLevel = backendLevel;
      if (typeof localStorage !== 'undefined') {
        try { localStorage.setItem('learner_jlpt_level', cachedLevel); } catch (e) { console.debug('[Learner] sync err:', e); }
      }
      if (typeof window !== 'undefined' && window.chrome?.storage?.local) {
        window.chrome.storage.local.set({
          'learner.jlptLevel': cachedLevel,
          'learner_jlpt_level': cachedLevel
        });
      }
      return cachedLevel;
    }
  } catch (err) {
    console.debug('[Learner] Backend level fallback:', err);
  }

  return cachedLevel;
}

export async function refreshUniversalJlptLevel() {
  try {
    const res = await apiClient.getLearnerSettings();
    let backendLevel = normalizeJlptLevel(res?.preferences?.learner_level || res?.learner_level);
    if (!backendLevel && isCloudWebMode()) {
      const sumRes = await apiClient.getUserProgressSummary().catch(() => null);
      backendLevel = normalizeJlptLevel(sumRes?.learner_level || sumRes?.preferences?.learner_level);
    }
    if (backendLevel) {
      cachedLevel = backendLevel;
      if (typeof localStorage !== 'undefined') {
        try { localStorage.setItem('learner_jlpt_level', backendLevel); } catch (_) {}
      }
      if (typeof window !== 'undefined' && window.chrome?.storage?.local) {
        window.chrome.storage.local.set({
          'learner.jlptLevel': backendLevel,
          'learner_jlpt_level': backendLevel
        });
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('kiroku:learner-level-changed', { detail: { level: backendLevel } }));
      }
      return backendLevel;
    }
  } catch (err) {
    console.debug('[Learner] Refresh level error:', err);
  }
  return cachedLevel;
}

export async function setUniversalJlptLevel(level) {
  const normalized = normalizeJlptLevel(level) || cachedLevel;
  if (!normalized) return null;
  cachedLevel = normalized;

  // 1. Fast synchronous localStorage
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem('learner_jlpt_level', normalized);
      localStorage.setItem('learner.jlptLevel', normalized);
    } catch (err) {
      console.debug('[Learner] Fast localStorage write error:', err);
    }
  }

  // 2. Persist to desktop local storage
  if (typeof window !== 'undefined' && window.chrome?.storage?.local) {
    try {
      await new Promise((resolve) => {
        window.chrome.storage.local.set({
          'learner.jlptLevel': normalized,
          'learner_jlpt_level': normalized
        }, resolve);
      });
    } catch (err) {
      console.debug('[Learner] Save storage error:', err);
    }
  }

  // 2. Persist to backend settings
  try {
    await apiClient.updateLearnerSettings({ learner_level: normalized });
  } catch (err) {
    console.debug('[Learner] Save backend level error:', err);
  }

  // 3. Broadcast to all mounted views
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('kiroku:learner-level-changed', { detail: { level: normalized } })
    );
  }

  return normalized;
}

let cachedAnkiDeck = (typeof localStorage !== 'undefined' &&
  (localStorage.getItem('kiroku:selected-deck') ||
   localStorage.getItem('anki_deck') ||
   localStorage.getItem('vocab.selectedDeck'))) || null;

export async function getUniversalAnkiDeck() {
  if (cachedAnkiDeck && cachedAnkiDeck.trim()) return cachedAnkiDeck.trim();

  if (typeof localStorage !== 'undefined') {
    try {
      const local = localStorage.getItem('kiroku:selected-deck') ||
        localStorage.getItem('anki_deck') ||
        localStorage.getItem('vocab.selectedDeck') ||
        localStorage.getItem('last_used_deck');
      if (local && local.trim()) {
        cachedAnkiDeck = local.trim();
        return cachedAnkiDeck;
      }
    } catch (err) {
      console.debug('[Learner] Read local deck error:', err);
    }
  }

  if (typeof window !== 'undefined' && window.chrome?.storage?.local) {
    try {
      const stored = await new Promise((resolve) => {
        window.chrome.storage.local.get(['anki_deck', 'vocab.selectedDeck', 'last_used_deck'], resolve);
      });
      const deck = stored?.['anki_deck'] || stored?.['vocab.selectedDeck'] || stored?.['last_used_deck'];
      if (deck && String(deck).trim()) {
        cachedAnkiDeck = String(deck).trim();
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem('kiroku:selected-deck', cachedAnkiDeck);
            localStorage.setItem('anki_deck', cachedAnkiDeck);
          } catch (_) {}
        }
        return cachedAnkiDeck;
      }
    } catch (err) {
      console.debug('[Learner] Read chrome storage deck error:', err);
    }
  }

  const refreshed = await refreshUniversalAnkiDeck();
  if (refreshed && refreshed.trim()) return refreshed.trim();
  return isCloudWebMode() ? 'Default' : refreshed;
}

export async function refreshUniversalAnkiDeck() {
  try {
    const res = await apiClient.getLearnerSettings();
    const backendDeck = res?.preferences?.anki_deck || res?.preferred_deck;
    if (backendDeck && String(backendDeck).trim()) {
      cachedAnkiDeck = String(backendDeck).trim();
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem('kiroku:selected-deck', cachedAnkiDeck);
          localStorage.setItem('anki_deck', cachedAnkiDeck);
          localStorage.setItem('vocab.selectedDeck', cachedAnkiDeck);
          localStorage.setItem('last_used_deck', cachedAnkiDeck);
        } catch (_) {}
      }
      if (typeof window !== 'undefined' && window.chrome?.storage?.local) {
        window.chrome.storage.local.set({
          anki_deck: cachedAnkiDeck,
          'vocab.selectedDeck': cachedAnkiDeck,
          last_used_deck: cachedAnkiDeck
        });
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('kiroku:anki-deck-changed', { detail: { deck: cachedAnkiDeck } })
        );
      }
      return cachedAnkiDeck;
    }
  } catch (err) {
    console.debug('[Learner] Refresh backend deck error:', err);
  }
  return cachedAnkiDeck;
}

export async function setUniversalAnkiDeck(deckName) {
  const normalized = (deckName || '').trim() || null;
  cachedAnkiDeck = normalized;

  if (typeof localStorage !== 'undefined') {
    try {
      if (normalized) {
        localStorage.setItem('kiroku:selected-deck', normalized);
        localStorage.setItem('anki_deck', normalized);
        localStorage.setItem('vocab.selectedDeck', normalized);
        localStorage.setItem('last_used_deck', normalized);
      } else {
        localStorage.removeItem('kiroku:selected-deck');
        localStorage.removeItem('anki_deck');
        localStorage.removeItem('vocab.selectedDeck');
        localStorage.removeItem('last_used_deck');
      }
    } catch (err) {
      console.debug('[Learner] Write local deck error:', err);
    }
  }

  if (typeof window !== 'undefined' && window.chrome?.storage?.local) {
    try {
      await new Promise((resolve) => {
        window.chrome.storage.local.set({
          anki_deck: normalized || '',
          'vocab.selectedDeck': normalized || '',
          last_used_deck: normalized || ''
        }, resolve);
      });
    } catch (err) {
      console.debug('[Learner] Write chrome storage deck error:', err);
    }
  }

  try {
    await apiClient.updateLearnerSettings({ preferences: { anki_deck: normalized || '' } });
  } catch (err) {
    console.debug('[Learner] Save backend deck error:', err);
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('kiroku:anki-deck-changed', { detail: { deck: normalized } })
    );
  }

  return normalized;
}

let _inFlightDeckRefresh = null;
export function extractDeckName(d) {
  if (!d) return '';
  if (typeof d === 'string') {
    const trimmed = d.trim();
    return trimmed === '[object Object]' ? '' : trimmed;
  }
  if (typeof d === 'object') {
    const name = d.name ?? d.deck_name ?? d.title ?? '';
    if (typeof name !== 'string') return '';
    const trimmed = name.trim();
    return trimmed === '[object Object]' ? '' : trimmed;
  }
  return '';
}

export function normalizeDeckList(rawDecks) {
  if (!Array.isArray(rawDecks)) return [];
  return Array.from(new Set(rawDecks.map(extractDeckName).filter(Boolean)));
}

let _wasAnkiOffline = false;

export async function refreshAnkiDecks() {
  if (_inFlightDeckRefresh) return _inFlightDeckRefresh;

  _inFlightDeckRefresh = (async () => {
    try {
      const res = await apiClient.getAnkiDecks();
      const rawDecks = Array.isArray(res) ? res : (res?.decks || []);
      const connected = Boolean(res?.connected);

      if (connected && Array.isArray(rawDecks)) {
        if (_wasAnkiOffline && typeof apiClient.syncAllPendingCards === 'function') {
          _wasAnkiOffline = false;
          apiClient.syncAllPendingCards().catch(() => {});
        }
        _wasAnkiOffline = false;
        const liveDecks = normalizeDeckList(rawDecks);
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem('kiroku:cached-anki-decks', JSON.stringify(liveDecks));
          } catch (_) {}
        }
        apiClient.updateLearnerSettings({ preferences: { anki_decks: liveDecks } }).catch(() => {});

        const currentDeck = await getUniversalAnkiDeck();
        if (liveDecks.length > 0 && (!currentDeck || !liveDecks.includes(currentDeck))) {
          const preferred = liveDecks.find((d) => d.toLowerCase() !== 'default') || liveDecks[0];
          await setUniversalAnkiDeck(preferred);
        }

        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('kiroku:anki-decks-updated', { detail: { decks: liveDecks, connected: true } })
          );
        }

        return { decks: liveDecks, connected: true };
      }

      _wasAnkiOffline = true;
      return { decks: rawDecks, connected: false };
    } catch (err) {
      _wasAnkiOffline = true;
      console.debug('[Learner] Refresh Anki decks error:', err);
      return { decks: [], connected: false };
    } finally {
      _inFlightDeckRefresh = null;
    }
  })();

  return _inFlightDeckRefresh;
}

