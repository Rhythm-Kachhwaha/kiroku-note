/**
 * Targeted tests for Desktop Shell Offline Sudachi WASM Tokenizer
 */
const { test, describe } = require("node:test");
const assert = require("node:assert");

describe("Desktop Sudachi Tokenization Integration", () => {
  test("sudachi_tokenizer does not invent fake regex tokens when WASM is not loaded", async () => {
    const mod = await import("../src/ui/lib/wasm/sudachi_tokenizer.js");
    assert.strictEqual(mod.fallbackTokenize, undefined);
    const result = await mod.tokenize("吾輩は猫である。", "C");
    assert.ok(result);
    assert.deepStrictEqual(result.tokens, []);
  });

  test("webAPI.tokenize forwards to /api/tokenize and caches query in memory", async () => {
    globalThis.localStorage = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
      key: () => null,
      length: 0
    };
    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls++;
      const body = {
        tokens: [{ surface: "日本語", dictionary_form: "日本語", reading: "ニホンゴ", part_of_speech: ["名詞"] }]
      };
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify(body),
        json: async () => body
      };
    };

    try {
      const { webAPI } = await import("../src/platform/web.js");
      assert.strictEqual(typeof webAPI.tokenize, "function");

      const text = "日本語の勉強";
      const res = await webAPI.tokenize(text, "C");
      assert.ok(res);
      assert.ok(Array.isArray(res.tokens));
      assert.ok(res.tokens.length > 0);
      assert.strictEqual(fetchCalls, 1);

      const cached = await webAPI.tokenize(text, "C");
      assert.strictEqual(cached, res);
      assert.strictEqual(fetchCalls, 1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("apiClient.tokenize calls /api/tokenize (SudachiPy)", async () => {
    const { apiClient } = await import("../src/ui/services/api_client.js");
    const origRequest = apiClient.request.bind(apiClient);
    let calledEndpoint = null;
    apiClient.request = async (endpoint) => {
      calledEndpoint = endpoint;
      return { tokens: [{ surface: "花火大会", dictionary_form: "花火大会", reading: "ハナビタイカイ", part_of_speech: ["名詞"] }] };
    };

    try {
      const result = await apiClient.tokenize("花火大会", "C");
      assert.strictEqual(calledEndpoint, "/api/tokenize");
      assert.ok(result);
      assert.ok(Array.isArray(result.tokens));
      assert.strictEqual(result.tokens[0].surface, "花火大会");
    } finally {
      apiClient.request = origRequest;
    }
  });
});

