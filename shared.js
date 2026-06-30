// Constants and helpers shared by the service worker (background.js) and the
// options/popup page (options.js). Single source of truth so the two contexts
// can't drift apart.

export const STORAGE_KEYS = {
  aiSettings: "aiSettings",
  classificationCache: "classificationCache",
  groupingRules: "groupingRules"
};

// Canonical default sort categories. Order is the on-screen sort order. A
// trailing-dot matcher (e.g. "amazon.") matches every TLD/subdomain; a plain
// host matches that host and its subdomains. Used as the seed and the
// "Reset to defaults" target; the live rules live in storage.
export const DEFAULT_GROUPING_RULES = [
  { key: "work", matchers: ["github.com", "gitlab.com", "bitbucket.org", "atlassian.net", "atlassian.com", "jira.", "calendar.google.com"] },
  { key: "mail", matchers: ["mail.google.com", "outlook.live.com", "outlook.office.com"] },
  { key: "shopping", matchers: ["amazon.", "flipkart.com", "myntra.com", "ebay.", "etsy.com", "aliexpress.com", "nykaa.com", "ajio.com", "meesho.com", "zepto.", "blinkit.com", "bigbasket.com", "reliancedigital.in", "croma.com"] },
  { key: "ai", matchers: ["chatgpt.com", "openai.com", "perplexity.ai", "claude.ai", "anthropic.com", "gemini.google.com", "aistudio.google.com", "copilot.microsoft.com", "deepseek.com"] },
  { key: "entertainment", matchers: ["youtube.com", "youtu.be", "hotstar.com", "disneyplus.com", "primevideo.com", "netflix.com"] },
  { key: "chat", matchers: ["slack.com", "discord.com"] },
  { key: "social", matchers: ["x.com", "twitter.com", "linkedin.com", "reddit.com"] },
  { key: "docs", matchers: ["notion.so", "docs.google.com", "drive.google.com"] },
  { key: "news", matchers: ["news.ycombinator.com", "medium.com"] }
];

function cloneGroupingRules(rules) {
  return rules.map((rule) => ({ key: rule.key, matchers: [...rule.matchers] }));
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
    const matchers = [
      ...new Set(
        matchersInput
          .map((m) => (typeof m === "string" ? m.trim().toLowerCase() : ""))
          .filter(Boolean)
      )
    ];
    if (matchers.length === 0) {
      continue;
    }

    seenKeys.add(key);
    rules.push({ key, matchers });
  }

  return rules.length > 0 ? rules : cloneGroupingRules(DEFAULT_GROUPING_RULES);
}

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
export async function requestChatCompletion(settings, messages, { timeoutMs = REQUEST_TIMEOUT_MS, maxTokens = 40 } = {}) {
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
        max_tokens: maxTokens,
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
