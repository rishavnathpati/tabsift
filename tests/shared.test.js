import test from "node:test";
import assert from "node:assert/strict";
import {
  activeProvider,
  complete,
  normalizeAISettings,
  normalizeGroupingRules,
  normalizeMatcher,
  providerProblem
} from "../shared.js";

test("matchers accept pasted links and wildcards", () => {
  assert.equal(normalizeMatcher("https://www.GitHub.com/org/repo?tab=1"), "github.com");
  assert.equal(normalizeMatcher("*.atlassian.net"), "atlassian.net");
  assert.equal(normalizeMatcher("localhost:3000"), "localhost");
  assert.equal(normalizeMatcher("amazon."), "amazon.");
});

test("grouping rules drop the reserved 'other' key and empty matchers", () => {
  const rules = normalizeGroupingRules([
    { key: "Work", matchers: ["https://github.com/x", "github.com"] },
    { key: "other", matchers: ["example.com"] },
    { key: "empty", matchers: ["   "] }
  ]);
  assert.deepEqual(rules, [{ key: "work", matchers: ["github.com"] }]);
});

test("pre-0.5 settings move into the provider they were saved for", () => {
  const settings = normalizeAISettings({
    enabled: true,
    provider: "custom",
    apiKey: " zai-key ",
    apiBaseUrl: "https://api.z.ai/api/paas/v4/",
    model: "glm-4.7-flash"
  });

  assert.deepEqual(settings.providers.custom, {
    apiKey: "zai-key",
    model: "glm-4.7-flash",
    apiBaseUrl: "https://api.z.ai/api/paas/v4"
  });
  // The key must not leak into other providers.
  assert.equal(settings.providers.openrouter.apiKey, "");
});

test("the retired default model falls back to the current default", () => {
  const settings = normalizeAISettings({
    provider: "openrouter",
    apiKey: "sk-or-v1-abc",
    model: "meta-llama/llama-3.1-8b-instruct:free"
  });
  assert.equal(activeProvider(settings).model, "openrouter/free");
});

test("CLI providers need no key; API providers report what's missing", () => {
  const settings = normalizeAISettings({ provider: "claude-code" });
  assert.equal(providerProblem(activeProvider(settings)), "");
  assert.equal(activeProvider(settings).model, "haiku");

  settings.provider = "gemini";
  assert.equal(providerProblem(activeProvider(settings)), "Add an API key.");

  settings.provider = "custom";
  assert.equal(providerProblem(activeProvider(settings)), "Add an API base URL.");
});

test("models that can't stop thinking get the request again without the switch", async (t) => {
  const bodies = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.thinking) {
      const error = { message: "This model always engages in thinking and cannot be disabled; please use low, high, or max" };
      return new Response(JSON.stringify({ error }), { status: 400 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"0":"work"}' } }] }));
  });
  const provider = activeProvider(normalizeAISettings({
    provider: "custom",
    providers: { custom: { apiBaseUrl: "https://api.example.com/v1", apiKey: "k", model: "always-thinks" } }
  }));

  const first = await complete(provider, { user: "classify", maxTokens: 512 });
  assert.deepEqual(first, { ok: true, content: '{"0":"work"}' });
  assert.equal(bodies.length, 2);
  assert.ok(bodies[1].max_tokens > 512, "thinking needs room on top of the answer");

  // The model is remembered, so later requests skip the doomed first try.
  await complete(provider, { user: "classify", maxTokens: 512 });
  assert.equal(bodies.length, 3);
  assert.equal(bodies[2].thinking, undefined);
});

test("unknown providers fall back to OpenRouter", () => {
  assert.equal(normalizeAISettings({ provider: "nope" }).provider, "openrouter");
});
