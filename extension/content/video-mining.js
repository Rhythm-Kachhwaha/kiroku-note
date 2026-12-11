/**
 * AnkiMiner - Video Mining Mode Proof of Concept (POC)
 * 
 * Objectives:
 * 1. Detect HTML5 <video> elements (in top frame or cross-origin iframes via all_frames: true)
 * 2. Synchronize hardcoded Japanese subtitle cues to video.currentTime
 * 3. Render active cue as a normal, text-selectable DOM overlay on the video
 * 4. Verify Yomitan hover scanning and AnkiMiner text selection capture
 * 5. Native TextTrack experiment for YouTube / generic HTML5
 */

(() => {
  // Prevent duplicate initialization in the same frame
  if (window.__kirokuVideoMiningLoaded || window.__KIROKU_VIDEO_POC__ || window.__ANKIMINER_VIDEO_POC__) {
    return;
  }
  window.__kirokuVideoMiningLoaded = true;

  // -------------------------------------------------------------
  // Step 1: Video Detector
  // -------------------------------------------------------------
  class VideoDetector {
    constructor(onVideoChanged) {
      this.onVideoChanged = onVideoChanged;
      this.activeVideo = null;
      this.observer = null;
      this._mutationTimer = null;
      this._resizeTimer = null;
      this._boundCheck = this.checkVideos.bind(this);
      this._boundResize = () => {
        if (this._resizeTimer) clearTimeout(this._resizeTimer);
        this._resizeTimer = setTimeout(() => {
          this._resizeTimer = null;
          this._boundCheck();
        }, 200);
      };
      this._boundMutations = this.handleMutations.bind(this);
    }

    start() {
      this.checkVideos();
      this.observer = new MutationObserver(this._boundMutations);
      if (document.body) {
        this.observer.observe(document.body, { childList: true, subtree: true });
      } else {
        document.addEventListener("DOMContentLoaded", () => {
          this.checkVideos();
          if (document.body) {
            this.observer.observe(document.body, { childList: true, subtree: true });
          }
        });
      }
      window.addEventListener("resize", this._boundResize);
      document.addEventListener("fullscreenchange", this._boundCheck);
      document.addEventListener("webkitfullscreenchange", this._boundCheck);
      document.addEventListener("play", this._boundCheck, true);
      document.addEventListener("playing", this._boundCheck, true);
      document.addEventListener("loadeddata", this._boundCheck, true);
    }

    stop() {
      if (this._mutationTimer) {
        clearTimeout(this._mutationTimer);
        this._mutationTimer = null;
      }
      if (this._resizeTimer) {
        clearTimeout(this._resizeTimer);
        this._resizeTimer = null;
      }
      if (this.observer) {
        this.observer.disconnect();
        this.observer = null;
      }
      window.removeEventListener("resize", this._boundResize);
      document.removeEventListener("fullscreenchange", this._boundCheck);
      document.removeEventListener("webkitfullscreenchange", this._boundCheck);
      document.removeEventListener("play", this._boundCheck, true);
      document.removeEventListener("playing", this._boundCheck, true);
      document.removeEventListener("loadeddata", this._boundCheck, true);
    }

    findAllVideos() {
      if (typeof document === "undefined") return [];
      const lightVideos = document.getElementsByTagName
        ? Array.from(document.getElementsByTagName("video"))
        : (document.querySelectorAll ? Array.from(document.querySelectorAll("video")) : []);
      if (lightVideos.length > 0) {
        return lightVideos;
      }
      // Fallback: check shadow roots only when no light-DOM <video> exists
      const results = [];
      function walkShadow(node) {
        if (!node || !node.querySelectorAll) return;
        node.querySelectorAll("video").forEach((v) => results.push(v));
        if (results.length > 0) return;
        const all = node.querySelectorAll("*");
        for (let i = 0; i < all.length; i++) {
          if (all[i].shadowRoot) {
            walkShadow(all[i].shadowRoot);
            if (results.length > 0) return;
          }
        }
      }
      walkShadow(document);
      return results;
    }

    handleMutations(mutations) {
      if (!Array.isArray(mutations)) {
        this.checkVideos();
        return;
      }
      let relevant = false;
      for (let i = 0; i < mutations.length && !relevant; i++) {
        const m = mutations[i];
        const lists = [m.addedNodes, m.removedNodes];
        for (let l = 0; l < lists.length && !relevant; l++) {
          const list = lists[l];
          if (!list) continue;
          for (let j = 0; j < list.length; j++) {
            const node = list[j];
            if (!node || node.nodeType !== 1) continue;
            if ((node.tagName || "").toLowerCase() === "video" ||
              (typeof node.getElementsByTagName === "function" && node.getElementsByTagName("video").length > 0)) {
              relevant = true;
              break;
            }
          }
        }
      }
      if (!relevant) return;
      if (this._mutationTimer) return;
      this._mutationTimer = setTimeout(() => {
        this._mutationTimer = null;
        this.checkVideos();
      }, 150);
    }

    findPrimaryVideo() {
      const allVideos = this.findAllVideos();
      if (this.activeVideo && this.activeVideo.isConnected) {
        const fsEl = getFullscreenElement();
        if (fsEl || (typeof document !== "undefined" && (document.fullscreenElement || document.webkitFullscreenElement))) {
          return this.activeVideo;
        }
      }

      const videos = allVideos.filter(v => {
        // Must be in DOM
        if (!v || !v.isConnected) return false;
        if (v === this.activeVideo) return true;
        const rect = typeof v.getBoundingClientRect === "function" ? v.getBoundingClientRect() : null;
        if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return false;
        // Discard 0-size invisible tracking videos
        return rect.width > 20 && rect.height > 20;
      });

      if (videos.length === 0) return null;
      if (videos.length === 1) return videos[0];

      // Prioritize currently playing video
      const playing = videos.find(v => !v.paused && !v.ended && v.readyState > 2);
      if (playing) return playing;

      // Otherwise pick largest visible video
      let largest = videos[0];
      let maxArea = 0;
      for (const v of videos) {
        const rect = typeof v.getBoundingClientRect === "function" ? v.getBoundingClientRect() : null;
        const area = (rect && Number.isFinite(rect.width) && Number.isFinite(rect.height)) ? (rect.width * rect.height) : 0;
        if (area > maxArea) {
          maxArea = area;
          largest = v;
        }
      }
      return largest;
    }

    checkVideos() {
      if (
        this.activeVideo &&
        this.activeVideo.isConnected &&
        !this.activeVideo.paused &&
        !this.activeVideo.ended &&
        this.activeVideo.readyState > 2
      ) {
        // Still verify if activeVideo has ended or disconnected or source cleared
        const primary = this.findPrimaryVideo();
        if (primary && primary !== this.activeVideo) {
          const actRect = typeof this.activeVideo.getBoundingClientRect === "function" ? this.activeVideo.getBoundingClientRect() : null;
          const priRect = typeof primary.getBoundingClientRect === "function" ? primary.getBoundingClientRect() : null;
          const actArea = actRect ? actRect.width * actRect.height : 0;
          const priArea = priRect ? priRect.width * priRect.height : 0;
          // If another playing video is significantly larger or active ended, swap
          if (!primary.paused && priArea > actArea) {
            this.activeVideo = primary;
            if (typeof this.onVideoChanged === "function") {
              this.onVideoChanged(this.activeVideo);
            }
          }
        }
        return;
      }
      const primary = this.findPrimaryVideo();
      if (primary !== this.activeVideo) {
        this.activeVideo = primary;
        if (typeof this.onVideoChanged === "function") {
          this.onVideoChanged(this.activeVideo);
        }
      }
    }

    getVideoState() {
      if (!this.activeVideo) return null;
      return {
        currentTime: this.activeVideo.currentTime,
        duration: this.activeVideo.duration,
        paused: this.activeVideo.paused,
        ended: this.activeVideo.ended,
        videoWidth: this.activeVideo.videoWidth,
        videoHeight: this.activeVideo.videoHeight
      };
    }
  }

  // -------------------------------------------------------------
  // Step 2: Subtitle Synchronizer
  // -------------------------------------------------------------
  class SubtitleSynchronizer {
    constructor(cues = [], onCueChanged) {
      this.cues = Array.isArray(cues) ? cues : [];
      this.onCueChanged = onCueChanged;
      this.currentCue = null;
      this.video = null;
      this.offset = 0.0;
      this.offsetMs = 0;
      this._boundSync = () => this.sync();
    }

    setCues(newCues) {
      this.cues = Array.isArray(newCues)
        ? [...newCues].sort((a, b) => (a?.startTime ?? 0) - (b?.startTime ?? 0) || (a?.endTime ?? 0) - (b?.endTime ?? 0))
        : [];
      this.currentCue = null;
      this.sync(true);

    }

    setOffset(offsetSeconds) {
      if (typeof offsetSeconds === "number" && !isNaN(offsetSeconds)) {
        this.offset = offsetSeconds;
        this.offsetMs = Math.round(offsetSeconds * 1000);
      } else {
        this.offset = 0.0;
        this.offsetMs = 0;
      }
      this.sync(true);
    }

    setOffsetMs(offsetMs) {
      if (typeof offsetMs === "number" && !isNaN(offsetMs)) {
        this.offsetMs = Math.round(offsetMs);
        this.offset = this.offsetMs / 1000;
      } else {
        this.offsetMs = 0;
        this.offset = 0.0;
      }
      this.sync(true);
    }

    getEffectiveCue(cue) {
      if (!cue) return null;
      const offset = this.offset || 0;
      return {
        ...cue,
        startTime: cue.startTime + offset,
        endTime: cue.endTime + offset
      };
    }

    attach(video) {
      this.detach();
      if (!video) return;
      this.video = video;
      this.video.addEventListener("timeupdate", this._boundSync);
      this.video.addEventListener("seeked", this._boundSync);
      this.video.addEventListener("play", this._boundSync);
      this.video.addEventListener("pause", this._boundSync);
      this._scheduleFrameSync();
      this.sync(true);
    }

    detach() {
      if (this.video) {
        this.video.removeEventListener("timeupdate", this._boundSync);
        this.video.removeEventListener("seeked", this._boundSync);
        this.video.removeEventListener("play", this._boundSync);
        this.video.removeEventListener("pause", this._boundSync);
        this._stopFrameSync();
        this.video = null;
      }
      this._updateCue(null, true);
    }

    _scheduleFrameSync() {
      if (!this.video || this.video.paused || !Array.isArray(this.cues) || this.cues.length === 0) return;
      if (this._frameSyncActive) return;
      this._frameSyncActive = true;

      const onFrame = () => {
        if (!this.video || this.video.paused || !Array.isArray(this.cues) || this.cues.length === 0) {
          this._frameSyncActive = false;
          return;
        }
        this.sync();
        if (typeof this.video.requestVideoFrameCallback === "function") {
          this._rvfcId = this.video.requestVideoFrameCallback(onFrame);
        } else if (typeof requestAnimationFrame === "function") {
          this._rafId = requestAnimationFrame(onFrame);
        }
      };

      if (typeof this.video.requestVideoFrameCallback === "function") {
        this._rvfcId = this.video.requestVideoFrameCallback(onFrame);
      } else if (typeof requestAnimationFrame === "function") {
        this._rafId = requestAnimationFrame(onFrame);
      }
    }

    _stopFrameSync() {
      this._frameSyncActive = false;
      if (this._rvfcId && this.video && typeof this.video.cancelVideoFrameCallback === "function") {
        this.video.cancelVideoFrameCallback(this._rvfcId);
        this._rvfcId = null;
      }
      if (this._rafId && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(this._rafId);
        this._rafId = null;
      }
    }

    findCueAtTime(currentTime) {
      if (!Array.isArray(this.cues) || this.cues.length === 0) {
        return null;
      }
      // Phase 8.3: Positive offset means cues appear later; negative offset means cues appear earlier.
      // Effective cue interval: [cue.startTime + offset, cue.endTime + offset]
      // Video currentTime matches when: cue.startTime <= currentTime - offset < cue.endTime
      const unshiftedTime = currentTime - (this.offset || 0);

      // Binary search over sorted cues for fast O(log N) lookup
      let low = 0;
      let high = this.cues.length - 1;
      let matchIdx = -1;

      while (low <= high) {
        const mid = (low + high) >> 1;
        const c = this.cues[mid];
        if (unshiftedTime >= c.startTime && unshiftedTime < c.endTime) {
          matchIdx = mid;
          break;
        } else if (unshiftedTime < c.startTime) {
          high = mid - 1;
        } else {
          low = mid + 1;
        }
      }

      if (matchIdx !== -1) {
        return this.cues[matchIdx];
      }

      // Fallback local window check for overlapping or subtitle timing edges
      const startScan = Math.max(0, high - 2);
      const endScan = Math.min(this.cues.length, low + 3);
      for (let i = startScan; i < endScan; i++) {
        const cue = this.cues[i];
        if (unshiftedTime >= cue.startTime && unshiftedTime < cue.endTime) {
          return cue;
        }
      }

      return null;
    }

    sync(force = false) {
      if (!this.video) {
        this._updateCue(null, force);
        return;
      }
      if (this.video.paused || !Array.isArray(this.cues) || this.cues.length === 0) {
        this._stopFrameSync();
      } else if (!this._frameSyncActive) {
        this._scheduleFrameSync();
      }
      const time = this.video.currentTime || 0;
      const matched = this.findCueAtTime(time);
      this._updateCue(matched, force);
    }

    _updateCue(cue, force = false) {
      const prevKey = this.currentCue ? `${this.currentCue.startTime}-${this.currentCue.endTime}-${this.currentCue.text}` : "";
      const newKey = cue ? `${cue.startTime}-${cue.endTime}-${cue.text}` : "";
      if (force || prevKey !== newKey) {
        if (cue) {
          this.lastActiveCue = cue;
        }
        this.currentCue = cue;
        if (typeof this.onCueChanged === "function") {
          this.onCueChanged(cue);
        }
      }
    }
  }

  // Prevent direct <video> fullscreen isolation so overlays remain visible in the top layer
  if (typeof HTMLVideoElement !== "undefined" && HTMLVideoElement.prototype) {
    const origRequestFs = HTMLVideoElement.prototype.requestFullscreen ||
      HTMLVideoElement.prototype.webkitRequestFullscreen;
    if (origRequestFs && !HTMLVideoElement.prototype.__ankiminer_fs_hooked__) {
      HTMLVideoElement.prototype.__ankiminer_fs_hooked__ = true;
      HTMLVideoElement.prototype.requestFullscreen = function (options) {
        const container = (this.closest && this.closest(".jwplayer, #player, .video-js, [class*='player'], .html5-video-player, .watch-video")) || this.parentElement;
        if (container && container !== this && typeof container.requestFullscreen === "function") {
          return container.requestFullscreen(options);
        }
        return origRequestFs.call(this, options);
      };
      if (HTMLVideoElement.prototype.webkitRequestFullscreen) {
        HTMLVideoElement.prototype.webkitRequestFullscreen = function () {
          const container = (this.closest && this.closest(".jwplayer, #player, .video-js, [class*='player'], .html5-video-player, .watch-video")) || this.parentElement;
          if (container && container !== this && typeof container.webkitRequestFullscreen === "function") {
            return container.webkitRequestFullscreen();
          }
          return origRequestFs.call(this);
        };
      }
    }
  }

  function getFullscreenElement() {
    if (typeof document === "undefined") return null;
    return document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement ||
      null;
  }

  function setStyleProperty(el, prop, val, priority = "") {
    if (!el || !el.style) return;
    if (typeof el.style.setProperty === "function") {
      el.style.setProperty(prop, val, priority);
    }
    el.style[prop] = val;
  }

  function isJapaneseChar(ch) {
    if (!ch) return false;
    const code = ch.charCodeAt(0);
    return (
      (code >= 0x3040 && code <= 0x309F) || // Hiragana
      (code >= 0x30A0 && code <= 0x30FF) || // Katakana
      (code >= 0x4E00 && code <= 0x9FAF) || // CJK Unified Ideographs (Kanji)
      (code >= 0x3400 && code <= 0x4DBF) || // CJK Extension A
      (code >= 0xFF66 && code <= 0xFF9F)    // Half-width Katakana
    );
  }

  function isKanji(ch) {
    if (!ch) return false;
    const code = ch.charCodeAt(0);
    return (code >= 0x4E00 && code <= 0x9FAF) || (code >= 0x3400 && code <= 0x4DBF);
  }

  function isHiragana(ch) {
    if (!ch) return false;
    const code = ch.charCodeAt(0);
    return code >= 0x3040 && code <= 0x309F;
  }

  function isKatakana(ch) {
    if (!ch) return false;
    const code = ch.charCodeAt(0);
    return (code >= 0x30A0 && code <= 0x30FF) || (code >= 0xFF66 && code <= 0xFF9F) || ch === "ー";
  }

  function isJapanesePunctuationOrSpace(ch) {
    if (!ch) return true;
    return /[\s。、！？!?.,;:「」『』()（）\[\]【】…―—\-]/.test(ch);
  }

  function extractJapaneseWordAtPosition(element, clientX, clientY) {
    if (!element) return null;

    let range = null;
    if (typeof document !== "undefined") {
      if (typeof document.caretRangeFromPoint === "function" && typeof clientX === "number" && typeof clientY === "number") {
        range = document.caretRangeFromPoint(clientX, clientY);
      } else if (typeof document.caretPositionFromPoint === "function" && typeof clientX === "number" && typeof clientY === "number") {
        const pos = document.caretPositionFromPoint(clientX, clientY);
        if (pos && pos.offsetNode) {
          range = document.createRange();
          range.setStart(pos.offsetNode, pos.offset);
          range.collapse(true);
        }
      }
    }

    if (!range) {
      const fullText = (element.textContent || "").trim();
      const captureHelper = typeof KirokuCapture !== "undefined" ? KirokuCapture : (typeof AnkiMinerCapture !== "undefined" ? AnkiMinerCapture : null);
      if (fullText && captureHelper && captureHelper.containsJapanese(fullText)) {
        return fullText;
      }
      return null;
    }

    const textNode = range.startContainer;
    if (!textNode) return null;

    const text = textNode.nodeType === 3 ? (textNode.nodeValue || textNode.textContent || "") : (element.textContent || "");
    if (!text) return null;

    const offset = range.startOffset;
    let charIdx = offset;
    if (charIdx >= text.length && text.length > 0) charIdx = text.length - 1;

    if (!isJapaneseChar(text[charIdx])) {
      if (charIdx > 0 && isJapaneseChar(text[charIdx - 1])) {
        charIdx = charIdx - 1;
      } else if (charIdx < text.length - 1 && isJapaneseChar(text[charIdx + 1])) {
        charIdx = charIdx + 1;
      } else {
        return null;
      }
    }

    // 1. Intl.Segmenter word segmentation (standard in modern Chromium / JS engines)
    if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
      try {
        const segmenter = new Intl.Segmenter("ja", { granularity: "word" });
        const segments = Array.from(segmenter.segment(text));
        let matchIdx = segments.findIndex((s) => s.index <= charIdx && charIdx < s.index + s.segment.length);
        if (matchIdx !== -1) {
          let matched = segments[matchIdx];

          // Handle single-letter hiragana particles or inflections (e.g. に, を, は, た, る)
          const isSingleHiragana = matched.segment.length === 1 && isHiragana(matched.segment);
          if (isSingleHiragana) {
            const prev = matchIdx > 0 ? segments[matchIdx - 1] : null;
            if (prev && prev.isWordLike && Array.from(prev.segment).some(isJapaneseChar)) {
              if (/^[ただてる]$/.test(matched.segment)) {
                matched = {
                  ...matched,
                  segment: prev.segment + matched.segment,
                  index: prev.index,
                  isWordLike: true
                };
                matchIdx = matchIdx - 1;
              } else {
                matched = prev;
                matchIdx = matchIdx - 1;
              }
            } else {
              const next = matchIdx < segments.length - 1 ? segments[matchIdx + 1] : null;
              if (next && next.isWordLike && Array.from(next.segment).some(isJapaneseChar)) {
                matched = next;
                matchIdx = matchIdx + 1;
              }
            }
          }

          // Compound noun expansion across contiguous Kanji segments
          // (e.g. 学校 + 生活 = 学校生活, 東京 + 大学 = 東京大学, 自然 + 科学 = 自然科学)
          if (Array.from(matched.segment).some(isKanji)) {
            let startIdx = matchIdx;
            let endIdx = matchIdx;

            while (startIdx > 0) {
              const p = segments[startIdx - 1];
              if (p && p.isWordLike && Array.from(p.segment).every(isKanji)) {
                startIdx--;
              } else {
                break;
              }
            }

            while (endIdx < segments.length - 1) {
              const n = segments[endIdx + 1];
              if (n && n.isWordLike && Array.from(n.segment).every(isKanji)) {
                endIdx++;
              } else {
                break;
              }
            }

            if (startIdx !== endIdx) {
              const compound = segments.slice(startIdx, endIdx + 1).map((s) => s.segment).join("").trim();
              if (compound.length > 0) return compound;
            }
          }

          if (matched.isWordLike && Array.from(matched.segment).some(isJapaneseChar)) {
            if (!(matched.segment.length === 1 && isHiragana(matched.segment))) {
              return matched.segment.trim();
            }
          }
        }
      } catch (_) { }
    }

    // 2. Fallback token extraction: stop at Japanese punctuation and respect script transitions
    let start = charIdx;
    let end = charIdx;

    const initialIsKatakana = isKatakana(text[charIdx]);
    const initialIsHiragana = isHiragana(text[charIdx]);

    if (initialIsKatakana) {
      // Katakana cluster with prolonged sound mark
      while (start > 0 && isKatakana(text[start - 1]) && !isJapanesePunctuationOrSpace(text[start - 1])) {
        start--;
      }
      while (end < text.length - 1 && isKatakana(text[end + 1]) && !isJapanesePunctuationOrSpace(text[end + 1])) {
        end++;
      }
    } else if (initialIsHiragana) {
      // Hiragana cluster (e.g. ちょっと)
      while (start > 0 && isHiragana(text[start - 1]) && !isJapanesePunctuationOrSpace(text[start - 1])) {
        start--;
      }
      while (end < text.length - 1 && isHiragana(text[end + 1]) && !isJapanesePunctuationOrSpace(text[end + 1])) {
        end++;
      }
      // If single hiragana particle, expand backward to Kanji if present (e.g. 公園に -> 公園)
      if (start === end && start > 0 && isKanji(text[start - 1])) {
        let kanjiStart = start - 1;
        while (kanjiStart > 0 && isKanji(text[kanjiStart - 1]) && !isJapanesePunctuationOrSpace(text[kanjiStart - 1])) {
          kanjiStart--;
        }
        return text.slice(kanjiStart, start).trim();
      }
    } else {
      // Kanji compound (e.g. 学校生活, 向こう, 温泉, 勉強する)
      while (start > 0 && isKanji(text[start - 1]) && !isJapanesePunctuationOrSpace(text[start - 1])) {
        start--;
      }
      while (end < text.length - 1 && (isKanji(text[end + 1]) || isHiragana(text[end + 1])) && !isJapanesePunctuationOrSpace(text[end + 1])) {
        end++;
      }
    }

    const word = text.slice(start, end + 1).trim();
    if (word.length === 1 && isHiragana(word)) {
      return null;
    }
    return word.length > 0 ? word : null;
  }

  if (typeof window !== "undefined") {
    window.extractJapaneseWordAtPosition = extractJapaneseWordAtPosition;
  }

  class SubtitleOverlayRenderer {
    constructor() {
      this.container = null;
      this.boxEl = null;
      this.handleEl = null;
      this.subtitleEl = null;
      this.video = null;
      this.resizeObserver = null;
      this.onFileDropped = null;
      this.onPositionChanged = null;
      this.isHoverLocked = false;
      this.displayEnabled = false;
      this.activeHighlightTerm = "";
      this.currentCue = null;
      this.pendingCue = undefined;
      this.position = { relX: 0.5, relY: 0.78 };
      this.customFontSize = null;
      this.isBlurred = false;
      this.customOpacity = 1.0;
      this.furiganaMode = "all";
      this.isDragging = false;
      this._dragStartX = 0;
      this._dragStartY = 0;
      this._initialClampedLeft = 0;
      this._initialClampedTop = 0;
      this._hoverWordTimer = null;
      this._lastHoverWord = "";
      this._rafPositionId = null;
      this._fsTimer = null;
      this._lastBaseSize = null;
      this._lastRelLeft = null;
      this._lastRelTop = null;
      this._lastAbsLeft = null;
      this._lastAbsTop = null;
      this._lastPositionMode = null;
      this._boundUpdatePosition = this.updatePosition.bind(this);
      this._boundScheduleUpdatePosition = this.scheduleUpdatePosition.bind(this);
      this._boundFullscreenChange = this._onFullscreenChange.bind(this);

      this._boundSubtitleMouseEnter = () => {
        this.setHoverLocked(true);
      };
      this._boundSubtitleMouseLeave = () => {
        if (!this.isDragging) {
          this.setHoverLocked(false);
        }
      };
      this._boundSubtitleMouseMove = () => {
        if (this.isDragging) return;
        this.setHoverLocked(true);
      };

      this._boundSubtitleMouseDown = (e) => {
        if (typeof e?.stopPropagation === "function") {
          e.stopPropagation();
        }
      };

      this._boundSubtitleMouseUp = (e) => {
        if (typeof e?.stopPropagation === "function") {
          e.stopPropagation();
        }
        if (this.isDragging) return;
        if (typeof window !== "undefined" && window.getSelection) {
          const sel = window.getSelection();
          const selText = sel ? sel.toString().trim() : "";
          if (selText && selText.length > 0) {
            this.activeHighlightTerm = selText;
            try {
              if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
                const vTime = (this.video && Number.isFinite(this.video.currentTime))
                  ? this.video.currentTime
                  : (this.currentCue?.startTime ?? null);
                chrome.runtime.sendMessage({
                  type: "JAPANESE_TEXT_CAPTURED",
                  text: selText,
                  source: "subtitle_selection",
                  sourceType: "video",
                  videoTimestamp: vTime,
                  timestamp: vTime,
                  cue: this.currentCue ? { ...this.currentCue } : null,
                }).catch(() => { });
                chrome.runtime.sendMessage({
                  type: "HIGHLIGHT_SUBTITLE_WORD",
                  text: selText
                }).catch(() => { });
              }
            } catch (_) { }
          }
        }
      };

      this._boundSubtitleClick = (e) => {
        if (typeof e?.stopPropagation === "function") {
          e.stopPropagation();
        }
        if (typeof e?.preventDefault === "function") {
          e.preventDefault();
        }
        if (this.isDragging) return;
        if (typeof window !== "undefined" && window.getSelection) {
          const sel = window.getSelection();
          const selText = sel ? sel.toString().trim() : "";
          if (selText && selText.length > 0) return;
        }

        const extractWordFn = (typeof window !== "undefined" && typeof window.extractJapaneseWordAtPosition === "function")
          ? window.extractJapaneseWordAtPosition
          : (typeof extractJapaneseWordAtPosition === "function" ? extractJapaneseWordAtPosition : null);
        const clientX = typeof e?.clientX === "number" ? e.clientX : 0;
        const clientY = typeof e?.clientY === "number" ? e.clientY : 0;
        let word = null;
        let tokenObj = null;
        const targetTokenEl = e?.target?.closest?.(".video-sub-token") || (e?.target?.getAttribute?.("data-surface") ? e.target : null);
        if (targetTokenEl) {
          if (this.subtitleEl) {
            this.subtitleEl.querySelectorAll(".video-sub-token").forEach(el => el.classList?.remove?.("is-active"));
          }
          targetTokenEl.classList?.add?.("is-active");
          word = targetTokenEl.getAttribute("data-surface");
          tokenObj = {
            surface: word,
            lemma: targetTokenEl.getAttribute("data-lemma") || word,
            reading: targetTokenEl.getAttribute("data-reading") || "",
            status: targetTokenEl.getAttribute("data-status") || "unstyled",
            jlpt_level: targetTokenEl.getAttribute("data-jlpt-level") || ""
          };
        } else if (extractWordFn) {
          word = extractWordFn(this.subtitleEl, clientX, clientY);
          if (word) {
            tokenObj = { surface: word, lemma: word, status: "unstyled" };
          }
        } else if (e?.target && e.target !== this.subtitleEl && e.target !== this.boxEl && e.target.textContent) {
          word = e.target.textContent.trim();
          if (word) {
            tokenObj = { surface: word, lemma: word, status: "unstyled" };
          }
        }

        let popup = (typeof window !== "undefined" && window.__kirokuVideoMiningPoc?.hudPopup) ||
          (typeof window !== "undefined" && window.__kirokuUnifiedPopup);
        if (!popup && typeof HudPopup === "function") {
          try {
            const host = (typeof window !== "undefined" && window.__kirokuVideoMiningPoc?.hudHost) || null;
            popup = new HudPopup(host);
            if (typeof window !== "undefined" && window.__kirokuVideoMiningPoc && !window.__kirokuVideoMiningPoc.hudPopup) {
              window.__kirokuVideoMiningPoc.hudPopup = popup;
            }
          } catch (_) {}
        }
        if (tokenObj && popup) {
          popup.showForToken(tokenObj, targetTokenEl || this.subtitleEl, this.currentCue, this.currentCue?.text);
        }
        if (word) {
          this.activeHighlightTerm = word;
          try {
            if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
              const vTime = (this.video && Number.isFinite(this.video.currentTime))
                ? this.video.currentTime
                : (this.currentCue?.startTime ?? null);
              chrome.runtime.sendMessage({
                type: "JAPANESE_TEXT_CAPTURED",
                text: word,
                source: "subtitle_click",
                sourceType: "video",
                videoTimestamp: vTime,
                timestamp: vTime,
                cue: this.currentCue ? { ...this.currentCue } : null,
              }).catch(() => { });
              chrome.runtime.sendMessage({
                type: "HIGHLIGHT_SUBTITLE_WORD",
                text: word
              }).catch(() => { });
            }
          } catch (_) { }
        }
      };

      this._boundHandlePointerDown = (e) => {
        if (e.button !== undefined && e.button !== 0) return; // Left button only
        if (!this.video || !this.container) return;

        const vRect = typeof this.video.getBoundingClientRect === "function"
          ? this.video.getBoundingClientRect()
          : { left: 0, top: 0, width: 800, height: 450 };
        if (vRect.width <= 0 || vRect.height <= 0) return;

        const boxRect = (this.boxEl && typeof this.boxEl.getBoundingClientRect === "function")
          ? this.boxEl.getBoundingClientRect()
          : (typeof this.container.getBoundingClientRect === "function" ? this.container.getBoundingClientRect() : null);
        const boxWidth = (boxRect && Number.isFinite(boxRect.width) && boxRect.width > 0 && boxRect.width < vRect.width)
          ? boxRect.width
          : Math.min(vRect.width * 0.8, 200);
        const boxHeight = (boxRect && Number.isFinite(boxRect.height) && boxRect.height > 0 && boxRect.height < vRect.height)
          ? boxRect.height
          : Math.max(30, Math.round(vRect.height * 0.08));

        this.isDragging = true;
        this._dragStartX = typeof e.clientX === "number" ? e.clientX : 0;
        this._dragStartY = typeof e.clientY === "number" ? e.clientY : 0;
        if (e.type === "pointerdown" && Number.isFinite(e.pointerId) && this.handleEl?.setPointerCapture) {
          try { this.handleEl.setPointerCapture(e.pointerId); } catch (_) { }
        }

        const relX = (typeof this.position?.relX === "number" && !isNaN(this.position.relX)) ? this.position.relX : 0.5;
        const relY = (typeof this.position?.relY === "number" && !isNaN(this.position.relY)) ? this.position.relY : 0.78;
        const desiredLeftInVideo = (relX * vRect.width) - (boxWidth / 2);
        const desiredTopInVideo = relY * vRect.height;
        const maxLeft = Math.max(0, vRect.width - boxWidth);
        const maxTop = Math.max(0, vRect.height - boxHeight);

        this._initialClampedLeft = Math.max(0, Math.min(maxLeft, desiredLeftInVideo));
        this._initialClampedTop = Math.max(0, Math.min(maxTop, desiredTopInVideo));

        this.setHoverLocked(true);

        if (this.handleEl) {
          setStyleProperty(this.handleEl, "cursor", "grabbing", "important");
          setStyleProperty(this.handleEl, "color", "#cc785c", "important");
        }

        if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
          window.addEventListener("pointermove", this._boundHandlePointerMove, true);
          window.addEventListener("pointerup", this._boundHandlePointerUp, true);
          window.addEventListener("pointercancel", this._boundHandlePointerUp, true);
          window.addEventListener("mousemove", this._boundHandlePointerMove, true);
          window.addEventListener("mouseup", this._boundHandlePointerUp, true);
        }

        if (typeof e.preventDefault === "function") {
          e.preventDefault();
        }
        if (typeof e.stopPropagation === "function") {
          e.stopPropagation();
        }
      };

      this._boundHandlePointerMove = (e) => {
        if (!this.isDragging || !this.video || !this.container) return;

        const vRect = typeof this.video.getBoundingClientRect === "function"
          ? this.video.getBoundingClientRect()
          : { left: 0, top: 0, width: 800, height: 450 };
        if (vRect.width <= 0 || vRect.height <= 0) return;

        const boxRect = (this.boxEl && typeof this.boxEl.getBoundingClientRect === "function")
          ? this.boxEl.getBoundingClientRect()
          : (typeof this.container.getBoundingClientRect === "function" ? this.container.getBoundingClientRect() : null);
        const boxWidth = (boxRect && Number.isFinite(boxRect.width) && boxRect.width > 0 && boxRect.width < vRect.width)
          ? boxRect.width
          : Math.min(vRect.width * 0.8, 200);
        const boxHeight = (boxRect && Number.isFinite(boxRect.height) && boxRect.height > 0 && boxRect.height < vRect.height)
          ? boxRect.height
          : Math.max(30, Math.round(vRect.height * 0.08));

        const clientX = typeof e.clientX === "number" ? e.clientX : this._dragStartX;
        const clientY = typeof e.clientY === "number" ? e.clientY : this._dragStartY;

        const dx = clientX - this._dragStartX;
        const dy = clientY - this._dragStartY;

        const newLeftInVideo = this._initialClampedLeft + dx;
        const newTopInVideo = this._initialClampedTop + dy;

        const maxLeft = Math.max(0, vRect.width - boxWidth);
        const maxTop = Math.max(0, vRect.height - boxHeight);
        const clampedLeft = Math.max(0, Math.min(maxLeft, newLeftInVideo));
        const clampedTop = Math.max(0, Math.min(maxTop, newTopInVideo));

        const newRelX = vRect.width > 0 ? Math.max(0, Math.min(1.0, (clampedLeft + boxWidth / 2) / vRect.width)) : 0.5;
        const newRelY = vRect.height > 0 ? Math.max(0, Math.min(1.0, clampedTop / vRect.height)) : 0.78;

        this.position = { relX: newRelX, relY: newRelY };
        this.updatePosition();
      };

      this._boundHandlePointerUp = (e) => {
        if (!this.isDragging) return;
        this.isDragging = false;

        if (this.handleEl) {
          setStyleProperty(this.handleEl, "cursor", "grab", "important");
          setStyleProperty(this.handleEl, "color", "rgba(255, 255, 255, 0.5)", "important");
        }

        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
          window.removeEventListener("pointermove", this._boundHandlePointerMove, true);
          window.removeEventListener("pointerup", this._boundHandlePointerUp, true);
          window.removeEventListener("pointercancel", this._boundHandlePointerUp, true);
          window.removeEventListener("mousemove", this._boundHandlePointerMove, true);
          window.removeEventListener("mouseup", this._boundHandlePointerUp, true);
        }

        this.setHoverLocked(false);

        if (typeof this.onPositionChanged === "function") {
          this.onPositionChanged(this.position);
        }
      };

      this._boundDragOver = (e) => {
        e.preventDefault();
        if (this.boxEl) {
          this.boxEl.style.borderColor = "#cc785c";
        }
      };
      this._boundDragLeave = () => {
        if (this.boxEl) {
          this.boxEl.style.borderColor = "rgba(255, 255, 255, 0.2)";
        }
      };
      this._boundDrop = (e) => {
        e.preventDefault();
        if (this.boxEl) {
          this.boxEl.style.borderColor = "rgba(255, 255, 255, 0.2)";
        }
        const file = e.dataTransfer?.files?.[0];
        if (file && typeof this.onFileDropped === "function") {
          this.onFileDropped(file);
        }
      };
    }

    setPosition(pos) {
      if (!pos) return;
      if (typeof pos === "string") {
        if (pos === "top") pos = { relX: 0.5, relY: 0.12 };
        else if (pos === "bottom") pos = { relX: 0.5, relY: 0.78 };
        else if (pos === "center") pos = { relX: 0.5, relY: 0.5 };
      }
      const relX = typeof pos.relX === "number" && !isNaN(pos.relX) ? Math.max(0, Math.min(1.0, pos.relX)) : 0.5;
      const relY = typeof pos.relY === "number" && !isNaN(pos.relY) ? Math.max(0, Math.min(1.0, pos.relY)) : 0.78;
      this.position = { relX, relY };
      this.updatePosition();
    }

    setFontSize(size) {
      if (typeof size === "number" && size > 0) {
        this.customFontSize = size;
        if (this.subtitleEl) {
          setStyleProperty(this.subtitleEl, "fontSize", `${size}px`, "important");
          setStyleProperty(this.subtitleEl, "font-size", `${size}px`, "important");
        }
      }
    }

    setBlur(isBlurred) {
      this.isBlurred = Boolean(isBlurred);
      if (this.boxEl) {
        if (this.isBlurred) {
          this.boxEl.classList.add("is-blurred");
          setStyleProperty(this.boxEl, "filter", "blur(6px)", "important");
        } else {
          this.boxEl.classList.remove("is-blurred");
          setStyleProperty(this.boxEl, "filter", "none", "important");
        }
      }
    }

    setOpacity(val) {
      const num = typeof val === "number" ? val : parseFloat(val);
      if (!isNaN(num)) {
        this.customOpacity = Math.max(0.0, Math.min(1.0, num));
        if (this.boxEl) {
          setStyleProperty(this.boxEl, "background", `rgba(0, 0, 0, ${this.customOpacity})`, "important");
          setStyleProperty(this.boxEl, "borderColor", `rgba(255, 255, 255, ${0.22 * Math.min(1, this.customOpacity + 0.2)})`, "important");
          setStyleProperty(this.boxEl, "opacity", "1", "important");
        }
        if (this.container) {
          setStyleProperty(this.container, "opacity", "1", "important");
        }
        if (this.subtitleEl) {
          setStyleProperty(this.subtitleEl, "opacity", "1", "important");
          setStyleProperty(this.subtitleEl, "color", "#ffffff", "important");
        }
      }
    }

    setFuriganaMode(mode) {
      this.furiganaMode = mode || "all";
      if (this.currentCue) {
        this.renderCue(this.currentCue);
      }
    }

    _renderTextWithFurigana(text) {
      if (!this.subtitleEl) return;
      const rawText = String(text || "");
      if (!rawText.includes("<ruby>") && !rawText.includes("<rt>") && !rawText.includes("[")) {
        this.subtitleEl.textContent = rawText;
        return;
      }
      if (this.furiganaMode === "none") {
        const cleaned = rawText
          .replace(/<rt[^>]*>[\s\S]*?<\/rt>/gi, "")
          .replace(/<rp[^>]*>[\s\S]*?<\/rp>/gi, "")
          .replace(/<[^>]+>/g, "")
          .replace(/\[[^\]]*\]/g, "");
        this.subtitleEl.textContent = cleaned;
        return;
      }
      const rubyRegex = /<ruby[^>]*>(.*?)<rt[^>]*>(.*?)<\/rt><\/ruby>|([^<]+)/gi;
      let match;
      let hasRuby = false;
      while ((match = rubyRegex.exec(rawText)) !== null) {
        if (match[1] && match[2]) {
          hasRuby = true;
          const rubyEl = document.createElement("ruby");
          rubyEl.textContent = match[1];
          const rtEl = document.createElement("rt");
          rtEl.textContent = match[2];
          rubyEl.appendChild(rtEl);
          this.subtitleEl.appendChild(rubyEl);
        } else if (match[3]) {
          const txtNode = typeof document.createTextNode === "function" ? document.createTextNode(match[3]) : match[3];
          if (typeof txtNode === "string") {
            const span = document.createElement("span");
            span.textContent = txtNode;
            this.subtitleEl.appendChild(span);
          } else {
            this.subtitleEl.appendChild(txtNode);
          }
        }
      }
      if (!hasRuby && !this.subtitleEl.textContent) {
        this.subtitleEl.textContent = rawText.replace(/<[^>]+>/g, "");
      }
    }

    getPosition() {
      return { ...this.position };
    }

    resetPosition() {
      this.position = { relX: 0.5, relY: 0.78 };
      this.updatePosition();
    }

    getTargetContainer() {
      if (!this.video) return (typeof document !== "undefined" ? document.body : null);
      const fsEl = getFullscreenElement();
      if (fsEl) {
        // Fullscreen container containing the video (HiAnime, YouTube, Netflix player wrappers)
        if (fsEl !== this.video && typeof fsEl.contains === "function" && fsEl.contains(this.video)) {
          const compPos = typeof getComputedStyle === "function" ? getComputedStyle(fsEl)?.position : fsEl.style?.position;
          if (!compPos || compPos === "static") {
            setStyleProperty(fsEl, "position", "relative");
          }
          return fsEl;
        }
        // Native video element fullscreened directly
        if (fsEl === this.video) {
          const p = this.video.parentElement;
          if (p) {
            const compPos = typeof getComputedStyle === "function" ? getComputedStyle(p)?.position : p.style?.position;
            if (!compPos || compPos === "static") {
              setStyleProperty(p, "position", "relative");
            }
            return p;
          }
          return fsEl;
        }
        return fsEl;
      }
      // Windowed mode: Find player container wrapper if present, else video.parentElement
      const playerWrapper = (this.video.closest && this.video.closest(".jwplayer, #player, .video-js, [class*='player'], .art-video-player, #megacloud-player, .html5-video-player, .watch-video")) || this.video.parentElement;
      return playerWrapper || (typeof document !== "undefined" ? document.body : null);
    }

    ensureStylesMounted() {
      if (typeof document === "undefined") return;
      let styleEl = document.getElementById("ankiminer-video-overlay-styles");
      if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.id = "ankiminer-video-overlay-styles";
        styleEl.textContent = [
          "#ankiminer-video-subtitle-box {",
          "  display: inline-flex !important;",
          "  flex-direction: row !important;",
          "  flex-wrap: nowrap !important;",
          "  align-items: center !important;",
          "  justify-content: flex-start !important;",
          "  position: relative !important;",
          "  pointer-events: auto !important;",
          "  background: #141311 !important;",
          "  padding: 6px 14px 6px 8px !important;",
          "  border-radius: 2px !important;",
          "  border: 2px solid #000000 !important;",
          "  outline: 1px solid #32302C !important;",
          "  outline-offset: -3px !important;",
          "  box-shadow: 5px 5px 0 #000000 !important;",
          "  box-sizing: border-box !important;",
          "  max-width: 95vw !important;",
          "  user-select: text !important;",
          "  -webkit-user-select: text !important;",
          "  gap: 8px !important;",
          "  transition: filter 160ms ease, background 160ms ease !important;",
          "}",
          "#ankiminer-video-subtitle-handle {",
          "  display: inline-flex !important;",
          "  align-items: center !important;",
          "  justify-content: center !important;",
          "  cursor: grab !important;",
          "  color: #8E8A81 !important;",
          "  background: #242320 !important;",
          "  padding: 4px 4px !important;",
          "  margin-right: 4px !important;",
          "  border-radius: 2px !important;",
          "  user-select: none !important;",
          "  -webkit-user-select: none !important;",
          "  touch-action: none !important;",
          "  flex-shrink: 0 !important;",
          "  align-self: center !important;",
          "  transition: background 140ms ease, color 140ms ease !important;",
          "}",
          "#ankiminer-video-subtitle-handle:hover {",
          "  background: #D94B38 !important;",
          "  color: #F0ECE3 !important;",
          "}",
          ".video-sub-token {",
          "  display: inline !important;",
          "  background: transparent !important;",
          "  margin: 0 !important;",
          "  padding: 0 2px !important;",
          "  cursor: pointer !important;",
          "  user-select: none !important;",
          "  -webkit-user-select: none !important;",
          "  border-radius: 2px !important;",
          "  transition: background-color 120ms ease, color 120ms ease !important;",
          "}",
          ".video-sub-token:hover:not(.is-active) {",
          "  background: #2E2C28 !important;",
          "  color: #F0ECE3 !important;",
          "}",
          ".video-sub-token.is-active {",
          "  background: rgba(255, 255, 255, 0.18) !important;",
          "  color: #FFFFFF !important;",
          "  font-weight: 700 !important;",
          "  padding: 1px 4px !important;",
          "  border-radius: 3px !important;",
          "  box-shadow: inset 0 -2px 0 rgba(255, 255, 255, 0.85) !important;",
          "  text-decoration: none !important;",
          "}",
          ".video-sub-token.mined {",
          "  color: #d4884f !important;",
          "  text-decoration: underline !important;",
          "  text-decoration-color: rgba(212, 136, 79, 0.45) !important;",
          "  text-underline-offset: 3px !important;",
          "  text-decoration-thickness: 1.5px !important;",
          "}",
          ".video-sub-token.should-know {",
          "  color: #5db872 !important;",
          "  text-decoration: underline !important;",
          "  text-decoration-color: rgba(93, 184, 114, 0.45) !important;",
          "  text-underline-offset: 3px !important;",
          "  text-decoration-thickness: 1.5px !important;",
          "}",
          ".video-sub-token.unstyled {",
          "  color: inherit !important;",
          "  text-decoration: none !important;",
          "}"
        ].join("\n");

        const target = document.head || document.documentElement || document.body;
        if (target) {
          target.appendChild(styleEl);
        }
      }
    }

    ensureMounted() {
      this.ensureStylesMounted();
      if (!this.container || !this.video) return;
      const target = this.getTargetContainer();
      if (!target) return;
      if (!this.container.isConnected || this.container.parentElement !== target) {
        target.appendChild(this.container);
      }
    }

    mount(video) {
      this.unmount();
      if (!video) return;
      this.video = video;
      this.ensureStylesMounted();

      // Ensure container element exists
      let container = document.getElementById("ankiminer-video-overlay-container");
      if (!container) {
        container = document.createElement("div");
        container.id = "ankiminer-video-overlay-container";
        container.className = "ankiminer-video-overlay-container";

        container.style.cssText = [
          "position: fixed !important",
          "display: none !important",
          "visibility: hidden !important",
          "opacity: 0 !important",
          "pointer-events: none !important",
          "z-index: 2147483647 !important",
          "box-sizing: border-box !important",
          "margin: 0 !important",
          "padding: 0 !important",
          "transition: opacity 0.15s ease !important"
        ].join("; ");

        const box = document.createElement("div");
        box.id = "ankiminer-video-subtitle-box";
        box.className = "ankiminer-video-subtitle-box";
        box.style.cssText = [
          "display: inline-flex !important",
          "flex-direction: row !important",
          "flex-wrap: nowrap !important",
          "align-items: center !important",
          "justify-content: flex-start !important",
          "position: relative !important",
          "pointer-events: auto !important",
          "background: #141311 !important",
          "padding: 6px 14px 6px 8px !important",
          "border-radius: 2px !important",
          "border: 2px solid #000000 !important",
          "outline: 1px solid #32302C !important",
          "outline-offset: -3px !important",
          "box-shadow: 5px 5px 0 #000000 !important",
          "box-sizing: border-box !important",
          "max-width: 95vw !important",
          "gap: 8px !important",
          "user-select: text !important",
          "-webkit-user-select: text !important",
          "transition: filter 160ms ease, background 160ms ease !important"
        ].join("; ");

        const handle = document.createElement("div");
        handle.id = "ankiminer-video-subtitle-handle";
        handle.className = "ankiminer-video-subtitle-handle";
        handle.title = "Drag to reposition subtitles";
        handle.setAttribute("aria-label", "Drag subtitle overlay");
        handle.style.cssText = [
          "display: inline-flex !important",
          "align-items: center !important",
          "justify-content: center !important",
          "cursor: grab !important",
          "color: rgba(255, 255, 255, 0.5) !important",
          "padding: 2px 4px !important",
          "margin-right: 4px !important",
          "border-radius: 3px !important",
          "user-select: none !important",
          "-webkit-user-select: none !important",
          "touch-action: none !important",
          "flex-shrink: 0 !important",
          "align-self: center !important",
          "transition: color 0.15s ease, opacity 0.15s ease !important"
        ].join("; ");

        if (typeof document.createElementNS === "function") {
          try {
            const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
            svg.setAttribute("width", "10");
            svg.setAttribute("height", "10");
            svg.setAttribute("viewBox", "0 0 10 10");
            svg.setAttribute("fill", "none");
            svg.style.cssText = "display: block; pointer-events: none;";
            const circles = [
              [3, 3], [7, 3],
              [3, 7], [7, 7]
            ];
            circles.forEach(([cx, cy]) => {
              const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
              circle.setAttribute("cx", String(cx));
              circle.setAttribute("cy", String(cy));
              circle.setAttribute("r", "1.3");
              circle.setAttribute("fill", "currentColor");
              svg.appendChild(circle);
            });
            handle.appendChild(svg);
          } catch (_) {
            handle.textContent = "::";
          }
        } else {
          handle.textContent = "::";
        }

        const span = document.createElement("span");
        span.id = "ankiminer-video-subtitle";
        span.className = "ankiminer-video-subtitle";
        span.style.cssText = [
          "display: none !important",
          "user-select: text !important",
          "-webkit-user-select: text !important",
          "pointer-events: auto !important",
          "cursor: pointer !important",
          "color: #ffffff !important",
          "background: transparent !important",
          "border: none !important",
          "padding: 0 !important",
          "font-family: 'Noto Sans JP', 'Noto Serif JP', -apple-system, BlinkMacSystemFont, 'Segoe UI', Meiryo, sans-serif !important",
          "font-size: 24px !important",
          "font-weight: 500 !important",
          "line-height: 1.4 !important",
          "text-shadow: 0 2px 4px rgba(0, 0, 0, 0.9) !important",
          "word-break: break-word !important",
          "white-space: pre-wrap !important"
        ].join("; ");

        box.appendChild(handle);
        box.appendChild(span);
        container.appendChild(box);

        this.container = container;
        this.boxEl = box;
        this.handleEl = handle;
        this.subtitleEl = span;
      } else {
        this.container = container;
        this.boxEl = container.querySelector("#ankiminer-video-subtitle-box") || container;
        this.handleEl = container.querySelector("#ankiminer-video-subtitle-handle");
        this.subtitleEl = container.querySelector("#ankiminer-video-subtitle");
        if (this.boxEl && this.boxEl !== container) {
          setStyleProperty(this.boxEl, "display", "inline-flex", "important");
          setStyleProperty(this.boxEl, "flexDirection", "row", "important");
          setStyleProperty(this.boxEl, "flex-direction", "row", "important");
          setStyleProperty(this.boxEl, "flexWrap", "nowrap", "important");
          setStyleProperty(this.boxEl, "flex-wrap", "nowrap", "important");
          setStyleProperty(this.boxEl, "alignItems", "center", "important");
          setStyleProperty(this.boxEl, "justifyContent", "flex-start", "important");
        }
        if (!this.handleEl && this.subtitleEl) {
          const box = document.createElement("div");
          box.id = "ankiminer-video-subtitle-box";
          box.className = "ankiminer-video-subtitle-box";
          const handle = document.createElement("div");
          handle.id = "ankiminer-video-subtitle-handle";
          handle.className = "ankiminer-video-subtitle-handle";
          handle.title = "Drag to reposition subtitles";
          handle.setAttribute("aria-label", "Drag subtitle overlay");
          handle.style.cssText = [
            "display: inline-flex !important",
            "align-items: center !important",
            "justify-content: center !important",
            "cursor: grab !important",
            "color: rgba(255, 255, 255, 0.5) !important",
            "padding: 2px 4px !important",
            "margin-right: 6px !important",
            "border-radius: 3px !important",
            "user-select: none !important",
            "-webkit-user-select: none !important",
            "touch-action: none !important",
            "flex-shrink: 0 !important",
            "align-self: center !important"
          ].join("; ");
          if (typeof document.createElementNS === "function") {
            try {
              const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
              svg.setAttribute("width", "10");
              svg.setAttribute("height", "10");
              svg.setAttribute("viewBox", "0 0 10 10");
              svg.setAttribute("fill", "none");
              svg.style.cssText = "display: block; pointer-events: none;";
              const circles = [[3, 3], [7, 3], [3, 7], [7, 7]];
              circles.forEach(([cx, cy]) => {
                const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
                circle.setAttribute("cx", String(cx));
                circle.setAttribute("cy", String(cy));
                circle.setAttribute("r", "1.3");
                circle.setAttribute("fill", "currentColor");
                svg.appendChild(circle);
              });
              handle.appendChild(svg);
            } catch (_) {
              handle.textContent = "::";
            }
          } else {
            handle.textContent = "::";
          }
          if (this.subtitleEl.parentElement) {
            this.subtitleEl.parentElement.insertBefore(box, this.subtitleEl);
          }
          box.appendChild(handle);
          box.appendChild(this.subtitleEl);
          this.boxEl = box;
          this.handleEl = handle;
        }
      }

      this.ensureMounted();

      // Attach subtitle hover-lock and word detection listeners
      if (this.subtitleEl && typeof this.subtitleEl.addEventListener === "function") {
        this.subtitleEl.addEventListener("mouseenter", this._boundSubtitleMouseEnter);
        this.subtitleEl.addEventListener("mouseleave", this._boundSubtitleMouseLeave);
        this.subtitleEl.addEventListener("mousemove", this._boundSubtitleMouseMove);
        this.subtitleEl.addEventListener("mousedown", this._boundSubtitleMouseDown);
        this.subtitleEl.addEventListener("mouseup", this._boundSubtitleMouseUp);
        this.subtitleEl.addEventListener("click", this._boundSubtitleClick);
      }
      if (this.boxEl && typeof this.boxEl.addEventListener === "function") {
        this.boxEl.addEventListener("mousedown", this._boundSubtitleMouseDown);
        this.boxEl.addEventListener("mouseup", this._boundSubtitleMouseUp);
        this.boxEl.addEventListener("click", this._boundSubtitleClick);
      }

      // Attach handle dragging listeners
      if (this.handleEl && typeof this.handleEl.addEventListener === "function") {
        this.handleEl.addEventListener("pointerdown", this._boundHandlePointerDown);
        this.handleEl.addEventListener("mousedown", this._boundHandlePointerDown);
      }

      // Attach drag and drop listeners
      if (this.container && typeof this.container.addEventListener === "function") {
        this.container.addEventListener("dragover", this._boundDragOver);
        this.container.addEventListener("dragleave", this._boundDragLeave);
        this.container.addEventListener("drop", this._boundDrop);
      }
      if (this.video && typeof this.video.addEventListener === "function") {
        this.video.addEventListener("dragover", this._boundDragOver);
        this.video.addEventListener("dragleave", this._boundDragLeave);
        this.video.addEventListener("drop", this._boundDrop);
        this.video.addEventListener("resize", this._boundScheduleUpdatePosition);
        this.video.addEventListener("loadedmetadata", this._boundScheduleUpdatePosition);
        this.video.addEventListener("loadeddata", this._boundScheduleUpdatePosition);
        this.video.addEventListener("canplay", this._boundScheduleUpdatePosition);
        this.video.addEventListener("play", this._boundScheduleUpdatePosition);
        this.video.addEventListener("seeked", this._boundScheduleUpdatePosition);
      }

      this.updatePosition();

      // Listen for resizing, scroll, and fullscreen changes
      if (typeof ResizeObserver !== "undefined") {
        this.resizeObserver = new ResizeObserver(() => this.scheduleUpdatePosition());
        this.resizeObserver.observe(video);
      }
      window.addEventListener("resize", this._boundScheduleUpdatePosition);
      window.addEventListener("scroll", this._boundScheduleUpdatePosition, { passive: true });
      document.addEventListener("fullscreenchange", this._boundFullscreenChange);
      document.addEventListener("webkitfullscreenchange", this._boundFullscreenChange);
      document.addEventListener("mozfullscreenchange", this._boundFullscreenChange);
      document.addEventListener("MSFullscreenChange", this._boundFullscreenChange);
    }

    _onFullscreenChange() {
      const fsEl = getFullscreenElement();
      if (fsEl && fsEl === this.video) {
        const selector = ".jwplayer, #player, .video-js, [class*='player'], .art-video-player, #megacloud-player, .html5-video-player, .watch-video, .player-container, [id*='player']";
        const container = (this.video.closest && this.video.closest(selector)) || this.video.parentElement;
        if (container && container !== this.video && typeof container.requestFullscreen === "function") {
          container.requestFullscreen().catch(() => { });
        }
      }
      this.ensureMounted();
      this.updatePosition();
      if (this.currentCue) {
        this.renderCue(this.currentCue);
      }
      if (this._fsTimer) clearTimeout(this._fsTimer);
      if (this._fsTimer2) clearTimeout(this._fsTimer2);
      this._fsTimer = setTimeout(() => {
        this.ensureMounted();
        this.updatePosition();
        if (this.currentCue) {
          this.renderCue(this.currentCue);
        }
      }, 90);
      this._fsTimer2 = setTimeout(() => {
        this.ensureMounted();
        this.updatePosition();
        if (this.currentCue) {
          this.renderCue(this.currentCue);
        }
      }, 250);
    }

    syncNativeTextTrack(cue) {
      // Disabled: native TextTrack VTTCues are unmovable, non-draggable, and lack tactile word tokenization.
      // All subtitles in both windowed and fullscreen are rendered via the unified draggable SubtitleOverlayRenderer.
      if (this._fallbackTrack) {
        try { this._fallbackTrack.mode = "disabled"; } catch (_) { }
      }
      return;
    }

    scheduleUpdatePosition() {
      if (this._rafPositionId !== null) return;
      if (typeof requestAnimationFrame === "function") {
        this._rafPositionId = requestAnimationFrame(() => {
          this._rafPositionId = null;
          this.updatePosition();
        });
      } else {
        this.updatePosition();
      }
    }

    updatePosition() {
      if (!this.container || !this.video) return;

      this.ensureMounted();

      const vRect = typeof this.video.getBoundingClientRect === "function"
        ? this.video.getBoundingClientRect()
        : { top: 0, left: 0, width: 0, height: 0 };

      if (vRect.width <= 0 || vRect.height <= 0) return;

      const target = this.container.parentElement;
      const isBodyTarget = !target || target === document.body || target === document.documentElement;

      if (this.subtitleEl) {
        const baseSize = this.customFontSize || Math.max(16, Math.min(38, Math.round(vRect.height * 0.045)));
        if (this._lastBaseSize !== baseSize) {
          this._lastBaseSize = baseSize;
          setStyleProperty(this.subtitleEl, "fontSize", `${baseSize}px`, "important");
          setStyleProperty(this.subtitleEl, "font-size", `${baseSize}px`, "important");
        }
      }

      const boxRect = (this.boxEl && typeof this.boxEl.getBoundingClientRect === "function")
        ? this.boxEl.getBoundingClientRect()
        : (typeof this.container.getBoundingClientRect === "function" ? this.container.getBoundingClientRect() : null);
      const boxWidth = (boxRect && Number.isFinite(boxRect.width) && boxRect.width > 0 && boxRect.width < vRect.width)
        ? boxRect.width
        : Math.min(vRect.width * 0.8, 200);
      const boxHeight = (boxRect && Number.isFinite(boxRect.height) && boxRect.height > 0 && boxRect.height < vRect.height)
        ? boxRect.height
        : Math.max(30, Math.round(vRect.height * 0.08));

      const relX = (typeof this.position?.relX === "number" && !isNaN(this.position.relX)) ? this.position.relX : 0.5;
      const relY = (typeof this.position?.relY === "number" && !isNaN(this.position.relY)) ? this.position.relY : 0.78;

      const desiredLeftInVideo = (relX * vRect.width) - (boxWidth / 2);
      const desiredTopInVideo = relY * vRect.height;

      const maxLeft = Math.max(0, vRect.width - boxWidth);
      const maxTop = Math.max(0, vRect.height - boxHeight);

      const clampedLeftInVideo = Math.max(0, Math.min(maxLeft, desiredLeftInVideo));
      const clampedTopInVideo = Math.max(0, Math.min(maxTop, desiredTopInVideo));

      if (!isBodyTarget) {
        // Ensure non-body target establishes a containing block
        const targetPos = typeof getComputedStyle === "function"
          ? getComputedStyle(target).position
          : (target.style ? target.style.position : "");
        if (!targetPos || targetPos === "static") {
          setStyleProperty(target, "position", "relative");
        }

        const tRect = typeof target.getBoundingClientRect === "function"
          ? target.getBoundingClientRect()
          : { top: 0, left: 0, width: vRect.width, height: vRect.height };

        const relLeft = Math.round(vRect.left - tRect.left + clampedLeftInVideo);
        const relTop = Math.round(vRect.top - tRect.top + clampedTopInVideo);

        if (this._lastRelLeft !== relLeft || this._lastRelTop !== relTop || this._lastPositionMode !== "absolute") {
          this._lastRelLeft = relLeft;
          this._lastRelTop = relTop;
          this._lastPositionMode = "absolute";
          setStyleProperty(this.container, "position", "absolute", "important");
          setStyleProperty(this.container, "top", `${relTop}px`, "important");
          setStyleProperty(this.container, "left", `${relLeft}px`, "important");
          setStyleProperty(this.container, "width", "auto", "important");
          setStyleProperty(this.container, "bottom", "auto", "important");
          setStyleProperty(this.container, "height", "auto", "important");
          setStyleProperty(this.container, "z-index", "2147483647", "important");
        }
      } else {
        const absLeft = Math.round(vRect.left + clampedLeftInVideo);
        const absTop = Math.round(vRect.top + clampedTopInVideo);

        if (this._lastAbsLeft !== absLeft || this._lastAbsTop !== absTop || this._lastPositionMode !== "fixed") {
          this._lastAbsLeft = absLeft;
          this._lastAbsTop = absTop;
          this._lastPositionMode = "fixed";
          setStyleProperty(this.container, "position", "fixed", "important");
          setStyleProperty(this.container, "top", `${absTop}px`, "important");
          setStyleProperty(this.container, "left", `${absLeft}px`, "important");
          setStyleProperty(this.container, "width", "auto", "important");
          setStyleProperty(this.container, "bottom", "auto", "important");
          setStyleProperty(this.container, "height", "auto", "important");
          setStyleProperty(this.container, "z-index", "2147483647", "important");
        }
      }
    }

    setHoverLocked(locked) {
      this.isHoverLocked = Boolean(locked);
      if (!this.isHoverLocked && this.pendingCue !== undefined) {
        const cue = this.pendingCue;
        this.pendingCue = undefined;
        this.renderCue(cue);
      }
    }

    setDisplayEnabled(enabled) {
      this.displayEnabled = Boolean(enabled);
      if (!this.displayEnabled) {
        if (this.subtitleEl) {
          this.subtitleEl.textContent = "";
          setStyleProperty(this.subtitleEl, "display", "none", "important");
        }
        if (this.container) {
          setStyleProperty(this.container, "opacity", "0", "important");
          setStyleProperty(this.container, "visibility", "hidden", "important");
          setStyleProperty(this.container, "display", "none", "important");
          setStyleProperty(this.container, "pointer-events", "none", "important");
          this.container.removeAttribute("data-active-cue");
        }
      } else {
        if (this.container) {
          setStyleProperty(this.container, "display", "flex", "important");
        }
        if (this.currentCue && this.currentCue.text) {
          this.renderCue(this.currentCue);
        } else {
          this.renderCue(null);
        }
      }
    }

    _renderTokens(tokens) {
      if (!this.subtitleEl) return;
      if (typeof this.subtitleEl.replaceChildren === "function") {
        this.subtitleEl.replaceChildren();
      } else {
        while (this.subtitleEl.firstChild) {
          this.subtitleEl.removeChild(this.subtitleEl.firstChild);
        }
        this.subtitleEl.textContent = "";
      }

      for (const token of tokens) {
        if (!token) continue;
        const span = document.createElement("span");
        const rawStatus = token.status || "unstyled";
        const normalizedStatus = rawStatus === "should_know" ? "should-know" : rawStatus;
        const statusClass = rawStatus === normalizedStatus ? rawStatus : `${normalizedStatus} ${rawStatus}`;
        span.className = `video-sub-token ${statusClass}`;
        span.setAttribute("data-surface", token.surface || token.text || "");
        span.setAttribute("data-lemma", token.lemma || "");
        span.setAttribute("data-status", rawStatus);
        if (token.reading) span.setAttribute("data-reading", token.reading);
        if (token.jlpt_level) span.setAttribute("data-jlpt-level", token.jlpt_level);

        const surfaceText = token.surface || token.text || "";
        const hasKanji = /[\u4E00-\u9FAF\u3400-\u4DBF]/.test(surfaceText);
        const showFuri = this.furiganaMode !== "hidden" && this.furiganaMode !== "none";
        const tokenLvl = String(token.jlpt_level || "").toUpperCase();
        const isKnownOrBasic = Boolean(
          token.known === true ||
          rawStatus === "known" ||
          rawStatus === "mined" ||
          tokenLvl === "N5" ||
          tokenLvl === "N4"
        );
        const hoverOnly = this.furiganaMode === "hover" || (this.furiganaMode === "advanced_only" && isKnownOrBasic);
        if (showFuri && hasKanji && token.reading && token.reading !== surfaceText) {
          const ruby = document.createElement("ruby");
          ruby.textContent = surfaceText;
          const rt = document.createElement("rt");
          rt.textContent = token.reading;
          rt.style.fontSize = "0.52em";
          rt.style.opacity = hoverOnly ? "0" : "0.9";
          rt.style.transition = "opacity 120ms ease";
          if (hoverOnly) {
            ruby.addEventListener("mouseenter", () => { rt.style.opacity = "0.95"; });
            ruby.addEventListener("mouseleave", () => { rt.style.opacity = "0"; });
          }
          ruby.appendChild(rt);
          span.appendChild(ruby);
        } else {
          span.textContent = surfaceText;
        }

        setStyleProperty(span, "display", "inline", "important");
        setStyleProperty(span, "background", "transparent", "important");
        setStyleProperty(span, "margin", "0", "important");
        setStyleProperty(span, "padding", "0", "important");
        setStyleProperty(span, "cursor", "pointer", "important");
        setStyleProperty(span, "user-select", "none", "important");
        setStyleProperty(span, "-webkit-user-select", "none", "important");

        if (this.annotatorColorsEnabled !== false && normalizedStatus === "mined") {
          setStyleProperty(span, "color", "#d4884f", "important");
          setStyleProperty(span, "text-decoration", "underline", "important");
          setStyleProperty(span, "text-decoration-color", "rgba(212, 136, 79, 0.45)", "important");
          setStyleProperty(span, "text-underline-offset", "3px", "important");
          setStyleProperty(span, "text-decoration-thickness", "1.5px", "important");
        } else if (this.annotatorColorsEnabled !== false && normalizedStatus === "should-know") {
          setStyleProperty(span, "color", "#5db872", "important");
          setStyleProperty(span, "text-decoration", "underline", "important");
          setStyleProperty(span, "text-decoration-color", "rgba(93, 184, 114, 0.45)", "important");
          setStyleProperty(span, "text-underline-offset", "3px", "important");
          setStyleProperty(span, "text-decoration-thickness", "1.5px", "important");
        } else {
          setStyleProperty(span, "color", "inherit", "important");
          setStyleProperty(span, "text-decoration", "none", "important");
        }

        this.subtitleEl.appendChild(span);
      }
    }

    tokenizeCueText(text) {
      if (!text || typeof text !== "string") return null;
      const clean = text.trim();
      if (!clean) return null;
      if (!this._sudachiTokensCache) this._sudachiTokensCache = new Map();
      if (this._sudachiTokensCache.has(clean)) {
        return this._sudachiTokensCache.get(clean);
      }
      this._requestSudachiTokens(clean);
      // Finding E2: Do NOT create a synthetic single-token representing the whole sentence!
      // Return null so the subtitle renderer outputs plain textContent until genuine tokens arrive.
      return null;
    }

    _requestSudachiTokens(text) {
      if (!text || this._pendingSudachi?.has(text)) return;
      if (!this._pendingSudachi) this._pendingSudachi = new Set();
      this._pendingSudachi.add(text);
      if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage({ type: "TOKENIZE_SENTENCE", text }).then((resp) => {
          this._pendingSudachi?.delete(text);
          if (resp?.ok && Array.isArray(resp.tokens) && resp.tokens.length > 0) {
            const cleanTokens = resp.tokens.map(t => ({
              surface: t.surface,
              lemma: t.lemma || t.surface,
              text: t.surface,
              reading: t.reading || "",
              status: t.status || "unstyled",
              jlpt_level: t.jlpt_level || ""
            })).filter(t => t.surface && t.surface.trim().length > 0);
            if (cleanTokens.length > 0) {
              if (!this._sudachiTokensCache) this._sudachiTokensCache = new Map();
              if (this._sudachiTokensCache.size >= 300) {
                const firstKey = this._sudachiTokensCache.keys().next().value;
                this._sudachiTokensCache.delete(firstKey);
              }
              this._sudachiTokensCache.set(text, cleanTokens);
              if (this.currentCue && this.currentCue.text?.trim() === text) {
                this.currentCue.tokens = cleanTokens;
                this._renderTokens(cleanTokens);
              }
            }
          }
        }).catch(() => {
          this._pendingSudachi?.delete(text);
        });
      }
    }

    renderCue(cue) {
      this.currentCue = cue;
      if (!this.subtitleEl || !this.container) return;
      if (this.displayEnabled === false) {
        setStyleProperty(this.subtitleEl, "display", "none", "important");
        setStyleProperty(this.container, "opacity", "0", "important");
        setStyleProperty(this.container, "visibility", "hidden", "important");
        setStyleProperty(this.container, "display", "none", "important");
        setStyleProperty(this.container, "pointer-events", "none", "important");
        return;
      }
      if (this.isHoverLocked) {
        // If mouse is currently hovering over the subtitle to read/scan it with Yomitan or dragging:
        // If cue is null (e.g. video timestamp barely crossed the end of cue before pause took effect),
        // keep displaying the current cue text stable under the cursor.
        if (!cue || !cue.text) {
          this.pendingCue = null;
          return;
        }
      }
      this.pendingCue = undefined;

      if (cue && cue.text) {
        let tokens = cue.tokens;
        if (!Array.isArray(tokens) || tokens.length === 0) {
          const fetched = this.tokenizeCueText(cue.text);
          if (Array.isArray(fetched) && fetched.length > 0) {
            tokens = fetched;
            cue.tokens = tokens;
          }
        }
        if (Array.isArray(tokens) && tokens.length > 0) {
          this._renderTokens(tokens);
          if (!this.subtitleEl.textContent) {
            this.subtitleEl.textContent = cue.text;
          }
        } else {
          if (typeof this.subtitleEl.replaceChildren === "function") {
            this.subtitleEl.replaceChildren();
          } else {
            this.subtitleEl.innerHTML = "";
          }
          this._renderTextWithFurigana(cue.text);
        }
        const effOpacity = typeof this.customOpacity === "number" ? this.customOpacity : 0.85;
        setStyleProperty(this.subtitleEl, "display", "inline-block", "important");
        setStyleProperty(this.container, "display", "flex", "important");
        setStyleProperty(this.container, "opacity", "1", "important");
        if (this.boxEl) {
          setStyleProperty(this.boxEl, "opacity", "1", "important");
          setStyleProperty(this.boxEl, "background", `rgba(0, 0, 0, ${effOpacity})`, "important");
          setStyleProperty(this.boxEl, "borderColor", `rgba(255, 255, 255, ${0.22 * Math.min(1, effOpacity + 0.2)})`, "important");
        }
        setStyleProperty(this.subtitleEl, "opacity", "1", "important");
        setStyleProperty(this.subtitleEl, "color", "#ffffff", "important");
        setStyleProperty(this.container, "visibility", "visible", "important");
        setStyleProperty(this.container, "pointer-events", "auto", "important");
        if (this.customFontSize) {
          setStyleProperty(this.subtitleEl, "fontSize", `${this.customFontSize}px`, "important");
          setStyleProperty(this.subtitleEl, "font-size", `${this.customFontSize}px`, "important");
        }
        if (this.isBlurred) {
          setStyleProperty(this.subtitleEl, "filter", "blur(6px)", "important");
        } else {
          setStyleProperty(this.subtitleEl, "filter", "none", "important");
        }
        this.container.setAttribute("data-active-cue", cue.text);
        this.updatePosition();
        this.syncNativeTextTrack(cue);
      } else {
        if (!this.displayEnabled && cue && cue.text) {
          if (Array.isArray(cue.tokens) && cue.tokens.length > 0) {
            this._renderTokens(cue.tokens);
          } else {
            if (typeof this.subtitleEl.replaceChildren === "function") {
              this.subtitleEl.replaceChildren();
            }
            this.subtitleEl.textContent = cue.text;
          }
        } else {
          if (typeof this.subtitleEl.replaceChildren === "function") {
            this.subtitleEl.replaceChildren();
          }
          this.subtitleEl.textContent = "";
        }
        setStyleProperty(this.subtitleEl, "display", "none", "important");
        setStyleProperty(this.container, "opacity", "0", "important");
        setStyleProperty(this.container, "visibility", "hidden", "important");
        setStyleProperty(this.container, "display", "none", "important");
        setStyleProperty(this.container, "pointer-events", "none", "important");
        this.container.removeAttribute("data-active-cue");
        this.syncNativeTextTrack(null);
      }
    }

    unmount() {
      this.isHoverLocked = false;
      this.pendingCue = undefined;
      if (this._rafPositionId !== null) {
        if (typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(this._rafPositionId);
        }
        this._rafPositionId = null;
      }
      if (this._fsTimer !== null) {
        clearTimeout(this._fsTimer);
        this._fsTimer = null;
      }
      if (this._fsTimer2 !== null && this._fsTimer2 !== undefined) {
        clearTimeout(this._fsTimer2);
        this._fsTimer2 = null;
      }
      if (this._hoverWordTimer !== null && this._hoverWordTimer !== undefined) {
        clearTimeout(this._hoverWordTimer);
        this._hoverWordTimer = null;
      }
      if (this.isDragging) {
        this.isDragging = false;
        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
          window.removeEventListener("pointermove", this._boundHandlePointerMove, true);
          window.removeEventListener("pointerup", this._boundHandlePointerUp, true);
          window.removeEventListener("pointercancel", this._boundHandlePointerUp, true);
          window.removeEventListener("mousemove", this._boundHandlePointerMove, true);
          window.removeEventListener("mouseup", this._boundHandlePointerUp, true);
        }
      }
      if (this.resizeObserver) {
        this.resizeObserver.disconnect();
        this.resizeObserver = null;
      }
      window.removeEventListener("resize", this._boundScheduleUpdatePosition);
      window.removeEventListener("scroll", this._boundScheduleUpdatePosition, { passive: true });
      window.removeEventListener("resize", this._boundUpdatePosition);
      window.removeEventListener("scroll", this._boundUpdatePosition, true);
      document.removeEventListener("fullscreenchange", this._boundFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", this._boundFullscreenChange);
      document.removeEventListener("mozfullscreenchange", this._boundFullscreenChange);
      document.removeEventListener("MSFullscreenChange", this._boundFullscreenChange);

      if (this.subtitleEl && typeof this.subtitleEl.removeEventListener === "function") {
        this.subtitleEl.removeEventListener("mouseenter", this._boundSubtitleMouseEnter);
        this.subtitleEl.removeEventListener("mouseleave", this._boundSubtitleMouseLeave);
        this.subtitleEl.removeEventListener("mousemove", this._boundSubtitleMouseMove);
        this.subtitleEl.removeEventListener("mousedown", this._boundSubtitleMouseDown);
        this.subtitleEl.removeEventListener("mouseup", this._boundSubtitleMouseUp);
        this.subtitleEl.removeEventListener("click", this._boundSubtitleClick);
      }
      if (this.boxEl && typeof this.boxEl.removeEventListener === "function") {
        this.boxEl.removeEventListener("mousedown", this._boundSubtitleMouseDown);
        this.boxEl.removeEventListener("mouseup", this._boundSubtitleMouseUp);
        this.boxEl.removeEventListener("click", this._boundSubtitleClick);
      }
      if (this.handleEl && typeof this.handleEl.removeEventListener === "function") {
        this.handleEl.removeEventListener("pointerdown", this._boundHandlePointerDown);
        this.handleEl.removeEventListener("mousedown", this._boundHandlePointerDown);
      }
      if (this._hoverWordTimer) {
        clearTimeout(this._hoverWordTimer);
        this._hoverWordTimer = null;
      }
      this._lastHoverWord = "";

      if (this.container && typeof this.container.removeEventListener === "function") {
        this.container.removeEventListener("dragover", this._boundDragOver);
        this.container.removeEventListener("dragleave", this._boundDragLeave);
        this.container.removeEventListener("drop", this._boundDrop);
      }
      if (this.video && typeof this.video.removeEventListener === "function") {
        this.video.removeEventListener("dragover", this._boundDragOver);
        this.video.removeEventListener("dragleave", this._boundDragLeave);
        this.video.removeEventListener("drop", this._boundDrop);
        this.video.removeEventListener("resize", this._boundScheduleUpdatePosition);
        this.video.removeEventListener("loadedmetadata", this._boundScheduleUpdatePosition);
        this.video.removeEventListener("loadeddata", this._boundScheduleUpdatePosition);
        this.video.removeEventListener("canplay", this._boundScheduleUpdatePosition);
        this.video.removeEventListener("play", this._boundScheduleUpdatePosition);
        this.video.removeEventListener("seeked", this._boundScheduleUpdatePosition);
        this.video.removeEventListener("resize", this._boundUpdatePosition);
        this.video.removeEventListener("loadedmetadata", this._boundUpdatePosition);
        this.video.removeEventListener("loadeddata", this._boundUpdatePosition);
        this.video.removeEventListener("canplay", this._boundUpdatePosition);
        this.video.removeEventListener("play", this._boundUpdatePosition);
        this.video.removeEventListener("seeked", this._boundUpdatePosition);
      }

      if (this.container && this.container.parentElement) {
        this.container.parentElement.removeChild(this.container);
      }
      if (typeof document !== "undefined") {
        const styleEl = document.getElementById("ankiminer-video-overlay-styles");
        if (styleEl && styleEl.parentElement) {
          styleEl.parentElement.removeChild(styleEl);
        }
      }
      this.container = null;
      this.boxEl = null;
      this.handleEl = null;
      this.subtitleEl = null;
      this.video = null;
    }
  }

  // -------------------------------------------------------------
  // Step 4: Native TextTrack Inspector (YouTube / generic)
  // -------------------------------------------------------------
  function inspectNativeTextTracks(video) {
    if (!video) return { supported: false, tracks: [] };
    const trackList = video.textTracks ? Array.from(video.textTracks) : [];
    const domTracks = video.querySelectorAll ? Array.from(video.querySelectorAll("track")) : [];

    const tracksReport = trackList.map((t, idx) => {
      let cueCount = 0;
      let accessible = false;
      let sampleText = "";

      try {
        if (t.cues) {
          cueCount = t.cues.length;
          accessible = true;
          if (cueCount > 0 && t.cues[0]?.text) {
            sampleText = t.cues[0].text;
          }
        }
      } catch (err) {
        accessible = false;
      }

      return {
        index: idx,
        kind: t.kind,
        label: t.label,
        language: t.language,
        mode: t.mode,
        cueCount,
        accessible,
        sampleText
      };
    });

    return {
      supported: Boolean(video.textTracks),
      trackCount: trackList.length,
      domTrackElementCount: domTracks.length,
      tracks: tracksReport
    };
  }

  function isJapaneseTextTrack(track) {
    if (!track) return false;
    const lang = (track.language || "").toLowerCase();
    const label = (track.label || "").toLowerCase();
    if (lang.startsWith("ja") || lang === "jpn") return true;
    if (/japanese|nihongo|日本語/i.test(label)) return true;
    return false;
  }

  function findBestJapaneseTrack(video) {
    if (!video || !video.textTracks) return null;
    const tracks = Array.from(video.textTracks);
    let best = null;
    let bestScore = -1;

    for (const t of tracks) {
      if (!isJapaneseTextTrack(t)) continue;
      let score = 10;
      const lang = (t.language || "").toLowerCase();
      const label = (t.label || "").toLowerCase();
      if (lang === "ja" || lang === "jpn") score += 5;
      if (/japanese|日本語/i.test(label)) score += 5;
      if (t.default) score += 3;
      if (t.mode === "showing") score += 2;
      try {
        if (t.cues && t.cues.length > 0) score += 10;
      } catch (_) { }

      if (score > bestScore) {
        bestScore = score;
        best = t;
      }
    }
    return best;
  }

  function extractCuesFromTextTrack(track) {
    if (!track) return [];
    try {
      if (track.mode === "disabled") {
        track.mode = "hidden";
      }
      if (!track.cues || track.cues.length === 0) return [];
      const cues = [];
      for (let i = 0; i < track.cues.length; i++) {
        const c = track.cues[i];
        if (!c) continue;
        cues.push({
          id: i,
          startTime: typeof c.startTime === "number" ? c.startTime : 0.0,
          endTime: typeof c.endTime === "number" ? c.endTime : 0.0,
          text: c.text || ""
        });
      }
      return cues;
    } catch (_) {
      return [];
    }
  }

  // -------------------------------------------------------------
  // Step 4.5: Subtitle Navigation Hotkeys Controller
  // -------------------------------------------------------------
  function isEditableTarget(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    const tag = (target.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (typeof target.getAttribute === "function") {
      const role = target.getAttribute("role");
      if (role === "textbox" || role === "combobox" || role === "searchbox") return true;
      const contentEditable = target.getAttribute("contenteditable");
      if (contentEditable && contentEditable !== "false") return true;
    }
    if (typeof target.closest === "function") {
      const editableAncestor = target.closest("input, textarea, select, [contenteditable='true'], [contenteditable=''], [role='textbox'], [role='combobox'], [role='searchbox']");
      if (editableAncestor) return true;
    }
    return false;
  }

  function isNetflixPlatform() {
    const nfMod = typeof NetflixAdapter !== "undefined"
      ? NetflixAdapter
      : (typeof window !== "undefined" ? window.NetflixAdapter : null);
    if (nfMod && typeof nfMod.isNetflixPage === "function") {
      return nfMod.isNetflixPage();
    }
    const host = (typeof window !== "undefined" && window.location && window.location.hostname)
      || (typeof location !== "undefined" && location.hostname)
      || "";
    if (host) {
      return host.includes("netflix.com");
    }
    return false;
  }

  class SubtitleHotkeyController {
    constructor({ getVideo, getSyncEngine, onOffsetChanged } = {}) {
      this.getVideo = typeof getVideo === "function" ? getVideo : () => null;
      this.getSyncEngine = typeof getSyncEngine === "function" ? getSyncEngine : () => null;
      this.onOffsetChanged = typeof onOffsetChanged === "function" ? onOffsetChanged : null;
      this.enabled = true;
      this._boundKeyDown = this.handleKeyDown.bind(this);
      this._isAttached = false;
    }

    attach() {
      if (this._isAttached) return;
      // Phase 8.1 subtitle navigation hotkeys disabled on Netflix
      if (isNetflixPlatform()) return;
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("keydown", this._boundKeyDown, true);
        this._isAttached = true;
      }
    }

    detach() {
      if (!this._isAttached) return;
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("keydown", this._boundKeyDown, true);
        this._isAttached = false;
      }
    }

    handleKeyDown(event) {
      if (!this.enabled) return;
      // Phase 8.1 subtitle navigation hotkeys disabled on Netflix
      if (isNetflixPlatform()) return;
      if (!event) return;

      // Do not trigger when modifier keys (Ctrl, Alt, Meta) are held down
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      // Do not trigger when typing in editable elements or inputs
      if (isEditableTarget(event.target)) return;
      if (typeof document !== "undefined" && isEditableTarget(document.activeElement)) return;

      const video = this.getVideo();
      if (!video || !video.isConnected) return;

      const key = (event.key || "").toLowerCase();
      const rawKey = event.key || "";
      const code = event.code || "";

      if (key === "a") {
        if (typeof event.preventDefault === "function") event.preventDefault();
        if (typeof event.stopPropagation === "function") event.stopPropagation();
        this.previousSubtitle();
      } else if (key === "s") {
        if (typeof event.preventDefault === "function") event.preventDefault();
        if (typeof event.stopPropagation === "function") event.stopPropagation();
        this.replaySubtitle();
      } else if (key === "d") {
        if (typeof event.preventDefault === "function") event.preventDefault();
        if (typeof event.stopPropagation === "function") event.stopPropagation();
        this.nextSubtitle();
      } else if (key === " " || code === "Space") {
        // If user is focused on a native button, allow normal button click
        const targetTag = (event.target?.tagName || "").toUpperCase();
        if (targetTag === "BUTTON") return;

        if (typeof event.preventDefault === "function") event.preventDefault();
        if (typeof event.stopPropagation === "function") event.stopPropagation();
        this.togglePlayPause();
      } else if (rawKey === "[" || code === "BracketLeft") {
        if (typeof event.preventDefault === "function") event.preventDefault();
        if (typeof event.stopPropagation === "function") event.stopPropagation();
        this.adjustOffset(-100);
      } else if (rawKey === "]" || code === "BracketRight") {
        if (typeof event.preventDefault === "function") event.preventDefault();
        if (typeof event.stopPropagation === "function") event.stopPropagation();
        this.adjustOffset(100);
      } else if (rawKey === "\\" || code === "Backslash") {
        if (typeof event.preventDefault === "function") event.preventDefault();
        if (typeof event.stopPropagation === "function") event.stopPropagation();
        this.resetOffset();
      }
    }

    adjustOffset(deltaMs) {
      const syncEngine = this.getSyncEngine();
      if (!syncEngine) return;
      const currentMs = typeof syncEngine.offsetMs === "number"
        ? syncEngine.offsetMs
        : Math.round((syncEngine.offset || 0) * 1000);
      const newMs = currentMs + deltaMs;
      syncEngine.setOffsetMs(newMs);
      if (typeof this.onOffsetChanged === "function") {
        this.onOffsetChanged(newMs);
      }
    }

    resetOffset() {
      const syncEngine = this.getSyncEngine();
      if (!syncEngine) return;
      syncEngine.setOffsetMs(0);
      if (typeof this.onOffsetChanged === "function") {
        this.onOffsetChanged(0);
      }
    }

    getSortedCues() {
      const syncEngine = this.getSyncEngine();
      if (!syncEngine || !Array.isArray(syncEngine.cues) || syncEngine.cues.length === 0) {
        return [];
      }
      return [...syncEngine.cues].sort((a, b) => a.startTime - b.startTime);
    }

    getActiveCue(sortedCues, videoTime) {
      const syncEngine = this.getSyncEngine();
      if (syncEngine && typeof syncEngine.findCueAtTime === "function") {
        const found = syncEngine.findCueAtTime(videoTime);
        if (found) return found;
      }
      if (syncEngine?.currentCue) {
        return syncEngine.currentCue;
      }
      const offset = syncEngine?.offset || 0;
      const unshiftedTime = videoTime - offset;
      for (const cue of sortedCues) {
        if (unshiftedTime >= cue.startTime && unshiftedTime < cue.endTime) {
          return cue;
        }
      }
      return null;
    }

    previousSubtitle() {
      const video = this.getVideo();
      if (!video) return;

      const syncEngine = this.getSyncEngine();
      const sortedCues = this.getSortedCues();
      if (sortedCues.length === 0) return;

      const offset = syncEngine?.offset || 0;
      const videoTime = video.currentTime;
      const activeCue = this.getActiveCue(sortedCues, videoTime);

      if (activeCue) {
        const idx = sortedCues.findIndex(c =>
          c === activeCue ||
          (Math.abs(c.startTime - activeCue.startTime) < 0.001 && c.text === activeCue.text)
        );
        if (idx > 0) {
          this.seekToCue(sortedCues[idx - 1]);
        }
      } else {
        const unshiftedTime = videoTime - offset;
        let prevCue = null;
        for (let i = sortedCues.length - 1; i >= 0; i--) {
          if (sortedCues[i].startTime < unshiftedTime - 0.05) {
            prevCue = sortedCues[i];
            break;
          }
        }
        if (prevCue) {
          this.seekToCue(prevCue);
        }
      }
    }

    replaySubtitle() {
      const video = this.getVideo();
      if (!video) return;

      const syncEngine = this.getSyncEngine();
      const sortedCues = this.getSortedCues();
      const videoTime = video.currentTime;
      const activeCue = this.getActiveCue(sortedCues, videoTime);

      if (activeCue && typeof activeCue.startTime === "number") {
        this.seekToCue(activeCue);
      }
    }

    nextSubtitle() {
      const video = this.getVideo();
      if (!video) return;

      const syncEngine = this.getSyncEngine();
      const sortedCues = this.getSortedCues();
      if (sortedCues.length === 0) return;

      const offset = syncEngine?.offset || 0;
      const videoTime = video.currentTime;
      const activeCue = this.getActiveCue(sortedCues, videoTime);

      if (activeCue) {
        const idx = sortedCues.findIndex(c =>
          c === activeCue ||
          (Math.abs(c.startTime - activeCue.startTime) < 0.001 && c.text === activeCue.text)
        );
        if (idx >= 0 && idx < sortedCues.length - 1) {
          this.seekToCue(sortedCues[idx + 1]);
        }
      } else {
        const unshiftedTime = videoTime - offset;
        const nextCue = sortedCues.find(c => c.startTime > unshiftedTime + 0.05);
        if (nextCue) {
          this.seekToCue(nextCue);
        }
      }
    }

    seekToCue(cue) {
      if (!cue || typeof cue.startTime !== "number") return;
      const video = this.getVideo();
      if (!video) return;

      const syncEngine = this.getSyncEngine();
      const offset = syncEngine?.offset || 0;
      // Phase 8.3: Effective cue start time in video time is cue.startTime + offset
      const targetTime = Math.max(0, cue.startTime + offset);

      if (typeof video.seek === "function") {
        video.seek(targetTime);
      } else {
        video.currentTime = targetTime;
        try {
          if (typeof Event === "function") {
            video.dispatchEvent(new Event("seeked"));
            video.dispatchEvent(new Event("timeupdate"));
          } else {
            video.dispatchEvent({ type: "seeked" });
            video.dispatchEvent({ type: "timeupdate" });
          }
        } catch (_) { }
      }

      if (syncEngine && typeof syncEngine.sync === "function") {
        syncEngine.sync();
      }
    }

    togglePlayPause() {
      const video = this.getVideo();
      if (!video) return;

      try {
        if (video.paused) {
          const p = video.play();
          if (p && typeof p.catch === "function") {
            p.catch(() => { });
          }
        } else {
          video.pause();
        }
      } catch (_) { }
    }
  }

  // -------------------------------------------------------------
  // Step 4.6: Subtitle Auto-Pause on Hover Controller
  // -------------------------------------------------------------
  class SubtitleAutoPauseController {
    constructor({ getVideo, getRenderer, getSyncEngine } = {}) {
      this.getVideo = typeof getVideo === "function" ? getVideo : () => null;
      this.getRenderer = typeof getRenderer === "function" ? getRenderer : () => null;
      this.getSyncEngine = typeof getSyncEngine === "function" ? getSyncEngine : () => null;

      this.enabled = false;
      this.isHovering = false;
      this.pausedByHover = false;
      this._hoverPauseActive = false;
      this._pauseTimestamp = 0;
      this.activeElement = null;
      this.attachedVideo = null;
      this._resumeTimeout = null;
      this.resumeDelayMs = 150;

      this._boundMouseEnter = this.handleMouseEnter.bind(this);
      this._boundMouseLeave = this.handleMouseLeave.bind(this);
      this._boundVideoPlay = this.handleVideoPlay.bind(this);
    }

    setEnabled(enabled) {
      this.enabled = Boolean(enabled);
      if (!this.enabled) {
        this.cancelResume();
        if (this.pausedByHover) {
          this.resumePlayback();
        }
        this.isHovering = false;
        this._hoverPauseActive = false;
      }
    }

    attachOverlay(element) {
      this.detachOverlay();
      if (!element || typeof element.addEventListener !== "function") return;
      this.activeElement = element;
      this.activeElement.addEventListener("mouseenter", this._boundMouseEnter);
      this.activeElement.addEventListener("mouseleave", this._boundMouseLeave);
    }

    detachOverlay() {
      this.cancelResume();
      if (this.activeElement && typeof this.activeElement.removeEventListener === "function") {
        this.activeElement.removeEventListener("mouseenter", this._boundMouseEnter);
        this.activeElement.removeEventListener("mouseleave", this._boundMouseLeave);
      }
      this.activeElement = null;
      this.isHovering = false;
      this.pausedByHover = false;
      this._hoverPauseActive = false;
    }

    attachVideo(video) {
      if (this.attachedVideo === video) return;
      this.detachVideo();
      if (!video || typeof video.addEventListener !== "function") return;
      this.attachedVideo = video;
      this.attachedVideo.addEventListener("play", this._boundVideoPlay);
    }

    detachVideo() {
      if (this.attachedVideo && typeof this.attachedVideo.removeEventListener === "function") {
        this.attachedVideo.removeEventListener("play", this._boundVideoPlay);
      }
      this.attachedVideo = null;
      this.cancelResume();
      this.pausedByHover = false;
      this._hoverPauseActive = false;
    }

    handleVideoPlay() {
      // If an in-flight play event fires synchronously or in the same microtask as our pause call,
      // ignore it so it doesn't immediately corrupt the pausedByHover state.
      if (this._isPausing) {
        return;
      }
      // If the user or page explicitly resumed playback, relinquish hover lock
      this.pausedByHover = false;
      this._hoverPauseActive = false;
    }

    cancelResume() {
      if (this._resumeTimeout !== null) {
        clearTimeout(this._resumeTimeout);
        this._resumeTimeout = null;
      }
    }

    _doPlatformPause(video) {
      if (!video) return;
      try {
        const isNetflix = typeof location !== "undefined" && location.hostname && location.hostname.includes("netflix.com");
        if (isNetflix && typeof document !== "undefined") {
          const nfPauseBtn = document.querySelector(".button-nfplayerPause, [data-uia=\"control-play-pause\"]");
          if (nfPauseBtn && typeof nfPauseBtn.click === "function") {
            nfPauseBtn.click();
            return;
          }
        }
        if (typeof video.pause === "function") {
          video.pause();
        }
      } catch (_) {
        // Best effort: Never throw or disrupt if player overrides
      }
    }

    _doPlatformPlay(video) {
      if (!video) return;
      try {
        const isNetflix = typeof location !== "undefined" && location.hostname && location.hostname.includes("netflix.com");
        if (isNetflix && typeof document !== "undefined") {
          const nfPlayBtn = document.querySelector(".button-nfplayerPlay, [data-uia=\"control-play-pause\"]");
          if (nfPlayBtn && typeof nfPlayBtn.click === "function") {
            nfPlayBtn.click();
            return;
          }
        }
        if (typeof video.play === "function") {
          const p = video.play();
          if (p && typeof p.catch === "function") {
            p.catch(() => { });
          }
        }
      } catch (_) {
        // Best effort: Never throw
      }
    }

    handleMouseEnter() {
      if (!this.enabled) return;

      this.isHovering = true;
      this.cancelResume();

      const renderer = this.getRenderer();
      if (renderer && typeof renderer.setHoverLocked === "function") {
        renderer.setHoverLocked(true);
      }

      const video = this.getVideo();
      if (!video || !video.isConnected || video.ended) {
        return;
      }

      // Only pause if the video is currently playing
      // If already paused, we do NOT take ownership or resume on leave
      if (!video.paused) {
        this.pausedByHover = true;
        this._hoverPauseActive = true;
        this._isPausing = true;
        try {
          this._doPlatformPause(video);
        } finally {
          this._isPausing = false;
        }
      }
    }

    handleMouseLeave() {
      if (!this.enabled) return;

      this.isHovering = false;
      this.cancelResume();

      const performResume = () => {
        this._resumeTimeout = null;

        const renderer = this.getRenderer();
        if (renderer && typeof renderer.setHoverLocked === "function") {
          renderer.setHoverLocked(false);
        }

        const video = this.getVideo();
        if (!video || !video.isConnected || video.ended) {
          this.pausedByHover = false;
          this._hoverPauseActive = false;
          return;
        }

        // Resume playback ONLY if AnkiMiner paused the video because of the hover
        if (this.pausedByHover) {
          this.pausedByHover = false;
          this._hoverPauseActive = false;
          if (video.paused) {
            this._doPlatformPlay(video);
          }
        }
      };

      if (this.resumeDelayMs > 0) {
        this._resumeTimeout = setTimeout(performResume, this.resumeDelayMs);
      } else {
        performResume();
      }
    }

    resumePlayback() {
      this.cancelResume();
      const renderer = this.getRenderer();
      if (renderer && typeof renderer.setHoverLocked === "function") {
        renderer.setHoverLocked(false);
      }

      const video = this.getVideo();
      if (this.pausedByHover && video && video.isConnected && !video.ended && video.paused) {
        this.pausedByHover = false;
        this._hoverPauseActive = false;
        this._doPlatformPlay(video);
      } else {
        this.pausedByHover = false;
        this._hoverPauseActive = false;
      }
    }
  }

  // -------------------------------------------------------------
  // Step 5: Video Mining POC Controller
  // -------------------------------------------------------------
  class VideoMiningPOC {
    constructor() {
      this.renderer = new SubtitleOverlayRenderer();
      this.syncEngine = new SubtitleSynchronizer([], (cue) => {
        this.renderer.renderCue(cue);
        this.broadcastActiveCue(cue);
      });
      this.detector = new VideoDetector((video) => {
        this.onVideoDetected(video);
      });
      this.activeVideo = null;
      this.activeFilename = "";
      this.subtitlesDisplayEnabled = false;
      this.renderer.setDisplayEnabled(false);
      this.ytAdapter = null;
      this.netflixAdapter = null;
      this.recentCues = [];

      this.hud = (typeof AnimeHud !== "undefined")
        ? new AnimeHud(this.activeVideo, this)
        : (typeof globalThis !== "undefined" && globalThis.AnimeHud ? new globalThis.AnimeHud(this.activeVideo, this) : null);
      if (this.hud && typeof window !== "undefined") {
        window.__kirokuAnimeHud = this.hud;
      }

      this.hotkeyController = new SubtitleHotkeyController({
        getVideo: () => this.activeVideo,
        getSyncEngine: () => this.syncEngine,
        onOffsetChanged: (offsetMs) => {
          this.broadcastOffset(offsetMs);
          this.persistOffset(offsetMs);
        }
      });

      this.autoPauseController = new SubtitleAutoPauseController({
        getVideo: () => this.activeVideo,
        getRenderer: () => this.renderer,
        getSyncEngine: () => this.syncEngine
      });

      // Wire up file drag-and-drop
      this.renderer.onFileDropped = async (file) => {
        await this.handleDroppedFile(file);
      };

      // Wire up position persistence on drag end
      this.renderer.onPositionChanged = (pos) => {
        this.persistPosition(pos);
        this.broadcastPosition(pos);
      };

      this.sessionLogger = null;
      this.episodeMeta = null;
      this._boundVideoPlay = () => this.handleVideoPlay();
      this._boundVideoPause = () => this.handleVideoPause();
      this._boundVideoTimeUpdate = () => this.handleVideoTimeUpdate();
      this._boundVideoEnded = () => this.handleVideoEnded();

      this._boundMessageHandler = this.handleMessage.bind(this);
    }

    async handleDroppedFile(file) {
      if (!file) return;
      try {
        let text = "";
        if (typeof file.text === "function") {
          text = await file.text();
        } else if (typeof FileReader !== "undefined") {
          text = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsText(file);
          });
        }
        const parser = typeof SubtitleParser !== "undefined"
          ? SubtitleParser
          : (typeof globalThis !== "undefined" ? globalThis.SubtitleParser : null);
        if (!parser) return;
        const parsedCues = parser.parseSubtitles(text, file.name);
        const cues = typeof parser.normalizeCues === "function"
          ? parser.normalizeCues(parsedCues)
          : parsedCues;
        if (cues && cues.length > 0) {
          this.handleCuesLoaded(cues, file.name);
          try {
            if (typeof chrome !== "undefined" && chrome.storage?.local) {
              chrome.storage.local.set({
                active_subtitle_cues: cues,
                active_subtitle_filename: file.name
              });
            }
          } catch (_) { }
        }
      } catch (err) {
        console.error("[AnkiMiner Video] Failed to read dropped subtitle file:", err);
      }
    }

    _computeBatchCueHash(cues, filename = "") {
      const TOKENIZER_VERSION = "tok_v2";
      let h = 2166136261;
      const mix = (str) => {
        for (let i = 0; i < str.length; i++) {
          h ^= str.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }
      };
      mix(`${TOKENIZER_VERSION}|${filename}|${cues.length}`);
      for (let i = 0; i < cues.length; i++) {
        mix("|");
        mix(String(cues[i]?.text || ""));
      }
      const textHash = (h >>> 0).toString(16);
      const epPrefix = this.episodeMeta?.cueHash ? `${this.episodeMeta.cueHash}_` : "";
      return `${epPrefix}sub_${cues.length}_${textHash}_${TOKENIZER_VERSION}`;
    }

    _openCueTokenCacheDb() {
      if (typeof indexedDB === "undefined") return Promise.resolve(null);
      return new Promise((resolve) => {
        try {
          const req = indexedDB.open("kiroku_cue_token_cache", 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains("episodes")) {
              db.createObjectStore("episodes", { keyPath: "cueHash" });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      });
    }

    async _getCachedCueTokens(cueHash) {
      const db = await this._openCueTokenCacheDb();
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction("episodes", "readonly");
          const req = tx.objectStore("episodes").get(cueHash);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      });
    }

    async _saveCachedCueTokens(cueHash, cues) {
      const db = await this._openCueTokenCacheDb();
      if (!db) return;
      return new Promise((resolve) => {
        try {
          const compact = cues.map((c) => ({
            text: c.text || "",
            tokens: Array.isArray(c.tokens) ? c.tokens : []
          }));
          const tx = db.transaction("episodes", "readwrite");
          tx.objectStore("episodes").put({ cueHash, updatedAt: Date.now(), cues: compact });
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch (_) {
          resolve();
        }
      });
    }

    _applyTokensToCues(cues, annotatedList) {
      let updatedActive = false;
      const activeText = this.renderer?.currentCue?.text?.trim();
      for (let i = 0; i < cues.length; i++) {
        const src = annotatedList[i];
        const cue = cues[i];
        if (!cue || !src || !Array.isArray(src.tokens) || src.tokens.length === 0) continue;
        const cleanTokens = src.tokens.map(t => ({
          surface: t.surface,
          lemma: t.lemma || t.surface,
          text: t.surface,
          reading: t.reading || "",
          status: t.status || "unstyled",
          jlpt_level: t.jlpt_level || ""
        })).filter(t => t.surface && t.surface.trim().length > 0);
        if (cleanTokens.length === 0) continue;
        cue.tokens = cleanTokens;
        if (this.renderer) {
          if (!this.renderer._sudachiTokensCache) this.renderer._sudachiTokensCache = new Map();
          const key = (cue.text || "").trim();
          if (key) this.renderer._sudachiTokensCache.set(key, cleanTokens);
          if (activeText && key === activeText) updatedActive = true;
        }
      }
      if (updatedActive && this.renderer?.currentCue) {
        this.renderer._renderTokens(this.renderer.currentCue.tokens);
      }
    }

    async _batchAnnotateAndCacheCues(cues, filename = "") {
      if (!Array.isArray(cues) || cues.length === 0) return;
      if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;

      const cueHash = this._computeBatchCueHash(cues, filename);
      if (!this._batchAnnotatingHashes) this._batchAnnotatingHashes = new Set();
      if (this._batchAnnotatingHashes.has(cueHash)) return;
      this._batchAnnotatingHashes.add(cueHash);
      this._activeBatchCueHash = cueHash;
      this._ensureWordMinedCacheListener();

      try {
        const cached = await this._getCachedCueTokens(cueHash);
        const cacheMatchesText = cached &&
          Array.isArray(cached.cues) &&
          cached.cues.length === cues.length &&
          cached.cues.every((c, idx) => (c?.text || "") === (cues[idx]?.text || ""));
        if (cacheMatchesText) {
          this._applyTokensToCues(cues, cached.cues);
          const minedSet = this.sessionLogger?.minedWordsSet;
          if (minedSet && minedSet.size > 0) {
            for (const cue of cues) {
              for (const t of (cue.tokens || [])) {
                if (minedSet.has(t.lemma) || minedSet.has(t.surface)) t.status = "mined";
              }
            }
          }
          return;
        }

        const pendingIndices = [];
        for (let i = 0; i < cues.length; i++) {
          if (!Array.isArray(cues[i].tokens) || cues[i].tokens.length === 0) {
            if ((cues[i].text || "").trim()) pendingIndices.push(i);
          }
        }
        if (pendingIndices.length === 0) return;

        const CHUNK_SIZE = 80;
        const chunks = [];
        for (let offset = 0; offset < pendingIndices.length; offset += CHUNK_SIZE) {
          chunks.push(pendingIndices.slice(offset, offset + CHUNK_SIZE));
        }

        const CONCURRENCY = 3;
        for (let idx = 0; idx < chunks.length; idx += CONCURRENCY) {
          const batchGroup = chunks.slice(idx, idx + CONCURRENCY);
          await Promise.all(batchGroup.map(async (indices) => {
            const payloadCues = indices.map((ci) => {
              const c = cues[ci];
              const startSec = typeof c.startTime === "number" ? c.startTime : (typeof c.start === "number" ? c.start : 0);
              const endSec = typeof c.endTime === "number" ? c.endTime : (typeof c.end === "number" ? c.end : startSec + 1);
              return {
                id: String(ci),
                start_ms: Math.round(startSec * 1000),
                end_ms: Math.round(endSec * 1000),
                text: c.text
              };
            });
            try {
              const resp = await chrome.runtime.sendMessage({
                type: "ANNOTATE_SUBTITLES_BATCH",
                cues: payloadCues
              });
              if (resp && resp.ok && Array.isArray(resp.cues)) {
                const mapped = new Array(cues.length);
                for (let k = 0; k < resp.cues.length; k++) {
                  const resCue = resp.cues[k];
                  if (!resCue) continue;
                  const targetIdx = resCue.id !== undefined ? parseInt(resCue.id, 10) : indices[k];
                  if (Number.isInteger(targetIdx) && targetIdx >= 0 && targetIdx < cues.length) {
                    mapped[targetIdx] = resCue;
                  }
                }
                this._applyTokensToCues(cues, mapped);
              }
            } catch (_) {}
          }));
        }

        // H1: Only cache when every non-empty cue actually received tokens
        const allAnnotated = cues.every(c => !(c.text || "").trim() || (Array.isArray(c.tokens) && c.tokens.length > 0));
        if (allAnnotated) {
          await this._saveCachedCueTokens(cueHash, cues);
        }
      } finally {
        this._batchAnnotatingHashes.delete(cueHash);
      }
    }

    _ensureWordMinedCacheListener() {
      if (this._wordMinedListenerBound || typeof window === "undefined") return;
      this._wordMinedListenerBound = true;
      this._boundWordMined = (e) => {
        const detail = e?.detail || {};
        const minedTerm = detail.lemma || detail.surface;
        if (minedTerm && this.sessionLogger) {
          this.sessionLogger.recordWordMined(minedTerm);
        }
        if (this._pendingSubtitleSync && typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          const pendingPayload = {
            ...this._pendingSubtitleSync,
            mined_words: Array.from(this.sessionLogger?.minedWordsSet || (minedTerm ? [minedTerm] : []))
          };
          this._pendingSubtitleSync = null;
          chrome.runtime.sendMessage({
            type: "EPISODE_SYNC_SUBTITLES",
            payload: pendingPayload
          }).catch(() => {});
        }
        const targets = new Set([detail.lemma, detail.surface].filter(Boolean));
        if (targets.size === 0) return;
        const cues = this.syncEngine?.cues;
        if (!Array.isArray(cues) || cues.length === 0) return;
        let changed = false;
        for (const c of cues) {
          if (!Array.isArray(c.tokens)) continue;
          for (const t of c.tokens) {
            if (targets.has(t.lemma) || targets.has(t.surface)) {
              if (t.status !== "mined") {
                t.status = "mined";
                changed = true;
              }
            }
          }
        }
        if (changed && this._activeBatchCueHash) {
          this._saveCachedCueTokens(this._activeBatchCueHash, cues).catch(() => { });
        }
      };
      window.addEventListener("kiroku:word-mined", this._boundWordMined);
    }

    handleCuesLoaded(cues, filename = "") {
      if (!Array.isArray(cues) || cues.length === 0) return;
      this.syncEngine.setCues(cues);
      if (this.hudHost && typeof this.hudHost.setCues === "function") {
        this.hudHost.setCues(cues);
      }
      if (this.hudSentence && typeof this.hudSentence.setCues === "function") {
        this.hudSentence.setCues(cues);
      }
      if (filename) {
        this.activeFilename = filename;
      }
      this.renderer.ensureMounted();
      this.renderer.updatePosition();

      // Ensure sessionLogger & episodeMeta are resolved before syncing subtitles
      const ensureMetaAndIngest = async () => {
        if (!this.sessionLogger) {
          await this.initSessionLogger().catch(() => { });
        } else if (!this.episodeMeta) {
          await this.resolveEpisodeMetadata().catch(() => { });
          if (this.episodeMeta) this.sessionLogger.setEpisodeInfo(this.episodeMeta);
        }

        // Enrich episode metadata if filename is a non-generic subtitle file
        if (filename) {
          this.enrichMetadataFromSubtitle(filename);
        }

        if (this.hudHost && typeof this.hudHost.setEpisodeKey === "function") {
          this.hudHost.setEpisodeKey(this.episodeMeta?.episodeKey || (typeof location !== "undefined" ? location.href : ""));
        }

        try {
          if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
            chrome.runtime.sendMessage({
              type: "SUBTITLE_FILE_LOADED",
              filename: this.activeFilename,
              meta: this.episodeMeta,
              cuesCount: cues.length
            }).catch(() => { });
          }
        } catch (_) { }

        // Ensure universal ingestion across all subtitle providers (Jimaku, YouTube CC, text tracks, file drop)
        if (!this._inIngest && this.hud && typeof this.hud._ingestAndSyncSubtitles === "function") {
          this._inIngest = true;
          try {
            const src = filename && filename.includes("YouTube")
              ? "youtube"
              : (filename && (filename.includes("Netflix") || filename.includes("Track")) ? "embedded" : "file");
            await this.hud._ingestAndSyncSubtitles(cues, filename || this.activeFilename || "Track", src, /* skipCoord */ true).catch(() => { });
          } finally {
            this._inIngest = false;
          }
        }
      };
      ensureMetaAndIngest().catch(() => { });

      // Batch-tokenize & cache entire subtitle file (IndexedDB + /api/subtitle/annotate in <=80-cue chunks)
      // Skip if cues already carry tokens (e.g. from sidepanel annotation)
      const allAlreadyTokenized = cues.length > 0 && cues.every(c => Array.isArray(c?.tokens) && c.tokens.length > 0);
      if (!allAlreadyTokenized) {
        this._batchAnnotateAndCacheCues(cues, filename).catch(() => { });
      }

      // Record currently active cue if present
      const activeCue = this.syncEngine.currentCue;
      if (activeCue && this.sessionLogger) {
        this.sessionLogger.recordCueSeen(activeCue);
      }
      this.broadcastActiveCue(activeCue);

      if (this.hud) {
        this.hud.setSubStatus({
          source: this.activeFilename ? "file" : "embedded",
          name: this.activeFilename || "subtitles",
          count: this.syncEngine.cues.length,
          offsetMs: this.syncEngine.offsetMs || 0
        });
      }

      try {
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          const pageKey = this.episodeMeta?.sourceUrl || ((typeof location !== "undefined" && location.origin && location.pathname)
            ? (location.origin + location.pathname + (location.search || ""))
            : "");
          if (pageKey) {
            const dataToCache = {
              url: pageKey,
              cues,
              filename: filename || this.activeFilename || "subtitles",
              offsetMs: this.syncEngine?.offsetMs || 0,
              timestamp: Date.now()
            };
            chrome.storage.local.set({
              [`kiroku_sub_url_${encodeURIComponent(pageKey)}`]: dataToCache
            });
          }
        }
      } catch (_) { }
    }

    enrichMetadataFromSubtitle(filename) {
      if (!filename || typeof filename !== "string") return;
      // Do not treat live/synthetic labels as anime titles
      const isGeneric = /^(?:Netflix\s+Subtitles(?:\s*\(Live\))?|YouTube\s+CC(?:\s*\([^)]*\))?|Embedded\s+Subtitles|No\s+subtitles|subtitles|none)/i.test(filename.trim());
      if (isGeneric) return;

      const titleParser = (typeof TitleParser !== "undefined")
        ? TitleParser
        : (typeof window !== "undefined" && window.TitleParser ? window.TitleParser : null);

      if (!titleParser) return;
      const cleaned = titleParser.cleanAnimeTitle(filename);
      if (!cleaned || !cleaned.title) return;

      // Only refine if current metadata is missing or truly generic (preserve YouTube/Netflix identity even if episodeId is unknown)
      const isYouTubeOrNetflix = this.episodeMeta?.site === "youtube" || this.episodeMeta?.site === "netflix";
      const currentIsGeneric = !this.episodeMeta
        || !this.episodeMeta.series
        || this.episodeMeta.series === "Anime"
        || this.episodeMeta.series === "YouTube Video"
        || this.episodeMeta.series === "Netflix Series"
        || this.episodeMeta.site === "generic"
        || (!isYouTubeOrNetflix && this.episodeMeta.episodeKey && this.episodeMeta.episodeKey.includes("unknown"));
      if (currentIsGeneric) {
        const cleanSeries = cleaned.title;
        const epNum = cleaned.episode;
        const safeSeries = cleanSeries.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "series";
        const epPart = epNum !== null && epNum !== undefined ? `ep${epNum}` : "ep1";
        const episodeHash = `${safeSeries}_${epPart}`;
        const fullTitle = epNum !== null && epNum !== undefined ? `${cleanSeries} Episode ${epNum}` : cleanSeries;

        this.episodeMeta = {
          site: this.episodeMeta?.site || "generic",
          title: fullTitle,
          series: cleanSeries,
          episodeNumber: (epNum !== null && epNum !== undefined) ? epNum : 1,
          episodeKey: isYouTubeOrNetflix && this.episodeMeta?.episodeKey ? this.episodeMeta.episodeKey : `generic/${safeSeries}/${epPart}`,
          cueHash: isYouTubeOrNetflix && this.episodeMeta?.cueHash ? this.episodeMeta.cueHash : episodeHash,
          mediaType: this.episodeMeta?.mediaType || "anime",
          sourceUrl: this.episodeMeta?.sourceUrl || (typeof location !== "undefined" ? location.href : "")
        };

        if (this.sessionLogger) {
          this.sessionLogger.setEpisodeInfo(this.episodeMeta);
        }
      }
    }

    broadcastActiveCue(cue) {
      if (this.hudSentence && typeof this.hudSentence.setCue === "function") {
        this.hudSentence.setCue(cue);
      }
      try {
        if (cue && cue.text) {
          const isSameAsLatest = this.recentCues.length > 0 &&
            this.recentCues[0].text === cue.text &&
            Math.abs((this.recentCues[0].startTime || 0) - (cue.startTime || 0)) < 0.05;
          if (!isSameAsLatest) {
            const cueCopy = {
              startTime: cue.startTime,
              endTime: cue.endTime,
              startMs: typeof cue.startMs === "number" ? cue.startMs : Math.round((cue.startTime || 0) * 1000),
              endMs: typeof cue.endMs === "number" ? cue.endMs : Math.round((cue.endTime || 0) * 1000),
              text: cue.text,
              rawText: cue.rawText || cue.text
            };
            this.recentCues.unshift(cueCopy);
            if (this.recentCues.length > 9) {
              this.recentCues.length = 9;
            }
            if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
              chrome.runtime.sendMessage({
                type: "RECENT_CUES_UPDATED",
                cues: [...this.recentCues]
              }).catch(() => { });
            }
          }
        }
        if (cue && this.sessionLogger) {
          this.sessionLogger.recordCueSeen(cue);
        }
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          chrome.runtime.sendMessage({
            type: "SUBTITLE_CUE_CHANGED",
            cue,
            currentTime: (this.activeVideo && typeof this.activeVideo.currentTime === "number") ? this.activeVideo.currentTime : 0,
            series: this.episodeMeta?.series || "",
            title: this.episodeMeta?.title || "",
            cueHash: this.episodeMeta?.cueHash || "",
            episodeKey: this.episodeMeta?.episodeKey || "",
            site: this.episodeMeta?.site || "generic",
            highlightTerm: (this.renderer && typeof this.renderer.activeHighlightTerm === "string") ? this.renderer.activeHighlightTerm : "",
            offset: this.syncEngine.offset,
            offsetMs: this.syncEngine.offsetMs
          }).catch(() => { });
        }

      } catch (_) { }
    }

    broadcastOffset(offsetMs) {
      try {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          chrome.runtime.sendMessage({
            type: "SUBTITLE_OFFSET_CHANGED",
            offsetMs,
            offset: offsetMs / 1000
          }).catch(() => { });
        }
      } catch (_) { }
      this.broadcastActiveCue(this.syncEngine.currentCue);
    }

    persistOffset(offsetMs) {
      try {
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          chrome.storage.local.set({ subtitle_timing_offset: offsetMs });
        }
      } catch (_) { }
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem("subtitle_timing_offset", String(offsetMs));
        }
      } catch (_) { }
    }

    broadcastPosition(pos) {
      try {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          chrome.runtime.sendMessage({
            type: "SUBTITLE_POSITION_CHANGED",
            position: pos
          }).catch(() => { });
        }
      } catch (_) { }
    }

    persistPosition(pos) {
      if (typeof pos === "string") {
        if (pos === "top") pos = { relX: 0.5, relY: 0.12 };
        else if (pos === "bottom") pos = { relX: 0.5, relY: 0.78 };
        else if (pos === "center") pos = { relX: 0.5, relY: 0.5 };
      }
      if (!pos || typeof pos.relX !== "number" || typeof pos.relY !== "number") return;
      try {
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          chrome.storage.local.set({ subtitle_overlay_position: pos });
        }
      } catch (_) { }
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem("subtitle_overlay_position", JSON.stringify(pos));
        }
      } catch (_) { }
    }

    setMiningEnabled(enabled) {
      this.miningEnabled = Boolean(enabled);
      if (!this.miningEnabled) {
        this.renderer?.setDisplayEnabled?.(false);
        try { this.hudPopup?.close?.(); } catch (_) {}
        try { window.__kirokuUnifiedPopup?.close?.(); } catch (_) {}
        if (this.hud?.hostEl?.style) this.hud.hostEl.style.display = "none";
        if (this.hudHost?.hostEl?.style) this.hudHost.hostEl.style.display = "none";
        if (this.ytAdapter && typeof this.ytAdapter.setDisplayEnabled === "function") {
          this.ytAdapter.setDisplayEnabled(false);
        }
        if (this.netflixAdapter && typeof this.netflixAdapter.setDisplayEnabled === "function") {
          this.netflixAdapter.setDisplayEnabled(false);
        }
      } else {
        if (this.hud?.hostEl?.style) this.hud.hostEl.style.display = "";
        if (this.hudHost?.hostEl?.style) this.hudHost.hostEl.style.display = "";
        this.setSubtitlesDisplay(this.subtitlesDisplayEnabled !== false);
      }
    }

    setSubtitlesDisplay(enabled) {
      this.subtitlesDisplayEnabled = Boolean(enabled);
      const effective = this.miningEnabled === false ? false : this.subtitlesDisplayEnabled;
      this.renderer.setDisplayEnabled(effective);
      if (this.ytAdapter && typeof this.ytAdapter.setDisplayEnabled === "function") {
        this.ytAdapter.setDisplayEnabled(effective);
      }
      if (this.netflixAdapter && typeof this.netflixAdapter.setDisplayEnabled === "function") {
        this.netflixAdapter.setDisplayEnabled(effective);
      }
      if (effective && this.syncEngine?.currentCue) {
        this.renderer.renderCue(this.syncEngine.currentCue);
      }
    }

    async triggerAutoDetect() {
      if (this.activeVideo) {
        const best = typeof findBestJapaneseTrack === "function" ? findBestJapaneseTrack(this.activeVideo) : null;
        if (best && typeof extractCuesFromTextTrack === "function") {
          const cues = extractCuesFromTextTrack(best);
          if (cues && cues.length > 0) {
            this.handleCuesLoaded(cues, best.label || "Japanese Track");
            this.setSubtitlesDisplay(true);
            if (this.hud) {
              this.hud.updateTrackStatus({
                source: "embedded",
                name: best.label || "Japanese Track",
                count: cues.length
              });
            }
            return true;
          }
        }

        if (this.activeVideo.textTracks && this.activeVideo.textTracks.length > 0) {
          for (let i = 0; i < this.activeVideo.textTracks.length; i++) {
            const tr = this.activeVideo.textTracks[i];
            if (typeof isJapaneseTextTrack === "function" && isJapaneseTextTrack(tr) && typeof extractCuesFromTextTrack === "function") {
              const cues = extractCuesFromTextTrack(tr);
              if (cues && cues.length > 0) {
                this.handleCuesLoaded(cues, tr.label || "Japanese (Embedded)");
                this.setSubtitlesDisplay(true);
                if (this.hud) {
                  this.hud.updateTrackStatus({
                    source: "embedded",
                    name: tr.label || "Japanese (Embedded)",
                    count: cues.length
                  });
                }
                return true;
              }
            }
          }
        }
      }

      if (this.ytAdapter && typeof this.ytAdapter.detectCaptions === "function") {
        try {
          const ytResult = await this.ytAdapter.detectCaptions();
          if (ytResult && ytResult.cues && ytResult.cues.length > 0) {
            this.handleCuesLoaded(ytResult.cues, "YouTube Captions (ja)");
            this.setSubtitlesDisplay(true);
            return true;
          }
        } catch (_) { }
      }

      if (this.hud && typeof this.hud.triggerJimakuSearch === "function") {
        await this.hud.triggerJimakuSearch();
        return true;
      }

      return false;
    }

    triggerJimakuSearch(query = "") {
      if (this.hud && typeof this.hud.triggerJimakuSearch === "function") {
        return this.hud.triggerJimakuSearch(query);
      }
    }

    async captureCurrentFrame(options = {}) {
      if (!this.activeVideo || !this.activeVideo.isConnected) {
        return {
          ok: false,
          error: "NO_ACTIVE_VIDEO",
          message: "No active video element detected"
        };
      }

      const rect = typeof this.activeVideo.getBoundingClientRect === "function"
        ? this.activeVideo.getBoundingClientRect()
        : null;

      if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
        return {
          ok: false,
          error: "INVALID_VIDEO_RECT",
          message: "Video dimensions are 0 or not visible"
        };
      }

      const cropper = typeof ImageCropper !== "undefined"
        ? ImageCropper
        : (typeof window !== "undefined" ? window.ImageCropper : null);

      if (!cropper || typeof cropper.cropVideoFrame !== "function") {
        return {
          ok: false,
          error: "IMAGE_CROPPER_MISSING",
          message: "ImageCropper utility is not loaded"
        };
      }

      const targetTime = (typeof options.targetTime === "number" && Number.isFinite(options.targetTime))
        ? options.targetTime
        : ((typeof options.timestamp === "number" && Number.isFinite(options.timestamp)) ? options.timestamp : null);

      if (targetTime !== null && this.activeVideo.paused && Math.abs(this.activeVideo.currentTime - targetTime) > 0.15) {
        try {
          await new Promise((resolve) => {
            let settled = false;
            const onSeeked = () => {
              if (settled) return;
              settled = true;
              if (this.activeVideo && typeof this.activeVideo.removeEventListener === "function") {
                this.activeVideo.removeEventListener("seeked", onSeeked);
              }
              resolve();
            };
            if (typeof this.activeVideo.addEventListener === "function") {
              this.activeVideo.addEventListener("seeked", onSeeked, { once: true });
            }
            this.activeVideo.currentTime = Math.max(0, targetTime);
            setTimeout(() => {
              if (!settled) {
                settled = true;
                resolve();
              }
            }, 350);
          });
        } catch (_) { }
      }

      // Attempt Tier 1: Direct canvas capture from video element (untainted / local / same-origin)
      if (typeof document !== "undefined" && typeof document.createElement === "function") {
        try {
          const vw = Number.isFinite(this.activeVideo.videoWidth) && this.activeVideo.videoWidth > 0
            ? this.activeVideo.videoWidth
            : (Number.isFinite(this.activeVideo.clientWidth) ? this.activeVideo.clientWidth : 0);
          const vh = Number.isFinite(this.activeVideo.videoHeight) && this.activeVideo.videoHeight > 0
            ? this.activeVideo.videoHeight
            : (Number.isFinite(this.activeVideo.clientHeight) ? this.activeVideo.clientHeight : 0);
          if (vw > 0 && vh > 0) {
            const targetDim = cropper.calculateTargetDimensions(vw, vh, options.maxWidth || 1280, options.maxHeight || 720);
            const canvas = typeof options.createCanvas === "function"
              ? options.createCanvas(targetDim.width, targetDim.height)
              : document.createElement("canvas");
            canvas.width = targetDim.width;
            canvas.height = targetDim.height;
            const ctx = (typeof canvas.getContext === "function" && canvas.getContext("2d", { willReadFrequently: true })) || (typeof canvas.getContext === "function" && canvas.getContext("2d"));
            if (ctx) {
              ctx.drawImage(this.activeVideo, 0, 0, canvas.width, canvas.height);
              if (options.checkDrm !== false && typeof cropper.checkBlackFrame === "function" && typeof ctx.getImageData === "function") {
                try {
                  const frameData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                  if (frameData && frameData.data && cropper.checkBlackFrame(frameData.data, canvas.width, canvas.height)) {
                    throw new Error("BLACK_FRAME_DETECTED");
                  }
                } catch (readErr) {
                  // Canvas tainted or black frame -> throw to fall back to Tier 2 captureVisibleTab
                  throw readErr;
                }
              }
              const dataUrl = typeof canvas.toDataURL === "function"
                ? canvas.toDataURL("image/jpeg", options.quality || 0.92)
                : "";
              if (dataUrl && dataUrl.startsWith("data:image/jpeg")) {
                const res = {
                  ok: true,
                  dataUrl,
                  width: canvas.width,
                  height: canvas.height
                };
                if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
                  chrome.runtime.sendMessage({
                    type: "SCREENSHOT_CAPTURED",
                    dataUrl: res.dataUrl,
                    timestamp: this.activeVideo.currentTime,
                    width: res.width,
                    height: res.height,
                    captureId: options.captureId || null
                  }).catch(() => { });
                }
                return res;
              }
            }
          }
        } catch (_) {
          // Cross-origin stream / tainted canvas / black frame -> fall back to captureVisibleTab below
        }
      }

      let bgResponse;
      try {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          bgResponse = await chrome.runtime.sendMessage({
            type: "CAPTURE_VIDEO_FRAME",
            format: options.format || "jpeg",
            quality: typeof options.quality === "number" && options.quality <= 1
              ? Math.round(options.quality * 100)
              : (options.quality || 95)
          });
        }
      } catch (err) {
        return {
          ok: false,
          error: "CAPTURE_REQUEST_FAILED",
          message: err?.message || "Failed to communicate with background service worker"
        };
      }

      if (!bgResponse?.ok || !bgResponse.dataUrl) {
        const failRes = {
          ok: false,
          error: bgResponse?.error || "CAPTURE_FAILED",
          message: bgResponse?.message || "Failed to capture visible tab"
        };
        try {
          if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
            chrome.runtime.sendMessage({
              type: "SCREENSHOT_CAPTURE_STATUS",
              ok: false,
              error: failRes.error,
              message: failRes.message,
              captureId: options.captureId || null
            }).catch(() => { });
          }
        } catch (_) { }
        return failRes;
      }

      const dpr = typeof options.devicePixelRatio === "number"
        ? options.devicePixelRatio
        : (typeof window !== "undefined" && window.devicePixelRatio) || 1;

      const cropResult = await cropper.cropVideoFrame(bgResponse.dataUrl, rect, {
        devicePixelRatio: dpr,
        maxWidth: options.maxWidth || 1280,
        maxHeight: options.maxHeight || 720,
        quality: options.quality || 0.92,
        checkDrm: options.checkDrm !== false,
        loadImage: options.loadImage,
        createCanvas: options.createCanvas
      });

      if (cropResult.ok) {
        try {
          if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
            chrome.runtime.sendMessage({
              type: "SCREENSHOT_CAPTURED",
              dataUrl: cropResult.dataUrl,
              timestamp: this.activeVideo.currentTime,
              width: cropResult.width,
              height: cropResult.height,
              captureId: options.captureId || null
            }).catch(() => { });
          }
        } catch (_) { }
      } else {
        try {
          if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
            chrome.runtime.sendMessage({
              type: "SCREENSHOT_CAPTURE_STATUS",
              ok: false,
              error: cropResult.error || "CAPTURE_FAILED",
              message: cropResult.message || "Protected video frame cannot be captured",
              captureId: options.captureId || null
            }).catch(() => { });
          }
        } catch (_) { }
      }

      return cropResult;
    }

    handleMessage(message, _sender, sendResponse) {
      if (message?.type === "MINING_MODE_CHANGED") {
        this.setMiningEnabled(Boolean(message.enabled));
        sendResponse?.({ ok: true, miningEnabled: this.miningEnabled });
        return true;
      }
      if (message?.type === "PING_VIDEO_MINING" || message?.type === "PING_KIROKU_VIDEO") {
        sendResponse?.({ ok: true, active: Boolean(this.activeVideo) });
        return true;
      }
      if (message?.type === "TRIGGER_VIDEO_SCREENSHOT") {
        this.captureCurrentFrame(message.options).then(res => {
          sendResponse?.(res);
        }).catch(err => {
          sendResponse?.({ ok: false, error: err?.message || "SCREENSHOT_FAILED" });
        });
        return true;
      }
      if (message?.type === "SEEK_TO") {
        const ms = typeof message.ms === "number"
          ? message.ms
          : (typeof message.time === "number"
            ? message.time * 1000
            : (typeof message.seconds === "number" ? message.seconds * 1000 : null));
        if (ms !== null && !isNaN(ms) && this.activeVideo) {
          const targetSec = Math.max(0, ms / 1000);
          if (this.activeAdapter?.capabilities?.seek && typeof this.activeAdapter.seek === "function") {
            this.activeAdapter.seek(targetSec);
          } else {
            this.activeVideo.currentTime = targetSec;
          }
          if (this.syncEngine && typeof this.syncEngine.sync === "function") {
            this.syncEngine.sync(true);
          }
          sendResponse?.({ ok: true, currentTime: this.activeVideo.currentTime });
          return true;
        }
        sendResponse?.({ ok: false, error: "NO_ACTIVE_VIDEO_OR_INVALID_TIME" });
        return true;
      }
      if (message?.type === "GET_RECENT_CUES") {
        sendResponse?.({ ok: true, cues: [...(this.recentCues || [])] });
        return true;
      }
      if (message?.type === "LOAD_SUBTITLE_CUES" && Array.isArray(message.cues)) {
        (async () => {
          try {
            await this.resolveEpisodeMetadata().catch(() => {});
          } catch (_) {}
          this.handleCuesLoaded(message.cues, message.filename || "");
          this.recentCues = [];
          this.setSubtitlesDisplay(true);
          try {
            if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
              chrome.runtime.sendMessage({ type: "RECENT_CUES_UPDATED", cues: [] }).catch(() => { });
            }
          } catch (_) { }
          sendResponse?.({ ok: true, cueCount: message.cues.length });
        })();
        return true;
      }
      if (message?.type === "HUD_ACTIVE_CUE_CHANGED" && message.cue) {
        if (this.sessionLogger) {
          this.sessionLogger.recordCueSeen(message.cue);
        }
        sendResponse?.({ ok: true });
        return true;
      }
      if (message?.type === "KIROKU_WORD_MINED") {
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
          try {
            window.dispatchEvent(new CustomEvent("kiroku:word-mined", {
              detail: { lemma: message.lemma || message.surface || "", surface: message.surface || message.lemma || "" }
            }));
          } catch (_) {}
        }
        sendResponse?.({ ok: true });
        return true;
      }
      if (message?.type === "UPDATE_ANNOTATED_CUES") {
        const incomingCues = Array.isArray(message.cues) ? message.cues : (Array.isArray(message.annotatedCues) ? message.annotatedCues : []);
        if (Array.isArray(this.syncEngine.cues) && this.syncEngine.cues.length > 0) {
          const cuesById = new Map();
          const cuesByText = new Map();
          for (let i = 0; i < this.syncEngine.cues.length; i++) {
            const c = this.syncEngine.cues[i];
            const cueId = c.id ?? i;
            cuesById.set(String(cueId), c);
            if (c.text && !cuesByText.has(c.text)) {
              cuesByText.set(c.text, c);
            }
          }

          for (let i = 0; i < incomingCues.length; i++) {
            const incCue = incomingCues[i];
            if (!incCue) continue;
            let existing = null;
            if (incCue.id !== undefined && incCue.id !== null) {
              existing = cuesById.get(String(incCue.id));
            }
            if (!existing && i < this.syncEngine.cues.length && this.syncEngine.cues[i].text === incCue.text) {
              existing = this.syncEngine.cues[i];
            }
            if (!existing && incCue.text) {
              existing = cuesByText.get(incCue.text);
            }
            if (existing && Array.isArray(incCue.tokens)) {
              existing.tokens = incCue.tokens;
            }
          }
        } else if (incomingCues.length > 0) {
          this.syncEngine.setCues(incomingCues);
        }

        if (this.syncEngine.currentCue) {
          const cur = this.syncEngine.currentCue;
          const matching = incomingCues.find(c =>
            (c.id !== undefined && cur.id !== undefined && String(c.id) === String(cur.id)) ||
            (c.text === cur.text)
          );
          if (matching && Array.isArray(matching.tokens)) {
            cur.tokens = matching.tokens;
          }
          this.renderer.renderCue(this.syncEngine.currentCue);
          this.broadcastActiveCue(this.syncEngine.currentCue);
          if (this.hud) {
            this.hud.setSubStatus({
              source: this.activeFilename ? "file" : "embedded",
              name: this.activeFilename || "subtitles",
              count: this.syncEngine.cues.length,
              offsetMs: this.syncEngine.offsetMs || 0
            });
          }
        }

        try {
          if (typeof chrome !== "undefined" && chrome.storage?.local) {
            chrome.storage.local.set({
              active_subtitle_cues: this.syncEngine.cues
            });
          }
        } catch (_) { }

        sendResponse?.({ ok: true, count: incomingCues.length });
        return true;
      }
      if (message?.type === "CLEAR_SUBTITLES") {
        this.syncEngine.setCues([]);
        this.syncEngine.setOffsetMs(0);
        this.persistOffset(0);
        this.activeFilename = "";
        this.recentCues = [];
        try {
          if (typeof chrome !== "undefined" && chrome.storage?.local) {
            const pageKey = (typeof location !== "undefined" && location.origin && location.pathname)
              ? (location.origin + location.pathname + (location.search || ""))
              : "";
            const keysToRemove = ["active_subtitle_cues", "active_subtitle_filename"];
            if (pageKey) keysToRemove.push(`kiroku_sub_url_${pageKey}`);
            chrome.storage.local.remove(keysToRemove);
          }
        } catch (_) { }
        try {
          if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
            chrome.runtime.sendMessage({ type: "RECENT_CUES_UPDATED", cues: [] }).catch(() => { });
          }
        } catch (_) { }
        this.renderer.renderCue(null);
        this.broadcastActiveCue(null);
        this.broadcastOffset(0);
        sendResponse?.({ ok: true });
        return true;
      }
      if (message?.type === "HIGHLIGHT_SUBTITLE_WORD" || message?.type === "JAPANESE_TEXT_CAPTURED") {
        if (typeof message.text === "string" && message.text.trim()) {
          this.renderer.activeHighlightTerm = message.text.trim();
          // Orange highlighting strictly belongs to Subtitle History & Side Panel preview, not the live video overlay
        }
        sendResponse?.({ ok: true });
        return true;
      }
      if (message?.type === "KIROKU_OFFSET_UPDATED" && typeof message.offsetMs === "number") {
        this.syncEngine.setOffsetMs(message.offsetMs);
        if (this.hudHost && typeof this.hudHost.setOffsetMs === "function") {
          this.hudHost.setOffsetMs(message.offsetMs);
        }
        if (this.syncEngine && typeof this.syncEngine.sync === "function") {
          this.syncEngine.sync(true);
        }
        this.persistOffset(message.offsetMs);
        this.broadcastOffset(message.offsetMs);
        sendResponse?.({ ok: true, offsetMs: message.offsetMs });
        return true;
      }
      if (message?.type === "SET_SUBTITLE_OFFSET") {
        let offsetMs = 0;
        if (typeof message.offsetMs === "number" && !isNaN(message.offsetMs)) {
          offsetMs = Math.round(message.offsetMs);
        } else if (typeof message.offset === "number" && !isNaN(message.offset)) {
          if (message.unit === "ms") {
            offsetMs = Math.round(message.offset);
          } else {
            offsetMs = Math.round(message.offset * 1000);
          }
        }
        this.syncEngine.setOffsetMs(offsetMs);
        if (this.hudHost && typeof this.hudHost.setOffsetMs === "function") {
          this.hudHost.setOffsetMs(offsetMs);
        }
        if (this.syncEngine && typeof this.syncEngine.sync === "function") {
          this.syncEngine.sync(true);
        }
        this.persistOffset(offsetMs);
        this.broadcastOffset(offsetMs);
        sendResponse?.({ ok: true, offset: offsetMs / 1000, offsetMs });
        return true;
      }
      if (message?.type === "SELECT_YOUTUBE_TRACK" && typeof message.trackIndex === "number") {
        if (this.ytAdapter && typeof this.ytAdapter.selectTrack === "function") {
          this.ytAdapter.selectTrack(message.trackIndex).then(() => {
            sendResponse?.({ ok: true, trackIndex: message.trackIndex });
          }).catch(err => {
            sendResponse?.({ ok: false, error: err?.message || "TRACK_SELECT_FAILED" });
          });
          return true;
        }
        sendResponse?.({ ok: false, error: "NO_YOUTUBE_ADAPTER" });
        return true;
      }
      if (message?.type === "SET_SUBTITLE_POSITION" && message.position) {
        this.renderer.setPosition(message.position);
        const resolvedPos = this.renderer.getPosition();
        this.persistPosition(resolvedPos);
        this.broadcastPosition(resolvedPos);
        sendResponse?.({ ok: true, position: resolvedPos });
        return true;
      }
      if (message?.type === "SET_SUBTITLE_SIZE") {
        const size = typeof message.size === "number" ? message.size : parseInt(message.size, 10);
        if (size > 0) {
          this.renderer.setFontSize(size);
          try {
            if (typeof chrome !== "undefined" && chrome.storage?.local) {
              chrome.storage.local.set({ active_sub_size: size });
            }
          } catch (_) { }
          sendResponse?.({ ok: true, size });
          return true;
        }
      }
      if (message?.type === "SET_SUBTITLE_OPACITY") {
        const opacity = typeof message.opacity === "number" ? message.opacity : parseFloat(message.opacity);
        if (!isNaN(opacity)) {
          this.renderer.setOpacity(opacity);
          try {
            if (typeof chrome !== "undefined" && chrome.storage?.local) {
              chrome.storage.local.set({ subtitle_opacity: opacity });
            }
          } catch (_) { }
          sendResponse?.({ ok: true, opacity });
          return true;
        }
      }
      if (message?.type === "SET_FURIGANA_MODE") {
        const mode = message.mode || "all";
        this.renderer.setFuriganaMode(mode);
        if (this.hudHost && typeof this.hudHost.setFuriganaMode === "function") {
          this.hudHost.setFuriganaMode(mode);
        }
        try {
          if (typeof chrome !== "undefined" && chrome.storage?.local) {
            chrome.storage.local.set({ "kiroku.anime.prefs.furigana": mode });
          }
        } catch (_) { }
        sendResponse?.({ ok: true, mode });
        return true;
      }
      if (message?.type === "SET_SUB_ANNOTATOR_COLORS") {
        const enabled = message.enabled !== false;
        if (this.renderer) {
          this.renderer.annotatorColorsEnabled = enabled;
          if (this.lastActiveCue) {
            this.renderer.renderCue(this.lastActiveCue);
          }
        }
        try {
          if (typeof chrome !== "undefined" && chrome.storage?.local) {
            chrome.storage.local.set({ sub_annotator_colors_enabled: enabled });
          }
        } catch (_) {}
        sendResponse?.({ ok: true, enabled });
        return true;
      }
      if (message?.type === "GET_SUBTITLE_POSITION") {
        sendResponse?.({ ok: true, position: this.renderer.getPosition() });
        return true;
      }
      if (message?.type === "RESET_SUBTITLE_POSITION") {
        this.renderer.resetPosition();
        this.persistPosition(this.renderer.getPosition());
        this.broadcastPosition(this.renderer.getPosition());
        sendResponse?.({ ok: true, position: this.renderer.getPosition() });
        return true;
      }
      if (message?.type === "SET_AUTO_PAUSE_ON_HOVER" && typeof message.enabled === "boolean") {
        this.autoPauseController.setEnabled(message.enabled);
        sendResponse?.({ ok: true, enabled: message.enabled });
        return true;
      }
      if (message?.type === "SET_SUBTITLES_DISPLAY" && typeof message.enabled === "boolean") {
        this.setSubtitlesDisplay(message.enabled);
        sendResponse?.({ ok: true, enabled: message.enabled });
        return true;
      }
      if (message?.type === "GET_SUBTITLES_DISPLAY") {
        sendResponse?.({ ok: true, enabled: this.renderer.displayEnabled !== false });
        return true;
      }
      if (message?.type === "GET_VIDEO_STATE") {
        sendResponse?.({
          ok: true,
          hasVideo: Boolean(this.activeVideo),
          videoState: this.detector.getVideoState(),
          offset: this.syncEngine.offset,
          offsetMs: this.syncEngine.offsetMs,
          cueCount: this.syncEngine.cues.length,
          activeFilename: this.activeFilename,
          autoPauseEnabled: this.autoPauseController.enabled,
          subtitlesDisplayEnabled: this.renderer.displayEnabled !== false,
          subtitlePosition: this.renderer.getPosition(),
          recentCues: [...(this.recentCues || [])]
        });
        return true;
      }
    }

    init() {
      this.detector.start();

      if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
        chrome.runtime.onMessage.addListener(this._boundMessageHandler);
      }

      this.hotkeyController.attach();

      // Initialize active subtitle cues from storage (supports per-URL persistence and HiAnime iframes)
      try {
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          const pageKey = (typeof location !== "undefined" && location.origin && location.pathname)
            ? (location.origin + location.pathname + (location.search || ""))
            : "";
          const urlKeyRaw = pageKey ? `kiroku_sub_url_${pageKey}` : null;
          const urlKeyEnc = pageKey ? `kiroku_sub_url_${encodeURIComponent(pageKey)}` : null;
          const keysToGet = ["active_subtitle_cues", "active_subtitle_filename", "active_subtitle_episode_key"];
          if (urlKeyRaw) keysToGet.push(urlKeyRaw);
          if (urlKeyEnc && urlKeyEnc !== urlKeyRaw) keysToGet.push(urlKeyEnc);

          chrome.storage.local.get(keysToGet, (result) => {
            const urlCached = (urlKeyEnc && result?.[urlKeyEnc]) || (urlKeyRaw && result?.[urlKeyRaw]) || null;
            if (urlCached && Array.isArray(urlCached.cues) && urlCached.cues.length > 0) {
              this.handleCuesLoaded(urlCached.cues, urlCached.filename || "subtitles");
              this.setSubtitlesDisplay(true);
              return;
            }

            if (Array.isArray(result?.active_subtitle_cues) && result.active_subtitle_cues.length > 0) {
              const savedEpKey = String(result?.active_subtitle_episode_key || "");
              const parser = typeof TitleParser !== "undefined" ? TitleParser : (globalThis.TitleParser || null);
              let currentEpKey = String(this.episodeMeta?.episodeKey || "");
              if (!currentEpKey && parser?.parseEpisodeKey && typeof location !== "undefined") {
                const parsed = parser.parseEpisodeKey(location.href, document.title || "");
                currentEpKey = typeof parsed === "string" ? parsed : (parsed?.episodeKey || "");
              }
              if (savedEpKey && currentEpKey && savedEpKey === currentEpKey) {
                this.handleCuesLoaded(result.active_subtitle_cues, result.active_subtitle_filename || "subtitles");
                this.setSubtitlesDisplay(true);
              }
            }
          });
          if (chrome.storage?.onChanged) {
            chrome.storage.onChanged.addListener((changes, areaName) => {
              if (areaName === "local" && changes?.active_subtitle_cues) {
                const newCues = Array.isArray(changes.active_subtitle_cues.newValue)
                  ? changes.active_subtitle_cues.newValue
                  : [];
                const nextName = changes.active_subtitle_filename?.newValue || "";
                // Skip redundant re-sync if LOAD_SUBTITLE_CUES already loaded these exact cues
                if (
                  Array.isArray(this.syncEngine.cues) &&
                  this.syncEngine.cues.length === newCues.length &&
                  (newCues.length === 0 || (this.syncEngine.cues[0]?.text === newCues[0]?.text && this.syncEngine.cues[newCues.length - 1]?.text === newCues[newCues.length - 1]?.text)) &&
                  (!nextName || nextName === this.activeFilename)
                ) {
                  return;
                }
                this.syncEngine.setCues(newCues);
                if (changes.active_subtitle_filename?.newValue) {
                  this.activeFilename = changes.active_subtitle_filename.newValue;
                } else if (newCues.length === 0) {
                  this.activeFilename = "";
                }
                this.renderer.ensureMounted();
                this.renderer.updatePosition();
                this.broadcastActiveCue(this.syncEngine.currentCue);
                if (this.hud) {
                  this.hud.setSubStatus({
                    source: "file",
                    name: this.activeFilename || "subtitles",
                    count: newCues.length,
                    offsetMs: this.syncEngine.offsetMs || 0
                  });
                }
              }
            });
          }
        }
      } catch (_) { }

      // Initialize subtitle overlay position from storage
      try {
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          chrome.storage.local.get(["subtitle_overlay_position", "active_sub_size", "subtitle_opacity", "kiroku.anime.prefs.furigana"], (result) => {
            if (result?.subtitle_overlay_position && typeof result.subtitle_overlay_position.relX === "number" && typeof result.subtitle_overlay_position.relY === "number") {
              this.renderer.setPosition(result.subtitle_overlay_position);
            }
            if (result?.active_sub_size) {
              const sz = parseInt(result.active_sub_size, 10);
              if (sz > 0) this.renderer.setFontSize(sz);
            }
            if (result?.subtitle_opacity !== undefined) {
              const op = parseFloat(result.subtitle_opacity);
              if (!isNaN(op)) this.renderer.setOpacity(op);
            }
            if (result?.["kiroku.anime.prefs.furigana"]) {
              this.renderer.setFuriganaMode(result["kiroku.anime.prefs.furigana"]);
            }
          });
          if (chrome.storage?.onChanged) {
            chrome.storage.onChanged.addListener((changes, areaName) => {
              if (areaName === "local") {
                if (changes?.subtitle_overlay_position?.newValue) {
                  const newPos = changes.subtitle_overlay_position.newValue;
                  if (newPos && typeof newPos.relX === "number" && typeof newPos.relY === "number") {
                    this.renderer.setPosition(newPos);
                  }
                }
                if (changes?.active_sub_size?.newValue) {
                  const sz = parseInt(changes.active_sub_size.newValue, 10);
                  if (sz > 0) this.renderer.setFontSize(sz);
                }
                if (changes?.subtitle_opacity?.newValue !== undefined) {
                  const op = parseFloat(changes.subtitle_opacity.newValue);
                  if (!isNaN(op)) this.renderer.setOpacity(op);
                }
                if (changes?.["kiroku.anime.prefs.furigana"]?.newValue) {
                  this.renderer.setFuriganaMode(changes["kiroku.anime.prefs.furigana"].newValue);
                }
              }
            });
          }
        } else if (typeof localStorage !== "undefined") {
          const stored = localStorage.getItem("subtitle_overlay_position");
          if (stored) {
            try {
              const parsed = JSON.parse(stored);
              if (parsed && typeof parsed.relX === "number" && typeof parsed.relY === "number") {
                this.renderer.setPosition(parsed);
              }
            } catch (_) { }
          }
        }
      } catch (_) { }

      // Initialize subtitle timing offset preference from storage
      try {
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          chrome.storage.local.get("subtitle_timing_offset", (result) => {
            if (typeof result?.subtitle_timing_offset === "number" && !isNaN(result.subtitle_timing_offset)) {
              this.syncEngine.setOffsetMs(result.subtitle_timing_offset);
            }
          });
          if (chrome.storage?.onChanged) {
            chrome.storage.onChanged.addListener((changes, areaName) => {
              if (areaName === "local" && changes?.subtitle_timing_offset && typeof changes.subtitle_timing_offset.newValue === "number") {
                this.syncEngine.setOffsetMs(changes.subtitle_timing_offset.newValue);
              }
            });
          }
        } else if (typeof localStorage !== "undefined") {
          const stored = localStorage.getItem("subtitle_timing_offset");
          if (stored !== null) {
            const parsed = parseInt(stored, 10);
            if (!isNaN(parsed)) {
              this.syncEngine.setOffsetMs(parsed);
            }
          }
        }
      } catch (_) { }

      // Initialize auto-pause preference from storage
      try {
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          chrome.storage.local.get("auto_pause_on_hover", (result) => {
            if (typeof result?.auto_pause_on_hover === "boolean") {
              this.autoPauseController.setEnabled(result.auto_pause_on_hover);
            }
          });
          if (chrome.storage?.onChanged) {
            chrome.storage.onChanged.addListener((changes, areaName) => {
              if (areaName === "local" && changes?.auto_pause_on_hover) {
                this.autoPauseController.setEnabled(Boolean(changes.auto_pause_on_hover.newValue));
              }
            });
          }
        } else if (typeof localStorage !== "undefined") {
          const stored = localStorage.getItem("auto_pause_on_hover");
          if (stored !== null) {
            this.autoPauseController.setEnabled(stored === "true");
          }
        }
      } catch (_) { }

      // Initialize mining mode & subtitle display preference from storage
      try {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          chrome.runtime.sendMessage({ type: "GET_MINING_MODE" }).then((res) => {
            if (res && typeof res.enabled === "boolean") {
              this.setMiningEnabled(res.enabled);
            }
          }).catch(() => {});
        }
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          chrome.storage.local.get(["subtitles_display_enabled", "kiroku.mining_mode_enabled"], (result) => {
            if (typeof result?.["kiroku.mining_mode_enabled"] === "boolean") {
              this.setMiningEnabled(result["kiroku.mining_mode_enabled"]);
            }
            if (typeof result?.subtitles_display_enabled === "boolean") {
              this.setSubtitlesDisplay(result.subtitles_display_enabled);
            } else {
              this.setSubtitlesDisplay(false);
            }
          });
          if (chrome.storage?.onChanged) {
            chrome.storage.onChanged.addListener((changes, areaName) => {
              if (areaName === "local" && typeof changes?.["kiroku.mining_mode_enabled"]?.newValue === "boolean") {
                this.setMiningEnabled(changes["kiroku.mining_mode_enabled"].newValue);
              }
              if (areaName === "local" && typeof changes?.subtitles_display_enabled?.newValue === "boolean") {
                this.setSubtitlesDisplay(changes.subtitles_display_enabled.newValue);
              }
            });
          }
        } else if (typeof localStorage !== "undefined") {
          const stored = localStorage.getItem("subtitles_display_enabled");
          if (stored !== null) {
            this.setSubtitlesDisplay(stored === "true");
          } else {
            this.setSubtitlesDisplay(false);
          }
        } else {
          this.setSubtitlesDisplay(false);
        }
      } catch (_) {
        this.setSubtitlesDisplay(false);
      }

      // Check for YouTube adapter
      const ytMod = typeof YouTubeAdapter !== "undefined"
        ? YouTubeAdapter
        : (typeof window !== "undefined" ? window.YouTubeAdapter : null);
      if (ytMod && typeof ytMod.YouTubeAdapter === "function" && ytMod.isYouTubePage()) {
        this.ytAdapter = new ytMod.YouTubeAdapter({
          onVideoChanged: ({ title } = {}) => {
            this._handleSpaNavigation(title || "");
          },
          onCuesLoaded: (cues, track, ytInfo) => {
            if (ytInfo?.title) {
              this._ytBridgeTitle = ytInfo.title;
            }
            const curUrl = typeof location !== "undefined" ? location.href : "";
            if (this.episodeMeta && (this.episodeMeta.sourceUrl !== curUrl || this.episodeMeta.isGenericIdentity)) {
              this.episodeMeta = null;
            }
            const filename = `YouTube CC (${track.name || track.languageCode})`;
            this.handleCuesLoaded(cues, filename);
          }
        });
        this.ytAdapter.setDisplayEnabled(this.subtitlesDisplayEnabled);
        this.ytAdapter.init();
      }

      // Check for Netflix adapter
      this._netflixCollectedCues = [];
      const nfMod = typeof NetflixAdapter !== "undefined"
        ? NetflixAdapter
        : (typeof window !== "undefined" ? window.NetflixAdapter : null);
      if (nfMod && typeof nfMod.NetflixAdapter === "function" && nfMod.isNetflixPage()) {
        this.netflixAdapter = new nfMod.NetflixAdapter({
          video: this.activeVideo,
          onCue: (cue) => {
            const curUrl = typeof location !== "undefined" ? location.href : "";
            if (curUrl && this.episodeMeta?.sourceUrl && this.episodeMeta.sourceUrl !== curUrl) {
              this._handleSpaNavigation("");
            }
            if (cue) {
              this.activeFilename = "Netflix Subtitles (Live)";
              this._collectNetflixCue(cue);
              this.renderer.renderCue(cue);
              this.broadcastActiveCue(cue);
            } else {
              this._finalizeLastNetflixCue();
              this.renderer.renderCue(null);
              this.broadcastActiveCue(null);
            }
          }
        });
        this.netflixAdapter.setDisplayEnabled(this.subtitlesDisplayEnabled);
        this.netflixAdapter.init();
      }

      console.log("[AnkiMiner Video POC] Initialized in frame:", typeof window !== "undefined" ? window.location?.href : "");
    }

    _handleSpaNavigation(nextTitle = "") {
      if (nextTitle) {
        this._ytBridgeTitle = nextTitle;
      } else {
        this._ytBridgeTitle = "";
      }
      if (this.sessionLogger) {
        this.sessionLogger.flushSession("spa_navigation").catch(() => {});
        if (this.sessionLogger.cueHash && this.sessionLogger.lastPositionMs > 0) {
          this.sessionLogger.saveEpisodePosition(this.sessionLogger.cueHash, this.sessionLogger.lastPositionMs).catch(() => {});
        }
        this.sessionLogger.destroy?.();
        this.sessionLogger = null;
      }
      if (this._netflixCollectedCues?.length > 0) {
        this._syncNetflixCollectedCues().catch(() => {});
      }
      this._netflixCollectedCues = [];
      this.episodeMeta = null;
      this.activeFilename = "";
      this.recentCues = [];
      this.syncEngine.setCues([]);
      this.renderer.renderCue(null);
      this.broadcastActiveCue(null);
    }

    _collectNetflixCue(cue) {
      if (!cue || !cue.text) return;
      const nowTime = typeof cue.startTime === "number" ? cue.startTime : (this.activeVideo?.currentTime || 0);
      this._finalizeLastNetflixCue(nowTime);
      const last = this._netflixCollectedCues[this._netflixCollectedCues.length - 1];
      if (last && last.text === cue.text && Math.abs((last.startTime || 0) - nowTime) < 0.5) {
        return;
      }
      this._netflixCollectedCues.push({
        i: this._netflixCollectedCues.length,
        s: nowTime,
        e: typeof cue.endTime === "number" && cue.endTime > nowTime ? cue.endTime : nowTime + 4.0,
        startTime: nowTime,
        endTime: typeof cue.endTime === "number" && cue.endTime > nowTime ? cue.endTime : nowTime + 4.0,
        text: cue.text
      });
      if (this._netflixCollectedCues.length % 10 === 0) {
        this._syncNetflixCollectedCues().catch(() => {});
      }
    }

    _finalizeLastNetflixCue(endSec = null) {
      if (!Array.isArray(this._netflixCollectedCues) || this._netflixCollectedCues.length === 0) return;
      const last = this._netflixCollectedCues[this._netflixCollectedCues.length - 1];
      const t = typeof endSec === "number" ? endSec : (this.activeVideo?.currentTime || 0);
      if (last && t > (last.startTime || 0) && t < (last.startTime || 0) + 15) {
        last.e = t;
        last.endTime = t;
      }
    }

    async _syncNetflixCollectedCues() {
      if (!Array.isArray(this._netflixCollectedCues) || this._netflixCollectedCues.length === 0) return;
      if (!this.episodeMeta) {
        await this.resolveEpisodeMetadata().catch(() => {});
      }
      const cuesSnapshot = this._netflixCollectedCues.map((c, idx) => ({ ...c, i: idx }));
      if (this.hud && typeof this.hud._ingestAndSyncSubtitles === "function") {
        await this.hud._ingestAndSyncSubtitles(cuesSnapshot, "Netflix Subtitles (Live)", "embedded", true).catch(() => {});
      }
    }

    async resolveEpisodeMetadata(titleOverride = "") {
      let rawTitle = (titleOverride && typeof titleOverride === "string" ? titleOverride : "") || (typeof document !== "undefined" ? document.title : "") || "";
      let rawUrl = (typeof location !== "undefined" ? location.href : "") || "";
      let domEpisode = null;

      // On YouTube, prefer bridge-captured video title if document.title is generic or empty
      const bridgeYtTitle = this._ytBridgeTitle || this.ytAdapter?.currentVideoTitle || "";
      if (bridgeYtTitle && (!rawTitle || /^(?:YouTube|Watch)$/i.test(rawTitle.trim()))) {
        rawTitle = bridgeYtTitle;
      }

      // If in iframe, always prefer top-level tab URL/title + domEpisode from background
      if (typeof window !== "undefined" && window.self !== window.top) {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          try {
            const tabInfo = await chrome.runtime.sendMessage({ type: "GET_TAB_INFO" });
            if (tabInfo && tabInfo.ok) {
              if (tabInfo.title) rawTitle = tabInfo.title;
              if (tabInfo.url) rawUrl = tabInfo.url;
              if (typeof tabInfo.domEpisode === "number") domEpisode = tabInfo.domEpisode;
            }
          } catch (_) { }
        }
      }

      // On Netflix, YouTube, or generic player pages, check for in-page title elements if document.title is generic
      if (typeof document !== "undefined" && (!rawTitle || /^(?:Netflix|YouTube|Player|Video|Watch)$/i.test(rawTitle.trim()))) {
        const titleEl = document.querySelector?.('[data-uia="video-title"], ytd-watch-metadata h1 yt-formatted-string, #title h1 yt-formatted-string, #above-the-fold #title h1, .video-title, h1.title, .ellipsize-text');
        if (titleEl && titleEl.textContent && titleEl.textContent.trim()) {
          rawTitle = titleEl.textContent.trim();
        }
      }

      const titleParser = (typeof TitleParser !== "undefined")
        ? TitleParser
        : (typeof window !== "undefined" && window.TitleParser ? window.TitleParser : null);

      let cleanSeries = "";
      let epNum = null;
      let epKey = "generic/unknown/unknown";
      let provider = "generic";

      if (titleParser) {
        const cleaned = titleParser.cleanAnimeTitle(rawTitle, rawUrl);
        cleanSeries = cleaned.title || "";
        epNum = cleaned.episode ?? domEpisode;
        const parsedKey = titleParser.parseEpisodeKey(rawUrl, rawTitle);
        epKey = typeof parsedKey === "string" ? parsedKey : (parsedKey?.episodeKey || "generic/unknown/unknown");
        if (typeof epKey === "string") {
          provider = epKey.split("/")[0] || "generic";
        }
      } else if (domEpisode !== null) {
        epNum = domEpisode;
      }

      const isGenericLabel = (str) => !str || /^(?:Netflix\s+Subtitles(?:\s*\(Live\))?|YouTube\s+CC(?:\s*\([^)]*\))?|Embedded\s+Subtitles|No\s+subtitles(?:\s+loaded)?|subtitles|Anime|Player|Video|Watch|generic)$/i.test(String(str).trim());

      let isGenericIdentity = false;
      if (!cleanSeries || isGenericLabel(cleanSeries)) {
        const fallback = rawTitle.replace(/\s*[-|–—]\s*(?:Episode|Ep\.?|\d+).*$/i, "").trim();
        if (fallback && !isGenericLabel(fallback)) {
          cleanSeries = fallback;
        } else {
          // Check if URL contains show slug
          const urlSlug = (rawUrl.match(/(?:watch|series|anime|title)\/([^\/?#]+)/i)?.[1] || "").replace(/[-_]+/g, " ").trim();
          if (urlSlug && !/^\d+$/.test(urlSlug) && !isGenericLabel(urlSlug)) {
            cleanSeries = urlSlug.replace(/\b\w/g, c => c.toUpperCase());
          } else {
            isGenericIdentity = true;
            cleanSeries = provider === "netflix" ? "Netflix Series" : (provider === "youtube" ? "YouTube Video" : "Anime");
          }
        }
      }

      // Generate stable, clean cueHash
      const safeSeries = cleanSeries.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "series";
      const epPart = epNum !== null && epNum !== undefined ? `ep${epNum}` : "ep1";
      let episodeHash = `${safeSeries}_${epPart}`;
      if (isGenericIdentity) {
        const ytVid = (rawUrl.match(/[?&]v=([A-Za-z0-9_-]{11})/)?.[1]) || (rawUrl.match(/youtu\.be\/([A-Za-z0-9_-]{11})/)?.[1]) || "";
        if (ytVid) {
          episodeHash = `${provider || "youtube"}_${ytVid}`;
        } else {
          let uHash = 0;
          for (let i = 0; i < rawUrl.length; i++) uHash = ((uHash << 5) - uHash + rawUrl.charCodeAt(i)) | 0;
          episodeHash = `${provider || "generic"}_${Math.abs(uHash).toString(16)}_${epPart}`;
        }
      }

      const fullTitle = epNum !== null && epNum !== undefined
        ? `${cleanSeries} Episode ${epNum}`
        : (cleanSeries || rawTitle);

      this.episodeMeta = {
        site: provider || "generic",
        title: fullTitle,
        series: cleanSeries,
        episodeNumber: (epNum !== null && epNum !== undefined) ? epNum : 1,
        episodeKey: typeof epKey === "string" ? epKey : "generic/unknown/unknown",
        cueHash: episodeHash,
        mediaType: provider === "youtube" ? "youtube" : (provider === "netflix" ? "tv" : "anime"),
        sourceUrl: rawUrl || "",
        isGenericIdentity
      };

      return this.episodeMeta;
    }

    async initSessionLogger() {
      const meta = await this.resolveEpisodeMetadata();
      const loggerClass = (typeof AnimeSessionLogger !== "undefined")
        ? AnimeSessionLogger
        : (typeof window !== "undefined" && window.AnimeSessionLogger ? window.AnimeSessionLogger : null);

      if (!loggerClass) return null;

      if (!this.sessionLogger) {
        this.initSessionLoggerPending = true;
        this.sessionLogger = new loggerClass({
          backendUrl: "http://127.0.0.1:21828",
          site: meta?.site || "generic",
          title: meta?.title || "",
          series: meta?.series || "",
          episodeNumber: meta?.episodeNumber || 1,
          episodeKey: meta?.episodeKey || "",
          cueHash: meta?.cueHash || "",
          mediaType: meta?.mediaType || "anime",
          sourceUrl: meta?.sourceUrl || ""
        });
        if (meta?.cueHash && typeof this.sessionLogger.restoreEpisodeProgress === "function") {
          await this.sessionLogger.restoreEpisodeProgress(meta.cueHash).catch(() => {});
        }
      } else if (meta) {
        this.sessionLogger.setEpisodeInfo(meta);
      }

      if (this._pendingSubtitleSync && this.sessionLogger.wordsMined >= 1 && typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
        const pendingPayload = {
          ...this._pendingSubtitleSync,
          mined_words: Array.from(this.sessionLogger.minedWordsSet || [])
        };
        this._pendingSubtitleSync = null;
        chrome.runtime.sendMessage({
          type: "EPISODE_SYNC_SUBTITLES",
          payload: pendingPayload
        }).catch(() => {});
      }

      if (this.activeVideo && !this.activeVideo.paused && !this.activeVideo.ended) {
        this.sessionLogger.onPlay();
      }
      if (this.syncEngine?.currentCue) {
        this.sessionLogger.recordCueSeen(this.syncEngine.currentCue);
      }

      return this.sessionLogger;
    }

    handleVideoPlay() {
      if (this.sessionLogger) {
        this.sessionLogger.onPlay();
      } else {
        this.initSessionLogger().then((logger) => {
          logger?.onPlay();
        }).catch(() => { });
      }
      try {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          chrome.runtime.sendMessage({
            type: "VIDEO_PLAY",
            currentTime: this.activeVideo?.currentTime || 0,
            meta: this.episodeMeta
          }).catch(() => { });
        }
      } catch (_) { }
    }

    handleVideoPause() {
      if (this._netflixCollectedCues?.length > 0) {
        this._syncNetflixCollectedCues().catch(() => {});
      }
      if (this.sessionLogger) {
        this.sessionLogger.onPause();
      }
      try {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          chrome.runtime.sendMessage({
            type: "VIDEO_PAUSE",
            currentTime: this.activeVideo?.currentTime || 0,
            meta: this.episodeMeta
          }).catch(() => { });
        }
      } catch (_) { }
    }

    handleVideoTimeUpdate() {
      if (!this.activeVideo) return;
      if (this.sessionLogger) {
        this.sessionLogger.onTimeUpdate(this.activeVideo.currentTime);
      }
    }

    handleVideoEnded() {
      if (this._netflixCollectedCues?.length > 0) {
        this._syncNetflixCollectedCues().catch(() => {});
      }
      if (this.sessionLogger) {
        this.sessionLogger.onEnded();
      }
      try {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          chrome.runtime.sendMessage({
            type: "VIDEO_ENDED",
            currentTime: this.activeVideo?.currentTime || 0,
            meta: this.episodeMeta
          }).catch(() => { });
        }
      } catch (_) { }
    }

    onVideoDetected(video) {
      if (this.activeVideo && this.activeVideo !== video) {
        this.activeVideo.removeEventListener?.("play", this._boundVideoPlay);
        this.activeVideo.removeEventListener?.("pause", this._boundVideoPause);
        this.activeVideo.removeEventListener?.("timeupdate", this._boundVideoTimeUpdate);
        this.activeVideo.removeEventListener?.("ended", this._boundVideoEnded);
      }
      this.activeVideo = video;
      this.autoPauseController.attachVideo(video);
      if (this.netflixAdapter && typeof this.netflixAdapter.setVideo === "function") {
        this.netflixAdapter.setVideo(video);
      }
      if (video) {
        if (!video.__kiroku_patched_fs && !window.__KIROKU_FS_HOOK_INITIALIZED__) {
          video.__kiroku_patched_fs = true;
          const selector = ".jwplayer, #player, .video-js, [class*='player'], .art-video-player, #megacloud-player, .html5-video-player, .watch-video, .player-container, [id*='player']";
          const origReqFs = video.requestFullscreen || video.webkitRequestFullscreen;
          if (origReqFs) {
            const patchedReqFs = function (options) {
              const container = (this.closest && this.closest(selector)) || this.parentElement;
              if (container && container !== this && typeof container.requestFullscreen === "function") {
                return container.requestFullscreen(options);
              }
              return origReqFs.call(this, options);
            };
            if (video.requestFullscreen) video.requestFullscreen = patchedReqFs;
            if (video.webkitRequestFullscreen) video.webkitRequestFullscreen = patchedReqFs;
          }
        }
        console.log("[AnkiMiner Video POC] Primary video detected:", video);
        try {
          video.addEventListener("play", this._boundVideoPlay);
          video.addEventListener("pause", this._boundVideoPause);
          video.addEventListener("timeupdate", this._boundVideoTimeUpdate);
          video.addEventListener("ended", this._boundVideoEnded);
          this.initSessionLogger().catch(() => { });
        } catch (_) { }
        try {
          const trackReport = inspectNativeTextTracks(video);
          console.log("[AnkiMiner Video POC] Native TextTracks report:", trackReport);
        } catch { }
        this.renderer.mount(video);
        if (typeof getHudHostForVideo === "function") {
          this.hudHost = getHudHostForVideo(video);
          if (this.hudHost) {
            const resolvedAdapter = typeof defaultPlayerRegistry !== "undefined"
              ? defaultPlayerRegistry.resolve(video)
              : (typeof PlayerAdapter !== "undefined" ? new PlayerAdapter(video) : null);
            if (typeof this.hudHost.setAdapter === "function") {
              this.hudHost.setAdapter(resolvedAdapter);
            }
            if (typeof this.hudHost.setCues === "function" && this.syncEngine?.cues) {
              this.hudHost.setCues(this.syncEngine.cues);
            }
            if (typeof this.hudHost.setOffsetMs === "function") {
              this.hudHost.setOffsetMs(this.syncEngine?.offsetMs || 0);
            }
            if (typeof this.hudHost.setEpisodeKey === "function") {
              this.hudHost.setEpisodeKey(this.episodeMeta?.episodeKey || (typeof location !== "undefined" ? location.href : ""));
            }
          }
          if (this.hudHost && !this.hudPopup && typeof HudPopup === "function") {
            this.hudPopup = new HudPopup(this.hudHost);
          }
          if (this.hudHost && !this.hudSentence && typeof HudSentence === "function") {
            this.hudSentence = new HudSentence(this.hudHost, typeof defaultHudState !== "undefined" ? defaultHudState : null);
            if (this.syncEngine?.cues && typeof this.hudSentence.setCues === "function") {
              this.hudSentence.setCues(this.syncEngine.cues);
            }
          }
        }
        if (this.hud) {
          this.hud.attach(video);
        }
        this.autoPauseController.attachOverlay(this.renderer.subtitleEl);
        this.syncEngine.attach(video);

        // Auto-select previously cached subtitle file or embedded Japanese text tracks
        if (this.syncEngine.cues.length > 0) {
          this.setSubtitlesDisplay(true);
        } else {
          try {
            if (typeof chrome !== "undefined" && chrome.storage?.local) {
              const pageKey = (typeof location !== "undefined" && location.origin && location.pathname)
                ? (location.origin + location.pathname + (location.search || ""))
                : "";
              const urlKeyRaw = pageKey ? `kiroku_sub_url_${pageKey}` : null;
              const urlKeyEnc = pageKey ? `kiroku_sub_url_${encodeURIComponent(pageKey)}` : null;
              const keys = ["active_subtitle_cues", "active_subtitle_filename", "active_subtitle_episode_key"];
              if (urlKeyRaw) keys.push(urlKeyRaw);
              if (urlKeyEnc) keys.push(urlKeyEnc);
              chrome.storage.local.get(keys, (res) => {
                let cached = (urlKeyEnc && res?.[urlKeyEnc]) || (urlKeyRaw && res?.[urlKeyRaw]) || null;
                if (!cached && Array.isArray(res?.active_subtitle_cues) && res.active_subtitle_cues.length > 0) {
                  const savedEpKey = String(res?.active_subtitle_episode_key || "");
                  const parser = typeof TitleParser !== "undefined" ? TitleParser : (globalThis.TitleParser || null);
                  let currentEpKey = String(this.episodeMeta?.episodeKey || "");
                  if (!currentEpKey && parser?.parseEpisodeKey && typeof location !== "undefined") {
                    const parsed = parser.parseEpisodeKey(location.href, document.title || "");
                    currentEpKey = typeof parsed === "string" ? parsed : (parsed?.episodeKey || "");
                  }
                  if (savedEpKey && currentEpKey && savedEpKey === currentEpKey) {
                    cached = { cues: res.active_subtitle_cues, filename: res.active_subtitle_filename };
                  }
                }
                if (cached && Array.isArray(cached.cues) && cached.cues.length > 0) {
                  this.handleCuesLoaded(cached.cues, cached.filename || "subtitles");
                  this.setSubtitlesDisplay(true);
                  if (this.hud) {
                    this.hud.setSubStatus({
                      source: "file",
                      name: cached.filename || "subtitles",
                      count: cached.cues.length,
                      offsetMs: cached.offsetMs || 0
                    });
                  }
                }
              });
            }
          } catch (_) { }

          const best = findBestJapaneseTrack(video);
          if (best) {
            const cues = extractCuesFromTextTrack(best);
            if (cues.length > 0) {
              this.handleCuesLoaded(cues, best.label || "Japanese (Embedded)");
              this.setSubtitlesDisplay(true);
              if (this.hud) {
                this.hud.setSubStatus({
                  source: "embedded",
                  name: best.label || "Japanese (Embedded)",
                  count: cues.length,
                  offsetMs: 0
                });
              }

            }
          }
        }
      } else {
        console.log("[AnkiMiner Video POC] No active video present.");
        if (this.hud) {
          this.hud.detach();
        }
        this.autoPauseController.detachOverlay();
        this.autoPauseController.detachVideo();
        this.syncEngine.detach();
        this.renderer.unmount();
      }
    }

    destroy() {
      if (this.activeVideo) {
        this.activeVideo.removeEventListener?.("play", this._boundVideoPlay);
        this.activeVideo.removeEventListener?.("pause", this._boundVideoPause);
        this.activeVideo.removeEventListener?.("timeupdate", this._boundVideoTimeUpdate);
        this.activeVideo.removeEventListener?.("ended", this._boundVideoEnded);
      }
      if (this.sessionLogger) {
        this.sessionLogger.destroy();
        this.sessionLogger = null;
      }
      if (this.hotkeyController) {
        this.hotkeyController.detach();
      }
      if (this.autoPauseController) {
        this.autoPauseController.detachOverlay();
        this.autoPauseController.detachVideo();
      }
      if (this.ytAdapter && typeof this.ytAdapter.destroy === "function") {
        this.ytAdapter.destroy();
        this.ytAdapter = null;
      }
      if (this.netflixAdapter && typeof this.netflixAdapter.destroy === "function") {
        this.netflixAdapter.destroy();
        this.netflixAdapter = null;
      }
      this.detector.stop();
      this.syncEngine.detach();
      this.renderer.unmount();
      if (this.animeHud && typeof this.animeHud.detach === "function") {
        this.animeHud.detach();
      }
      if (this.hudHost && typeof this.hudHost.destroy === "function") {
        this.hudHost.destroy();
      }
      if (this._boundMessageHandler && typeof chrome !== "undefined" && chrome.runtime?.onMessage?.removeListener) {
        chrome.runtime.onMessage.removeListener(this._boundMessageHandler);
      }
      if (this._boundWordMined && typeof window !== "undefined") {
        window.removeEventListener("kiroku:word-mined", this._boundWordMined);
        this._wordMinedListenerBound = false;
      }
      this.recentCues = [];
      this.activeVideo = null;
    }
  }

  // Instantiate and expose for testability/debugging
  const pocInstance = new VideoMiningPOC();
  pocInstance.init();

  const pocExport = {
    instance: pocInstance,
    VideoMiningPOC,
    VideoDetector,
    SubtitleSynchronizer,
    SubtitleOverlayRenderer,
    SubtitleHotkeyController,
    SubtitleAutoPauseController,
    ImageCropper: typeof ImageCropper !== "undefined" ? ImageCropper : (typeof window !== "undefined" ? window.ImageCropper : null),
    isEditableTarget,
    isNetflixPlatform,
    inspectNativeTextTracks
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = pocExport;
  }

  window.__KIROKU_VIDEO_POC__ = pocExport;
  window.__ANKIMINER_VIDEO_POC__ = pocExport;
  window.__kirokuVideoMiningPoc = pocInstance;
  window.__kirokuVideo = {
    getVideo: () => pocInstance.activeVideo || null,
    getInstance: () => pocInstance
  };
})();
