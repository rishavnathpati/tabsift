// Constants and helpers shared by the service worker (background.js) and the
// extension pages (popup, options). Single source of truth so the contexts
// can't drift apart.

export const STORAGE_KEYS = {
  aiSettings: "aiSettings",
  classificationCache: "classificationCache",
  groupingRules: "groupingRules",
  // false = paused: no automatic sorting or duplicate handling.
  automationEnabled: "automationEnabled"
};

// Canonical default sort categories. Order is the on-screen sort order. A
// trailing-dot matcher (e.g. "amazon.") matches every TLD/subdomain; a plain
// host matches that host and its subdomains. Used as the seed and the
// "Reset to defaults" target; the live rules live in storage.
export const DEFAULT_GROUPING_RULES = [
  { key: "work", matchers: ["github.com", "gitlab.com", "bitbucket.org", "atlassian.net", "atlassian.com", "jira.", "linear.app", "figma.com", "calendar.google.com", "meet.google.com", "zoom.us"] },
  { key: "mail", matchers: ["mail.google.com", "outlook.live.com", "outlook.office.com", "outlook.office365.com", "mail.proton.me"] },
  { key: "shopping", matchers: ["amazon.", "flipkart.com", "myntra.com", "ebay.", "etsy.com", "aliexpress.com", "nykaa.com", "ajio.com", "meesho.com", "zepto.", "blinkit.com", "bigbasket.com", "swiggy.com", "reliancedigital.in", "croma.com"] },
  { key: "ai", matchers: ["chatgpt.com", "openai.com", "perplexity.ai", "claude.ai", "anthropic.com", "gemini.google.com", "aistudio.google.com", "copilot.microsoft.com", "deepseek.com", "openrouter.ai", "huggingface.co"] },
  { key: "entertainment", matchers: ["youtube.com", "youtu.be", "hotstar.com", "disneyplus.com", "primevideo.com", "netflix.com", "spotify.com", "twitch.tv"] },
  { key: "chat", matchers: ["slack.com", "discord.com", "web.whatsapp.com", "web.telegram.org", "teams.microsoft.com"] },
  { key: "social", matchers: ["x.com", "twitter.com", "linkedin.com", "reddit.com", "instagram.com", "facebook.com", "threads.net", "bsky.app"] },
  { key: "docs", matchers: ["notion.so", "docs.google.com", "drive.google.com", "dropbox.com", "onedrive.live.com"] },
  { key: "news", matchers: ["news.ycombinator.com", "medium.com", "substack.com"] }
];

function cloneGroupingRules(rules) {
  return rules.map((rule) => ({ key: rule.key, matchers: [...rule.matchers] }));
}

// Accept what people paste: "https://www.github.com/org", "*.github.com" and
// "GitHub.com:443" all become "github.com". A trailing dot ("amazon.") is
// kept; it means "any domain ending".
export function normalizeMatcher(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d+$/, "")
    .replace(/^\*\./, "")
    .replace(/^www\./, "");
}

// Validate stored/edited rules into a clean array of { key, matchers[] }.
// Keys are lowercased and de-duplicated; "other" is reserved (it's the
// catch-all bucket, not an editable category); rules with no usable matcher
// are dropped. Falls back to the defaults if nothing valid remains.
export function normalizeGroupingRules(raw) {
  if (!Array.isArray(raw)) {
    return cloneGroupingRules(DEFAULT_GROUPING_RULES);
  }

  const seenKeys = new Set();
  const rules = [];

  for (const item of raw) {
    const key = typeof item?.key === "string" ? item.key.trim().toLowerCase() : "";
    if (!key || key === "other" || seenKeys.has(key)) {
      continue;
    }

    const matchersInput = Array.isArray(item?.matchers) ? item.matchers : [];
    const matchers = [...new Set(matchersInput.map(normalizeMatcher).filter(Boolean))];
    if (matchers.length === 0) {
      continue;
    }

    seenKeys.add(key);
    rules.push({ key, matchers });
  }

  return rules.length > 0 ? rules : cloneGroupingRules(DEFAULT_GROUPING_RULES);
}

// ---------------------------------------------------------------------------
// AI providers
// ---------------------------------------------------------------------------

// "api" providers speak the OpenAI chat-completions protocol with an API key.
// "cli" providers run a CLI the user is already signed in to, through the
// native helper in native-host/, so they use that subscription instead.
export const AI_PROVIDERS = {
  "claude-code": { label: "Claude Code", kind: "cli", cli: "claude", defaultModel: "haiku" },
  codex: { label: "Codex", kind: "cli", cli: "codex", defaultModel: "" },
  // OpenRouter answers any other token with a confusing "Missing Authentication header".
  openrouter: { label: "OpenRouter", kind: "api", baseUrl: "https://openrouter.ai/api/v1", defaultModel: "openrouter/free", keyPrefix: "sk-or-" },
  gemini: { label: "Gemini", kind: "api", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", defaultModel: "gemini-flash-lite-latest" },
  custom: { label: "Custom", kind: "api", baseUrl: "", defaultModel: "" }
};

export const NATIVE_HOST_NAME = "com.tabsift.cli_bridge";

// The old default; it has been retired on OpenRouter, so stored copies of it
// fall back to the current default instead of failing with a 404.
const RETIRED_DEFAULT_MODEL = "meta-llama/llama-3.1-8b-instruct:free";

export const DEFAULT_AI_SETTINGS = normalizeAISettings({});

function cleanString(value) {
  return typeof value === "string" ? value.trim() : "";
}

// Settings keep a key/model per provider so switching providers never sends
// one provider's key to another.
export function normalizeAISettings(raw) {
  const provider = Object.hasOwn(AI_PROVIDERS, raw?.provider) ? raw.provider : "openrouter";
  const storedProviders = raw?.providers && typeof raw.providers === "object" ? raw.providers : {};

  const providers = {};
  for (const id of Object.keys(AI_PROVIDERS)) {
    // Before 0.5 one key/model/base URL sat at the top level.
    const legacy = !raw?.providers && raw?.provider === id ? raw : {};
    const entry = { ...legacy, ...storedProviders[id] };
    const model = cleanString(entry.model);
    providers[id] = {
      apiKey: cleanString(entry.apiKey),
      model: model === RETIRED_DEFAULT_MODEL ? "" : model,
      apiBaseUrl: cleanString(entry.apiBaseUrl).replace(/\/+$/, "")
    };
  }

  return {
    enabled: Boolean(raw?.enabled),
    provider,
    providers,
    maxCacheEntries: Number.isFinite(raw?.maxCacheEntries)
      ? Math.min(5000, Math.max(50, Math.floor(raw.maxCacheEntries)))
      : 500
  };
}

// Flatten the active provider's definition and stored values into what a
// request needs.
export function activeProvider(settings) {
  const id = settings.provider;
  const definition = AI_PROVIDERS[id];
  const entry = settings.providers[id];
  return {
    id,
    label: definition.label,
    kind: definition.kind,
    keyPrefix: definition.keyPrefix,
    cli: definition.cli,
    apiKey: entry.apiKey,
    apiBaseUrl: definition.baseUrl || entry.apiBaseUrl,
    model: entry.model || definition.defaultModel
  };
}

export function isFreeOpenRouterModel(model) {
  return model === "openrouter/free" || model.endsWith(":free");
}

// What's still missing before this provider can classify, or "" when ready.
export function providerProblem(provider) {
  if (provider.kind === "cli") {
    return "";
  }
  if (!provider.apiBaseUrl) {
    return "Add an API base URL.";
  }
  if (!provider.apiKey) {
    return "Add an API key.";
  }
  return provider.model ? "" : "Add a model ID.";
}

// Large free reasoning models can take a while to answer.
export const REQUEST_TIMEOUT_MS = 30000;
// CLIs boot a whole agent per request; Codex alone takes ~10 s.
export const CLI_TIMEOUT_MS = 90000;

// One entry point for both transports, used by tab classification and the
// settings "Test connection" button. Resolves to { ok: true, content } or
// { ok: false, error, status?, retryAfterMs? }; never throws.
export async function complete(provider, { system, user, maxTokens = 256 }) {
  try {
    return provider.kind === "cli"
      ? await completeViaCli(provider, system, user)
      : await completeViaApi(provider, system, user, maxTokens);
  } catch (err) {
    return {
      ok: false,
      error: err?.name === "AbortError" ? "Request timed out" : err?.message || String(err)
    };
  }
}

// Endpoint + model pairs that reject `thinking: disabled` because they always think.
const alwaysThinks = new Set();
// Room for the thinking those models do before the answer.
const THINKING_TOKEN_ALLOWANCE = 2048;

async function completeViaApi(provider, system, user, maxTokens) {
  const messages = [
    ...(system ? [{ role: "system", content: system }] : []),
    { role: "user", content: user }
  ];
  const modelKey = `${provider.apiBaseUrl}|${provider.model}`;
  const body = { model: provider.model, temperature: 0, max_tokens: maxTokens, messages };
  // Turns off GLM-style thinking for speed. Most providers ignore the field,
  // but a model that always thinks rejects the request, so retry without it.
  const askNoThinking = provider.id === "custom" && !alwaysThinks.has(modelKey);
  if (askNoThinking) {
    body.thinking = { type: "disabled" };
  } else if (alwaysThinks.has(modelKey)) {
    body.max_tokens = maxTokens + THINKING_TOKEN_ALLOWANCE;
  }

  const post = () =>
    fetchWithTimeout(`${provider.apiBaseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${provider.apiKey}` },
      body: JSON.stringify(body)
    });
  let response = await post();
  let data = await readJson(response);

  if (askNoThinking && response.status === 400 && /think|reason/i.test(errorDetail(data))) {
    alwaysThinks.add(modelKey);
    delete body.thinking;
    body.max_tokens = maxTokens + THINKING_TOKEN_ALLOWANCE;
    response = await post();
    data = await readJson(response);
  }

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      retryAfterMs: retryAfterMs(response),
      error: describeHttpError(response, data, provider)
    };
  }
  return { ok: true, content: readMessageContent(data) };
}

async function fetchWithTimeout(url, init, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readJson(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 200) };
  }
}

function errorDetail(data) {
  return (typeof data?.error === "string" ? data.error : data?.error?.message) || data?.message || "";
}

function describeHttpError(response, data, provider) {
  const detail = errorDetail(data) || response.statusText;
  if (response.status === 401 || response.status === 403) {
    const shape = provider.keyPrefix && !provider.apiKey.startsWith(provider.keyPrefix)
      ? ` ${provider.label} keys start with "${provider.keyPrefix}"; this looks like a key from another service.`
      : "";
    return `${provider.label} rejected the API key (HTTP ${response.status}: ${detail}).${shape}`;
  }
  if (response.status === 404) {
    return `Model not found (HTTP 404): ${detail}. Use Load models to pick a current ID.`;
  }
  if (response.status === 429) {
    const free = provider.id === "openrouter" && isFreeOpenRouterModel(provider.model)
      ? " Free OpenRouter models allow only a few requests a minute."
      : "";
    return `${provider.label} is rate limiting requests (HTTP 429).${free} Tabsift asks again in about 10 minutes.`;
  }
  return `HTTP ${response.status}: ${detail}`;
}

function retryAfterMs(response) {
  const header = response.headers?.get?.("retry-after");
  if (!header) {
    return null;
  }
  const seconds = Number(header);
  if (Number.isFinite(seconds)) {
    return Math.max(0, seconds * 1000);
  }
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

// Thinking models may return the answer in reasoning_content, so fall back to it.
export function readMessageContent(data) {
  const msg = data?.choices?.[0]?.message;
  return msg?.content || msg?.reasoning_content || "";
}

// Model IDs the provider currently serves, for the model picker. OpenRouter
// lists hundreds, so keep only the free ones there.
export async function listModels(provider) {
  const response = await fetchWithTimeout(`${provider.apiBaseUrl}/models`, {
    headers: provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}
  });
  const data = await readJson(response);
  if (!response.ok) {
    throw new Error(describeHttpError(response, data, provider));
  }

  const models = Array.isArray(data?.data) ? data.data : [];
  return models
    .filter((m) => provider.id !== "openrouter" || m.id === "openrouter/free" || m.id?.endsWith(":free"))
    .map((m) => String(m.id || "").replace(/^models\//, ""))
    .filter(Boolean)
    .sort();
}

// ---------------------------------------------------------------------------
// Native helper (Claude Code / Codex)
// ---------------------------------------------------------------------------

// A long-lived port (rather than sendNativeMessage) keeps the service worker
// alive while the CLI works.
export function callNativeHost(message, timeoutMs = CLI_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let port;
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        port?.disconnect();
      } catch {
        // already closed
      }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, error: "Request timed out" }), timeoutMs);

    try {
      port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    } catch (err) {
      finish({ ok: false, error: describeHostError(err?.message) });
      return;
    }
    port.onMessage.addListener((reply) =>
      finish(reply && typeof reply === "object" ? reply : { ok: false, error: "The local helper sent an empty reply." })
    );
    port.onDisconnect.addListener(() => {
      const reason = chrome.runtime.lastError?.message || "";
      finish({ ok: false, error: describeHostError(reason), notInstalled: /not found/i.test(reason) });
    });
    port.postMessage(message);
  });
}

function describeHostError(message = "") {
  if (/not found/i.test(message)) {
    return "The local helper isn't installed. Run the setup command in Tabsift settings.";
  }
  if (/forbidden/i.test(message)) {
    return "The local helper was installed for a different extension ID. Run the setup command again.";
  }
  return message || "The local helper stopped unexpectedly.";
}

async function completeViaCli(provider, system, user) {
  const reply = await callNativeHost({
    type: "complete",
    cli: provider.cli,
    model: provider.model,
    system,
    prompt: user,
    timeoutMs: CLI_TIMEOUT_MS - 5000
  });
  return reply.ok
    ? { ok: true, content: String(reply.content || "") }
    : { ok: false, error: reply.error || "The local helper failed." };
}
