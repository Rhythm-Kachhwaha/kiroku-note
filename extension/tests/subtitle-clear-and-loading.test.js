const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

test("clearSubtitles aborts annotation and removes active + kiroku_sub_url keys", () => {
  const jimaku = fs.readFileSync(path.join(root, "sidepanel/modules/jimaku.js"), "utf8");
  const bg = fs.readFileSync(path.join(root, "background.js"), "utf8");
  const annotation = fs.readFileSync(path.join(root, "sidepanel/modules/annotation.js"), "utf8");

  assert.ok(annotation.includes("function cancelSubtitleAnnotation()"), "annotation.js must define cancelSubtitleAnnotation");
  assert.ok(jimaku.includes("cancelSubtitleAnnotation()"), "clearSubtitles must abort in-flight annotation");
  assert.ok(jimaku.includes("active_subtitle_episode_key"), "clearSubtitles must remove active_subtitle_episode_key");
  assert.ok(jimaku.includes('k.startsWith("kiroku_sub_url_")'), "clearSubtitles must clear cached kiroku_sub_url_ keys");
  assert.ok(bg.includes('k.startsWith("kiroku_sub_url_")'), "background CLEAR_SUBTITLES must clear cached kiroku_sub_url_ keys");
});

test("messaging.js resets subtitlesFileStatus when active_subtitle_filename is removed", () => {
  const messaging = fs.readFileSync(path.join(root, "sidepanel/modules/messaging.js"), "utf8");
  assert.ok(
    messaging.includes("!changes.active_subtitle_filename.newValue && subtitlesFileStatus"),
    "messaging.js must reset subtitlesFileStatus when active_subtitle_filename is cleared"
  );
});

test("local file input resets value on change and broadcastToActiveVideo prefers active tab", () => {
  const hero = fs.readFileSync(path.join(root, "sidepanel/modules/video-hero.js"), "utf8");
  const vm = fs.readFileSync(path.join(root, "sidepanel/modules/video-messaging.js"), "utf8");

  const idx = hero.indexOf("subtitlesFileInput.addEventListener");
  assert.ok(idx !== -1);
  const slice = hero.slice(idx, idx + 220);
  assert.ok(slice.includes('e.target.value = ""'), "subtitlesFileInput change handler must reset value so same file can be reloaded");

  assert.ok(
    vm.includes("const targetTabId = targetFrame?.tabId || tab?.id || lastCaptureSource?.tabId;"),
    "broadcastToActiveVideo must prefer active tab over stale lastCaptureSource.tabId"
  );
  assert.ok(
    vm.includes('message?.type === "LOAD_SUBTITLE_CUES"') && vm.includes('message?.type === "CLEAR_SUBTITLES"'),
    "broadcastToActiveVideo must broadcast subtitle messages to all frames of active tab"
  );
});

test("handleJimakuSearch recovers saved key and blocks archive files cleanly", () => {
  const jimaku = fs.readFileSync(path.join(root, "sidepanel/modules/jimaku.js"), "utf8");
  assert.ok(
    jimaku.includes("await jimakuProvider.loadSavedApiKey()"),
    "handleJimakuSearch must lazily recover Jimaku API key if empty"
  );
  assert.ok(
    jimaku.includes("is an archive. Please select an .srt, .ass, .ssa, or .vtt file."),
    "loadJimakuFile must warn cleanly on archive files"
  );
});

test("ensureVideoMiningScript does not skip allFrames injection when only a single frame was injected", () => {
  const bg = fs.readFileSync(path.join(root, "background.js"), "utf8");
  assert.ok(
    !bg.includes('if (frameKey === "all" && tabSet && tabSet.size > 0)'),
    "ensureVideoMiningScript must not skip allFrames injection when only a single frameId (e.g. top frame 0) was injected"
  );
});
