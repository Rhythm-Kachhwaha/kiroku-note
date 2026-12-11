const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const TitleParser = require("../lib/title-parser.js");
const { YouTubeAdapter } = require("../content/adapters/youtube-adapter.js");

test("TitleParser strips YouTube notification count and avoids treating 4-digit years as episode numbers", () => {
  const notif = TitleParser.cleanAnimeTitle("(3) 日本語の森 N3 文法 - YouTube", "https://www.youtube.com/watch?v=abc12345678");
  assert.equal(notif.title, "日本語の森 N3 文法");
  assert.equal(notif.episode, null);

  const yearTitle = TitleParser.cleanAnimeTitle("Japanese Listening Practice - 2024 - YouTube", "https://www.youtube.com/watch?v=abc12345678");
  assert.equal(yearTitle.episode, null);
  assert.ok(yearTitle.title.includes("2024"));
});

test("YouTubeAdapter captures bridge title and fires onVideoChanged on SPA navigation", async () => {
  const origWin = global.window;
  const origLoc = global.location;
  const origFetch = global.fetch;

  const listeners = {};
  global.location = { hostname: "www.youtube.com", href: "https://www.youtube.com/watch?v=vid11111111", origin: "https://www.youtube.com" };
  global.window = {
    location: global.location,
    addEventListener: (ev, fn) => { listeners[ev] = fn; },
    removeEventListener: () => {},
    postMessage: () => {}
  };
  global.SubtitleParser = {
    parseSRV3: () => [{ startTime: 1, endTime: 3, text: "こんにちは" }],
    parseSubtitles: () => [{ startTime: 1, endTime: 3, text: "こんにちは" }]
  };
  global.fetch = async () => ({
    ok: true,
    text: async () => "<timedtext><body><p t='1000' d='2000'>こんにちは</p></body></timedtext>"
  });

  const videoChanges = [];
  const loaded = [];
  const adapter = new YouTubeAdapter({
    onVideoChanged: (info) => videoChanges.push(info),
    onCuesLoaded: (cues, track, ytInfo) => loaded.push({ cues, track, ytInfo })
  });

  await adapter.handleBridgeMessage({
    source: global.window,
    origin: "https://www.youtube.com",
    data: {
      source: "ANKIMINER_YT_MAIN",
      type: "YT_CAPTION_TRACKS",
      videoId: "vid11111111",
      title: "Real YouTube Video Title",
      tracks: [{ languageCode: "ja", name: "Japanese", baseUrl: "https://www.youtube.com/api/timedtext?v=vid11111111" }]
    }
  });

  assert.equal(adapter.currentVideoTitle, "Real YouTube Video Title");
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].ytInfo.title, "Real YouTube Video Title");
  assert.equal(loaded[0].ytInfo.videoId, "vid11111111");

  await adapter.handleBridgeMessage({
    source: global.window,
    origin: "https://www.youtube.com",
    data: {
      source: "ANKIMINER_YT_MAIN",
      type: "YT_CAPTION_TRACKS",
      videoId: "vid22222222",
      title: "Second Video Title",
      tracks: [{ languageCode: "ja", name: "Japanese", baseUrl: "https://www.youtube.com/api/timedtext?v=vid22222222" }]
    }
  });

  assert.equal(videoChanges.length, 1);
  assert.equal(videoChanges[0].videoId, "vid22222222");
  assert.equal(videoChanges[0].title, "Second Video Title");

  global.window = origWin;
  global.location = origLoc;
  global.fetch = origFetch;
  delete global.SubtitleParser;
});

test("anime-hud.js syncs EPISODE_SYNC_SUBTITLES immediately even when wordsMined is 0", () => {
  const hudSrc = fs.readFileSync(path.join(__dirname, "../content/anime-hud.js"), "utf8");
  const idx = hudSrc.indexOf("async _ingestAndSyncSubtitles(");
  assert.ok(idx !== -1);
  const block = hudSrc.slice(idx, idx + 6500);
  assert.ok(block.includes('type: "EPISODE_SYNC_SUBTITLES"'), "Must send EPISODE_SYNC_SUBTITLES");
  assert.ok(!block.includes("if (minedCount >= 1)"), "Must NOT gate EPISODE_SYNC_SUBTITLES on minedCount >= 1");
});

test("jimaku.js loadJimakuFile sends valid EpisodeSyncRequest with hash and s/e timestamps", () => {
  const jimakuSrc = fs.readFileSync(path.join(__dirname, "../sidepanel/modules/jimaku.js"), "utf8");
  const idx = jimakuSrc.indexOf("async function loadJimakuFile(");
  assert.ok(idx !== -1);
  const block = jimakuSrc.slice(idx, idx + 5000);
  assert.ok(block.includes("hash: cueHash"), "Jimaku sync payload must include hash");
  assert.ok(block.includes("s: Number(c.startTime || 0)"), "Jimaku sync cues must use s in seconds");
  assert.ok(block.includes("e: Number(c.endTime || 0)"), "Jimaku sync cues must use e in seconds");
});

test("video-mining.js preserves youtube/netflix mediaType, checks episodeKey on restore, and collects Netflix cues", () => {
  const vmSrc = fs.readFileSync(path.join(__dirname, "../content/video-mining.js"), "utf8");
  assert.ok(vmSrc.includes("isYouTubeOrNetflix"), "enrichMetadataFromSubtitle must preserve youtube/netflix identity");
  assert.ok(vmSrc.includes("_handleSpaNavigation"), "video-mining.js must handle SPA navigation");
  assert.ok(vmSrc.includes("_collectNetflixCue"), "video-mining.js must collect Netflix live cues");
  assert.ok(vmSrc.includes('provider === "netflix" ? "tv" : "anime"'), "Netflix must map to tv mediaType");
  // Verify onVideoDetected checks active_subtitle_episode_key
  const onVidIdx = vmSrc.indexOf("onVideoDetected(video) {");
  const onVidBlock = vmSrc.slice(onVidIdx, onVidIdx + 8000);
  assert.ok(onVidBlock.includes("active_subtitle_episode_key"), "onVideoDetected must check active_subtitle_episode_key");
});
