/**
 * Kiroku Note - Anime Title and Episode Parser (Slice A7)
 * 
 * Accurately extracts canonical anime show title, episode number, and optional episode subtitle
 * from messy web page titles, streaming platform headers, filenames, and URLs.
 */

(() => {
  function parseKanjiNumber(str) {
    if (!str || typeof str !== "string") return null;
    const kanjiMap = { '〇': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10, '百': 100 };
    let total = 0;
    let current = 0;
    for (let i = 0; i < str.length; i++) {
      const val = kanjiMap[str[i]];
      if (val === undefined) return null;
      if (val === 10 || val === 100) {
        if (current === 0) current = 1;
        total += current * val;
        current = 0;
      } else {
        current = val;
      }
    }
    return total + current;
  }

  function extractHiAnimeDomEpisode(doc) {
    const targetDoc = doc || (typeof document !== "undefined" ? document : null);
    if (!targetDoc || typeof targetDoc.querySelector !== "function") return null;
    try {
      const activeEp = targetDoc.querySelector(".ssl-item.ep-item.active, .ep-item.active, a.ep-item.active");
      if (!activeEp) return null;
      const dataNum = activeEp.getAttribute?.("data-number");
      if (dataNum && /^\d+$/.test(dataNum.trim())) {
        return parseInt(dataNum.trim(), 10);
      }
      const orderEl = activeEp.querySelector?.(".ssli-order");
      const orderText = (orderEl?.textContent || activeEp.textContent || "").trim();
      const m = orderText.match(/^(\d+)/);
      if (m) return parseInt(m[1], 10);
    } catch (_) {}
    return null;
  }

  function cleanAnimeTitle(rawTitle, url = "", doc = null) {
    if (!rawTitle || typeof rawTitle !== "string") return { title: "", episode: null, episodeTitle: "" };

    let text = rawTitle.trim();
    if (typeof text.normalize === "function") {
      text = text.normalize("NFKC").trim();
    }

    // Guard against synthetic/generic subtitle filenames and source labels
    const isSyntheticLabel = /^(?:Netflix\s+Subtitles(?:\s*\(Live\))?|YouTube\s+CC(?:\s*\([^)]*\))?|Embedded\s+(?:Subtitles|Tracks)|No\s+subtitles(?:\s+loaded)?|subtitles|none)$/i.test(text);
    if (isSyntheticLabel) {
      return { title: "", episode: null, episodeTitle: "" };
    }

    const isSiteOnly = /^(?:Crunchyroll|Bilibili|Netflix|HiAnime|YouTube|HiAnime\.to|Aniwatch|Gogoanime|9anime|KickAssAnime|YouTube\s+Video)$/i.test(text);
    if (isSiteOnly) {
      return { title: "", episode: null, episodeTitle: "" };
    }

    // Strip file extensions (.ass, .srt, .vtt, .sub, .mkv, .mp4, etc.)
    text = text.replace(/\.(?:ass|srt|vtt|sub|mkv|mp4|webm|avi)$/i, "");

    // Strip synthetic Kiroku / subtitle track prefixes
    text = text.replace(/^kiroku[\s_]*(?:titles?|subtitles?)[_\s-]*/i, "");

    // Strip subtitle timing / retimed / sync tags
    text = text.replace(/\s*\[(?:retimed|re-timed|synced|sync|resync)\]/gi, "");
    text = text.replace(/\s*\((?:retimed|re-timed|synced|sync|resync)\)/gi, "");

    // Strip leading YouTube notification count like "(2) Video Title - YouTube"
    text = text.replace(/^\(\d+\)\s+(?=.+)/, "");

    // 1. Strip common streaming site wrappers and prefixes/suffixes
    // Prefix patterns like "Watch Attack on Titan..."
    text = text.replace(/^Watch\s+/i, "");
    // Official video tags: 【公式】, 【予告】, 【PV】, 【本編】, etc.
    text = text.replace(/【(?:公式|PV|予告|本編)】\s*/g, "");
    // Strip leading generic "アニメ" prefix if followed by title
    text = text.replace(/^アニメ\s*/i, "");
    // Unwrap leading Japanese title brackets: 『タイトル』 or 「タイトル」
    text = text.replace(/^[『「]([^』」]+)[』」]\s*/, "$1 ");
    // Site name prefixes
    text = text.replace(/^(?:Crunchyroll|Bilibili|Netflix|HiAnime|Zoro|Aniwatch|Gogoanime|9anime|KickAssAnime)\s*[-|–—:]\s*/i, "");
    // Release groups: [SubsPlease], [Erai-raws], [HorribleSubs], [Judas], etc.
    text = text.replace(/^\[[^\]]+\]\s*/g, "");

    // Suffix site watermarks and quality tags
    text = text.replace(/\s*(?:online\s+)?(?:Free\s+)?on\s+(?:HiAnime|HiAnime\.to|Crunchyroll|Bilibili|Zoro|Gogoanime|9anime).*$/i, "");
    text = text.replace(/\s*[-|–—:]\s*(?:Watch\s+on\s+)?(?:Crunchyroll|Bilibili|Netflix|HiAnime|YouTube).*$/i, "");
    text = text.replace(/\s*\|\s*.*$/, ""); // trailing pipes like "| Crunchyroll"
    text = text.replace(/\s*[\(\[]?\s*(?:English\s+Sub(?:\/Dub)?|English\s+Dub|Eng\s+Sub|Sub\/Dub|Dual\s+Audio|Dub|Sub)\s*[\)\]]?/gi, "");
    text = text.replace(/\s*(?:online\s+free|watch\s+online|free\s+online|online)(?:\s*[-|–—:]|\s*$)/gi, "");
    text = text.replace(/\s*\[(?:1080p|720p|480p|Web-DL|WEBRip|Bluray|BD|Netflix|Crunchyroll)[^\]]*\]/gi, "");
    text = text.replace(/\s*\((?:1080p|720p|480p|Web-DL|WEBRip|Bluray|BD|TV)\)/gi, "");
    text = text.replace(/\s*\[[0-9a-fA-F]{8}\]/g, ""); // CRC32 hashes like [ABCD1234]

    let episode = null;
    let episodeTitle = "";

    // 2. Identify episode patterns
    // Pattern A: Japanese episode notation: "第11話", "第51話「タイトル」" or kanji "第十二話"
    const jpEpMatch = text.match(/\s*(?:[-–—:]\s*)?第\s*(\d{1,4}|[一二三四五六七八九十百]+)\s*[話回](?:\s*[「『](.*?)[」』]|\s*[-–—:]\s*(.*))?/);
    if (jpEpMatch) {
      const numStr = jpEpMatch[1];
      if (/^\d+$/.test(numStr)) {
        episode = parseInt(numStr, 10);
      } else {
        episode = parseKanjiNumber(numStr);
      }
      episodeTitle = (jpEpMatch[2] || jpEpMatch[3] || "").trim();
      text = text.substring(0, jpEpMatch.index).trim();
    } else {
      // Pattern B: Hash notation: "#12", "#05"
      const hashEpMatch = text.match(/\s*(?:[-–—:]\s*)?#\s*(\d{1,4})(?:\s*[-–—:]\s*(.*))?$/);
      if (hashEpMatch) {
        episode = parseInt(hashEpMatch[1], 10);
        if (hashEpMatch[2]) episodeTitle = hashEpMatch[2].trim();
        text = text.substring(0, hashEpMatch.index).trim();
      } else {
        // Pattern C: "Episode 1085", "Ep. 2", "Ep 11", "E05", "E2", "S02E05", "S2E5"
        const epWordMatch = text.match(/(?:\b(?:Episode|Ep\.?)|(?:^|[\s\-_]|S\d+)E)\s*(\d+)(?:\s*[-–—:]\s*(.*))?$/i);
        if (epWordMatch) {
          episode = parseInt(epWordMatch[1], 10);
          if (epWordMatch[2]) {
            episodeTitle = epWordMatch[2].trim();
          }
          const sMatch = text.match(/\bS0*([2-9]|\d{2,})E\s*\d+/i);
          const seasonNum = sMatch ? parseInt(sMatch[1], 10) : null;
          text = text.substring(0, epWordMatch.index).trim();
          if (seasonNum && !/(?:\bSeason\b)/i.test(text)) {
            text = `${text} Season ${seasonNum}`;
          }
        } else {
          // Pattern D: "Show Name - 03" or "Show Name - 138" (guard against 4-digit years like 2024)
          const dashNumMatch = text.match(/\s*[-–—]\s*(\d{1,4})(?:\s*\(\d+\))?(?:\s*[-–—:]\s*(.*))?$/);
          const dashParsedNum = dashNumMatch ? parseInt(dashNumMatch[1], 10) : null;
          const isLikelyYear = dashParsedNum !== null && dashParsedNum >= 1900 && dashParsedNum <= 2099;
          if (dashNumMatch && !isLikelyYear) {
            episode = dashParsedNum;
            if (dashNumMatch[2]) {
              episodeTitle = dashNumMatch[2].trim();
            }
            text = text.substring(0, dashNumMatch.index).trim();
          } else {
            // Pattern E: Trailing episode number without dash e.g. "けいおん! 01"
            // Guard against season/part/cour/vol/movie numbers like "K-ON! Season 2" and 4-digit years like "2024"
            const spaceNumMatch = text.match(/\s+(\d{1,4})$/);
            const spaceParsedNum = spaceNumMatch ? parseInt(spaceNumMatch[1], 10) : null;
            const isSpaceYear = spaceParsedNum !== null && spaceParsedNum >= 1900 && spaceParsedNum <= 2099;
            const isSeasonOrPart = /\b(?:Season|Part|Cour|Vol\.?|Volume|Movie|Film|OVA|OAD|Special)\s+\d{1,4}$/i.test(text);
            if (spaceNumMatch && !isSeasonOrPart && !isSpaceYear) {
              episode = spaceParsedNum;
              text = text.substring(0, spaceNumMatch.index).trim();
            } else if (url && typeof url === "string") {
              // Pattern F: URL fallback if episode wasn't found in title.
              // On HiAnime, ?ep=<id> is an internal database ID (e.g. ?ep=52268), not the episode number.
              const isHiAnimeUrl = /(?:^|\/\/|\.)hianime\./i.test(url);
              const urlEpMatch = (!isHiAnimeUrl && url.match(/[?&/](?:ep|episode|e)[=/-]?(\d+)(?:[&/?#]|$)/i)) ||
                                 url.match(/\/episode-(\d+)/i) ||
                                 url.match(/-ep-(\d+)/i);
              if (urlEpMatch) {
                episode = parseInt(urlEpMatch[1], 10);
              } else if (isHiAnimeUrl) {
                episode = extractHiAnimeDomEpisode(doc);
              }
            }
          }
        }
      }
    }

    // Clean up residual dashes/colons/commas on show title
    text = text.replace(/\s*[-–—:,]\s*$/, "").trim();

    return {
      title: text,
      episode: typeof episode === "number" && !isNaN(episode) ? episode : null,
      episodeTitle: episodeTitle || ""
    };
  }

  function hashTitleKey(site, title) {
    const cleanSite = (site || "unknown").toLowerCase().replace(/[^a-z0-9]/g, "");
    const cleanShow = (title || "unknown").toLowerCase().trim();
    let h = 0x811c9dc5;
    for (let i = 0; i < cleanShow.length; i++) {
      h = (h ^ cleanShow.charCodeAt(i)) * 0x01000193;
      h = h >>> 0;
    }
    const hashStr = h.toString(16).padStart(8, "0");
    return `kiroku.sub_choice.${cleanSite}.${hashStr}`;
  }

  function slugify(text) {
    if (!text || typeof text !== "string") return "";
    return text
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "") // strip diacritics
      .replace(/['"’‘`]/g, "") // strip apostrophes and quotes
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "");
  }

  /**
   * Episode identity contract (Section B):
   * Format: {providerSlug}/{seriesId}/{episodeId}
   * providerSlug: crunchyroll | netflix | youtube | hidive | amazon | hianime | bilibili | generic
   */
  function parseEpisodeKey(url = "", titleText = "") {
    const rawUrl = url && typeof url === "object" && typeof url.toString === "function"
      ? url.toString().trim()
      : (typeof url === "string" ? url.trim() : "");
    const rawTitle = typeof titleText === "string" ? titleText.trim() : "";

    let providerSlug = "generic";
    let seriesId = "";
    let episodeId = "";

    let parsedUrl = null;
    try {
      if (rawUrl) {
        parsedUrl = new URL(rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`);
      }
    } catch (_) {
      parsedUrl = null;
    }

    const host = (parsedUrl?.hostname || "").toLowerCase();
    const pathname = parsedUrl?.pathname || "";
    const searchParams = parsedUrl?.searchParams;

    // 1. Identify provider
    if (host.includes("crunchyroll.com")) {
      providerSlug = "crunchyroll";
    } else if (host.includes("netflix.com")) {
      providerSlug = "netflix";
    } else if (host.includes("youtube.com") || host.includes("youtu.be")) {
      providerSlug = "youtube";
    } else if (host.includes("hidive.com")) {
      providerSlug = "hidive";
    } else if (host.includes("amazon.") || host.includes("primevideo.com")) {
      providerSlug = "amazon";
    } else if (host.includes("hianime.")) {
      providerSlug = "hianime";
    } else if (host.includes("bilibili.")) {
      providerSlug = "bilibili";
    } else {
      providerSlug = "generic";
    }

    // 2. Provider-specific extraction
    if (providerSlug === "crunchyroll") {
      // crunchyroll.com/watch/{episodeId}/{title-slug} or /series/{seriesId}/...
      const watchMatch = pathname.match(/\/watch\/([a-zA-Z0-9]+)(?:\/([^\/?#]+))?/i);
      const seriesMatch = pathname.match(/\/series\/([a-zA-Z0-9]+)(?:\/([^\/?#]+))?/i);
      if (watchMatch) {
        episodeId = watchMatch[1];
        if (watchMatch[2]) {
          seriesId = slugify(watchMatch[2]);
        }
      } else if (seriesMatch) {
        seriesId = seriesMatch[2] ? slugify(seriesMatch[2]) : seriesMatch[1];
      }
    } else if (providerSlug === "netflix") {
      // netflix.com/watch/{episodeId}?trackId=...
      const netflixMatch = pathname.match(/\/watch\/(\d+)/i);
      if (netflixMatch) {
        episodeId = netflixMatch[1];
      }
      const titleMatch = pathname.match(/\/title\/(\d+)/i);
      if (titleMatch) {
        seriesId = titleMatch[1];
      }
    } else if (providerSlug === "youtube") {
      // youtube.com/watch?v={id} or youtu.be/{id} or /shorts/{id} or /embed/{id}
      let v = searchParams?.get("v");
      if (!v && host.includes("youtu.be")) {
        v = pathname.replace(/^\/+/, "").split("/")[0];
      }
      if (!v) {
        const specialMatch = pathname.match(/\/(?:shorts|embed|live|v)\/([a-zA-Z0-9_-]+)/i);
        if (specialMatch) {
          v = specialMatch[1];
        }
      }
      if (v) {
        seriesId = v;
        episodeId = "unknown";
      }
    } else if (providerSlug === "hidive") {
      // hidive.com/stream/{series-name}/s{season}e{episode} or /stream/{series-id}/{ep-id}
      const streamMatch = pathname.match(/\/stream\/([^\/?#]+)\/([^\/?#]+)/i);
      if (streamMatch) {
        seriesId = slugify(streamMatch[1]);
        episodeId = slugify(streamMatch[2]);
      }
    } else if (providerSlug === "amazon") {
      // primevideo.com/detail/{titleId} or /gp/video/detail/{titleId}
      const amzMatch = pathname.match(/\/(?:gp\/video\/detail|detail)\/([a-zA-Z0-9]+)/i);
      if (amzMatch) {
        seriesId = amzMatch[1];
      }
    } else if (providerSlug === "hianime") {
      const watchMatch = pathname.match(/\/watch\/([^\/?#]+)/i);
      if (watchMatch) {
        seriesId = slugify(watchMatch[1]);
        const epParam = searchParams?.get("ep");
        if (epParam) {
          episodeId = `ep${parseInt(epParam, 10)}`;
        }
      }
    } else if (providerSlug === "bilibili") {
      const biliMatch = pathname.match(/\/(?:play|video)\/([^\/?#]+)(?:\/([^\/?#]+))?/i);
      if (biliMatch) {
        seriesId = slugify(biliMatch[1]);
        if (biliMatch[2]) {
          episodeId = slugify(biliMatch[2]);
        }
      }
    }

    // Fallbacks using cleanAnimeTitle
    const cleaned = cleanAnimeTitle(rawTitle, rawUrl);
    if (!seriesId && cleaned.title) {
      seriesId = slugify(cleaned.title);
    }

    if (!episodeId) {
      if (typeof cleaned.episode === "number" && !isNaN(cleaned.episode)) {
        episodeId = `ep${cleaned.episode}`;
      } else {
        // Try to match s1e3 or ep12 in URL if any
        const epUrlMatch = pathname.match(/(?:s(\d+)e(\d+)|(?:ep|episode)[-_]?(\d+))/i);
        if (epUrlMatch) {
          if (epUrlMatch[1] && epUrlMatch[2]) {
            episodeId = `s${parseInt(epUrlMatch[1], 10)}e${parseInt(epUrlMatch[2], 10)}`;
          } else if (epUrlMatch[3]) {
            episodeId = `ep${parseInt(epUrlMatch[3], 10)}`;
          }
        }
      }
    }

    // Final fallback checks per contract
    if (!seriesId) seriesId = "unknown";
    if (!episodeId) episodeId = "unknown";

    if (seriesId === "unknown" && episodeId === "unknown" && providerSlug === "generic") {
      console.warn?.("[TitleParser] Could not compute episodeKey, falling back to generic/unknown/unknown");
      return "generic/unknown/unknown";
    }

    return `${providerSlug}/${seriesId}/${episodeId}`;
  }

  const TitleParser = {
    cleanAnimeTitle,
    parseAnimeTitleAndEpisode: cleanAnimeTitle,
    extractHiAnimeDomEpisode,
    hashTitleKey,
    parseEpisodeKey,
    slugify
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = TitleParser;
  }
  if (typeof globalThis !== "undefined") {
    globalThis.TitleParser = TitleParser;
  }
})();
