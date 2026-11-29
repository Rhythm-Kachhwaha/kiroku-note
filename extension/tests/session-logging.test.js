const test = require("node:test");
const assert = require("node:assert/strict");
const { AnimeSessionLogger } = require("../sidepanel/anime/session.js");

test("AnimeSessionLogger - counts watch seconds, lines seen, and mined words", () => {
  const logger = new AnimeSessionLogger({
    site: "crunchyroll",
    title: "Frieren Ep 1",
    series: "Frieren",
    episodeKey: "crunchyroll/frieren/ep1"
  });

  logger.onPlay();
  logger.recordCueSeen({ i: 0, text: "こんにちは", gap_words: ["こんにちは"] });
  logger.recordCueSeen({ i: 1, text: "世界", gap_words: ["世界"] });
  logger.recordCueSeen({ i: 1, text: "世界", gap_words: ["世界"] }); // duplicate cue

  logger.recordWordMined("世界");
  logger.recordWordMined("世界"); // duplicate mine

  assert.equal(logger.linesSeen, 2);
  assert.equal(logger.gapWordsSeen, 2);
  assert.equal(logger.wordsMined, 1);

  const payload = logger.buildSessionPayload();
  assert.equal(payload.site, "crunchyroll");
  assert.equal(payload.title, "Frieren Ep 1");
  assert.equal(payload.series, "Frieren");
  assert.equal(payload.episode_key, "crunchyroll/frieren/ep1");
  assert.equal(payload.lines_seen, 2);
  assert.equal(payload.words_mined, 1);
  assert.equal(payload.gap_words_seen, 2);

  logger.destroy();
});

test("AnimeSessionLogger - enqueues session locally when backend fetch fails", async () => {
  // Mock global.fetch to simulate offline backend
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw new Error("Failed to connect to backend");
  };

  const logger = new AnimeSessionLogger({
    backendUrl: "http://127.0.0.1:21828",
    site: "netflix",
    title: "Delicious in Dungeon Ep 1"
  });

  logger.watchSeconds = 65;
  logger.linesSeen = 12;
  logger.wordsMined = 2;

  // Flush should catch error and enqueue locally
  const result = await logger.flushSession("pause_threshold");
  assert.equal(result, null, "Should return null on backend failure");
  assert.equal(logger.retryQueue.length, 1, "Session payload must be queued locally");
  assert.equal(logger.retryQueue[0].watch_seconds, 65);
  assert.equal(logger.retryQueue[0].lines_seen, 12);

  // Restore fetch to simulate recovery
  let postedPayload = null;
  global.fetch = async (url, opts) => {
    postedPayload = JSON.parse(opts.body);
    return {
      ok: true,
      json: async () => ({ id: 42, ...postedPayload })
    };
  };

  // On heartbeat, retryQueue should be flushed
  await logger.onHeartbeat();
  assert.equal(logger.retryQueue.length, 0, "Retry queue must be drained on successful flush");
  assert.ok(postedPayload, "Queued session must have been posted to backend");
  assert.equal(postedPayload.lines_seen, 12);

  global.fetch = originalFetch;
  logger.destroy();
});

test("AnimeSessionLogger - saves episode position to backend", async () => {
  const originalFetch = global.fetch;
  let targetUrl = "";
  let sentBody = null;

  global.fetch = async (url, opts) => {
    targetUrl = url;
    sentBody = JSON.parse(opts.body);
    return {
      ok: true,
      json: async () => ({ hash: "cuehash123", last_position_ms: sentBody.last_position_ms })
    };
  };

  const logger = new AnimeSessionLogger({
    backendUrl: "http://127.0.0.1:21828",
    cueHash: "cuehash123",
    site: "youtube",
    title: "Anime Episode"
  });

  // 0 words mined (even with lines seen) must NOT save position or sync subtitles
  logger.recordCueSeen({ i: 0, text: "こんにちは" });
  const skippedPos = await logger.saveEpisodePosition("cuehash123", 45000);
  assert.equal(skippedPos, undefined);
  assert.equal(targetUrl, "");
  const skippedSync = await logger.syncEpisodeSubtitles([{ i: 0, s: 0, e: 1, text: "こんにちは" }]);
  assert.equal(skippedSync, null);

  // Mining 1 word unlocks position save & subtitle sync
  logger.recordWordMined("こんにちは");
  const res = await logger.saveEpisodePosition("cuehash123", 45000);
  assert.ok(res);
  assert.equal(targetUrl, "http://127.0.0.1:21828/api/link/episodes/cuehash123/position");
  assert.equal(sentBody.last_position_ms, 45000);

  global.fetch = originalFetch;
  logger.destroy();
});

test("AnimeSessionLogger - caps retryQueue at 50 items during prolonged offline playback", () => {
  const logger = new AnimeSessionLogger();
  for (let i = 0; i < 75; i++) {
    logger.enqueueSession({
      session_id: `ses_test_${i}`,
      site: "crunchyroll",
      watch_seconds: 10
    });
  }
  assert.equal(logger.retryQueue.length, 50, "retryQueue must not exceed 50 items");
  assert.equal(logger.retryQueue[logger.retryQueue.length - 1].session_id, "ses_test_74");
  logger.destroy();
});

test("AnimeSessionLogger - prevents overwriting clean series title with generic subtitle labels", () => {
  const logger = new AnimeSessionLogger({
    series: "Frieren: Beyond Journey's End",
    title: "Frieren: Beyond Journey's End Episode 1"
  });

  logger.setEpisodeInfo({
    series: "Netflix Subtitles (Live)",
    title: "Netflix Subtitles (Live)"
  });

  assert.equal(logger.series, "Frieren: Beyond Journey's End", "Clean series must not be overwritten by Netflix Subtitles");
  assert.equal(logger.title, "Frieren: Beyond Journey's End Episode 1");

  logger.setEpisodeInfo({
    series: "YouTube CC (ja)"
  });
  assert.equal(logger.series, "Frieren: Beyond Journey's End", "Clean series must not be overwritten by YouTube CC");

  logger.destroy();
});

test("AnimeSessionLogger - handles cue with startTime of 0 correctly", () => {
  const logger = new AnimeSessionLogger();
  logger.recordCueSeen({ startTime: 0, text: "オープニング", gap_words: ["オープニング"] });
  assert.equal(logger.linesSeen, 1);
  assert.equal(logger.gapWordsSeen, 1);
  logger.destroy();
});

test("AnimeSessionLogger - includes source_url in position and subtitle sync payloads", async () => {
  const originalFetch = global.fetch;
  const requests = [];
  global.fetch = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return { ok: true, json: async () => ({ hash: "kon_s2_ep1" }) };
  };

  try {
    const logger = new AnimeSessionLogger({
      backendUrl: "http://127.0.0.1:21828",
      site: "crunchyroll",
      title: "K-ON! Season 2 Episode 1",
      series: "K-ON! Season 2",
      cueHash: "kon_s2_ep1",
      sourceUrl: "https://www.crunchyroll.com/watch/kon-s2-ep1"
    });
    logger.recordWordMined("練習");
    await logger.saveEpisodePosition("kon_s2_ep1", 45000);
    await logger.syncEpisodeSubtitles([{ i: 0, s: 1, e: 3, text: "練習" }]);

    const posReqs = requests.filter(r => r.url.includes("/position"));
    const syncReqs = requests.filter(r => r.url.includes("/sync"));
    assert.ok(posReqs.length >= 1);
    assert.equal(syncReqs.length, 1);
    assert.equal(posReqs[0].body.source_url, "https://www.crunchyroll.com/watch/kon-s2-ep1");
    assert.equal(syncReqs[0].body.source_url, "https://www.crunchyroll.com/watch/kon-s2-ep1");
    logger.destroy();
  } finally {
    global.fetch = originalFetch;
  }
});

test("AnimeSessionLogger.buildSessionPayload includes Worker-compatible watch_time_ms, gap_words_encountered, and cue_hash", () => {
  const logger = new AnimeSessionLogger({
    site: "youtube",
    title: "Test Ep",
    series: "Test Series",
    cueHash: "yt_abc123"
  });
  logger.watchSeconds = 12.5;
  logger.gapWordsSeen = 3;
  const payload = logger.buildSessionPayload();
  assert.equal(payload.watch_seconds, 12.5);
  assert.equal(payload.watch_time_ms, 12500);
  assert.equal(payload.gap_words_seen, 3);
  assert.equal(payload.gap_words_encountered, 3);
  assert.equal(payload.cue_hash, "yt_abc123");
  logger.destroy();
});

