// Constants and helpers shared by the service worker (background.js) and the
// options/popup page (options.js). Single source of truth so the two contexts
// can't drift apart.

export const STORAGE_KEYS = {
  aiSettings: "aiSettings",
  classificationCache: "classificationCache"
};

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export const DEFAULT_AI_SETTINGS = {
  enabled: false,
  provider: "openrouter",
  apiKey: "",
  apiBaseUrl: OPENROUTER_BASE_URL,
  model: "meta-llama/llama-3.1-8b-instruct:free",
  maxCacheEntries: 500
};

export function normalizeAISettings(raw) {
  const provider = raw?.provider === "custom" ? "custom" : "openrouter";
  const apiBaseUrl = provider === "custom"
    ? (typeof raw?.apiBaseUrl === "string" && raw.apiBaseUrl.trim()
        ? raw.apiBaseUrl.trim().replace(/\/$/, "")
        : DEFAULT_AI_SETTINGS.apiBaseUrl)
    : OPENROUTER_BASE_URL;

  return {
    enabled: Boolean(raw?.enabled),
    provider,
    apiKey: typeof raw?.apiKey === "string" ? raw.apiKey.trim() : "",
    apiBaseUrl,
    model: typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim() : DEFAULT_AI_SETTINGS.model,
    maxCacheEntries: Number.isFinite(raw?.maxCacheEntries)
      ? Math.min(5000, Math.max(50, Math.floor(raw.maxCacheEntries)))
      : DEFAULT_AI_SETTINGS.maxCacheEntries
  };
}

export const REQUEST_TIMEOUT_MS = 12000;

// Single source of truth for the chat-completions call used by both tab
// classification and the settings "Test Connection" button. Aborts if the
// server doesn't respond within timeoutMs so a slow provider can't hang a
// reorganize pass (buildBuckets awaits every classification).
export async function requestChatCompletion(settings, messages, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(`${settings.apiBaseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${settings.apiKey}`
      },
      body: JSON.stringify({
        model: settings.model,
        temperature: 0,
        max_tokens: 40,
        thinking: { type: "disabled" }, // prevents GLM thinking mode; ignored by other providers
        messages
      }),
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

// GLM thinking models may return the answer in reasoning_content when thinking
// is not fully disabled, so fall back to it.
export function readMessageContent(data) {
  const msg = data?.choices?.[0]?.message;
  return msg?.content || msg?.reasoning_content || "";
}
