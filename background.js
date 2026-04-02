const GROUPING_RULES = [
  {
    key: "work",
    title: "Work",
    color: "blue",
    matchers: ["github.com", "gitlab.com", "bitbucket.org", "atlassian.net", "atlassian.com", "jira."]
  },
  {
    key: "mail",
    title: "Mail",
    color: "yellow",
    matchers: ["mail.google.com", "outlook.live.com", "outlook.office.com"]
  },
  {
    key: "shopping",
    title: "Shopping",
    color: "orange",
    matchers: ["amazon.", "flipkart.com", "myntra.com"]
  },
  {
    key: "ai",
    title: "AI",
    color: "red",
    matchers: [
      "chatgpt.com",
      "openai.com",
      "chat.openai.com",
      "perplexity.ai",
      "claude.ai",
      "anthropic.com",
      "gemini.google.com",
      "aistudio.google.com",
      "copilot.microsoft.com"
    ]
  },
  {
    key: "entertainment",
    title: "Entertainment",
    color: "grey",
    matchers: ["youtube.com", "youtu.be", "hotstar.com", "disneyplus.com", "primevideo.com", "netflix.com"]
  },
  { key: "chat", title: "Chat", color: "green", matchers: ["slack.com", "discord.com"] },
  { key: "social", title: "Social", color: "pink", matchers: ["x.com", "twitter.com", "linkedin.com", "reddit.com"] },
  { key: "docs", title: "Docs", color: "purple", matchers: ["notion.so", "docs.google.com", "drive.google.com"] },
  { key: "news", title: "News", color: "cyan", matchers: ["news.ycombinator.com", "medium.com"] }
];

const ENTERTAINMENT_RULES = [
  { key: "youtube", matchers: ["youtube.com", "youtu.be"] },
  { key: "hotstar", matchers: ["hotstar.com", "disneyplus.com"] },
  { key: "primevideo", matchers: ["primevideo.com"] }
];

const DEBOUNCE_MS = 400;
const CACHE_SAVE_DEBOUNCE_MS = 1000;
const WINDOW_REORGANIZE_TIMERS = new Map();
const STORAGE_KEYS = {
  aiSettings: "aiSettings",
  classificationCache: "classificationCache"
};
const DEFAULT_AI_SETTINGS = {
  enabled: false,
  apiKey: "",
  model: "meta-llama/llama-3.1-8b-instruct:free",
  maxCacheEntries: 500
};
const GROUPING_RULES_BY_KEY = new Map(GROUPING_RULES.map((rule) => [rule.key, rule]));
const AI_CATEGORY_KEYS = [...GROUPING_RULES.map((rule) => rule.key), "other"];
const MAX_OMNIBOX_RESULTS = 8;
const RUNTIME_STATE = {
  initialized: false,
  settings: { ...DEFAULT_AI_SETTINGS },
  classificationCache: new Map(),
  cacheSaveTimer: null
};

chrome.runtime.onInstalled.addListener(() => {
  scheduleReorganizeAllWindows();
});

chrome.runtime.onStartup.addListener(() => {
  scheduleReorganizeAllWindows();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") {
    return;
  }

  if (changes[STORAGE_KEYS.aiSettings]) {
    RUNTIME_STATE.settings = normalizeAISettings(changes[STORAGE_KEYS.aiSettings].newValue || {});
  }

  if (changes[STORAGE_KEYS.classificationCache]) {
    RUNTIME_STATE.classificationCache = deserializeCache(changes[STORAGE_KEYS.classificationCache].newValue || {});
  }
});

chrome.tabs.onCreated.addListener((tab) => {
  if (!isNormalTab(tab)) {
    return;
  }

  processTabLifecycle(tab);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    processTabLifecycle(tab);
  }
});

chrome.tabs.onRemoved.addListener((_tabId, removeInfo) => {
  if (removeInfo.isWindowClosing) {
    return;
  }

  scheduleReorganizeWindow(removeInfo.windowId);
});

chrome.omnibox.onInputChanged.addListener((text, suggest) => {
  suggestTabs(text)
    .then(suggest)
    .catch(() => suggest([]));
});

chrome.omnibox.onInputEntered.addListener((text) => {
  activateSuggestedTab(text).catch(() => {
    // Ignore failures from stale tab IDs or race conditions.
  });
});

chrome.omnibox.setDefaultSuggestion({
  description: "AutoGroup: search tabs by title, host, or URL"
});

chrome.action.onClicked.addListener(() => {
  openSettingsWindow().catch(() => {
    // Ignore transient failures.
  });
});

function processTabLifecycle(tab) {
  handleDuplicatePolicies(tab)
    .then((didCloseNewTab) => {
      if (!didCloseNewTab) {
        scheduleReorganizeWindow(tab.windowId);
      }
    })
    .catch(() => {
      scheduleReorganizeWindow(tab.windowId);
    });
}

async function openSettingsWindow() {
  const optionsUrl = chrome.runtime.getURL("options.html");
  const [existingTab] = await chrome.tabs.query({ url: optionsUrl });

  if (existingTab?.id !== undefined) {
    await chrome.tabs.update(existingTab.id, { active: true });
    if (typeof existingTab.windowId === "number") {
      await chrome.windows.update(existingTab.windowId, { focused: true });
    }
    return;
  }

  await chrome.windows.create({
    url: optionsUrl,
    type: "popup",
    width: 900,
    height: 760
  });
}

async function handleDuplicatePolicies(tab) {
  const didCloseExactUrlDuplicate = await handleExactUrlSingleInstance(tab);
  if (didCloseExactUrlDuplicate) {
    return true;
  }

  return handleEntertainmentSingleInstance(tab);
}

async function handleExactUrlSingleInstance(tab) {
  if (!isNormalTab(tab) || !tab.url || tab.id === undefined) {
    return false;
  }

  const canonicalUrl = canonicalizeUrl(tab.url);
  if (!canonicalUrl) {
    return false;
  }

  const allTabs = await chrome.tabs.query({});
  const existing = allTabs.find((candidate) => {
    if (candidate.id === tab.id || candidate.id === undefined || !isNormalTab(candidate) || !candidate.url) {
      return false;
    }

    return canonicalizeUrl(candidate.url) === canonicalUrl;
  });

  if (!existing || existing.id === undefined) {
    return false;
  }

  await closeTabAndFocusExisting(tab.id, existing.id, existing.windowId);
  return true;
}

async function handleEntertainmentSingleInstance(tab) {
  if (!isNormalTab(tab) || !tab.url) {
    return false;
  }

  const category = getEntertainmentCategory(tab.url);
  if (!category) {
    return false;
  }

  const allTabsInWindow = await chrome.tabs.query({ windowId: tab.windowId });
  const existing = allTabsInWindow.find((candidate) => {
    if (candidate.id === tab.id) {
      return false;
    }
    if (!isNormalTab(candidate) || !candidate.url) {
      return false;
    }

    return getEntertainmentCategory(candidate.url) === category;
  });

  if (!existing || tab.id === undefined || existing.id === undefined) {
    return false;
  }

  await closeTabAndFocusExisting(tab.id, existing.id, existing.windowId);

  return true;
}

async function closeTabAndFocusExisting(newTabId, existingTabId, existingWindowId) {
  await chrome.tabs.remove(newTabId);
  await chrome.tabs.update(existingTabId, { active: true });
  if (typeof existingWindowId === "number") {
    await chrome.windows.update(existingWindowId, { focused: true });
  }
}

function scheduleReorganizeAllWindows() {
  chrome.windows.getAll({}, (windows) => {
    if (chrome.runtime.lastError || !windows) {
      return;
    }

    windows.forEach((win) => {
      if (typeof win.id === "number") {
        scheduleReorganizeWindow(win.id);
      }
    });
  });
}

function scheduleReorganizeWindow(windowId) {
  if (typeof windowId !== "number" || windowId < 0) {
    return;
  }

  const existingTimer = WINDOW_REORGANIZE_TIMERS.get(windowId);
  if (existingTimer) {
    clearTimeout(existingTimer);
  }

  const timer = setTimeout(() => {
    WINDOW_REORGANIZE_TIMERS.delete(windowId);
    reorganizeWindow(windowId).catch(() => {
      // Ignore transient race errors; next event triggers another attempt.
    });
  }, DEBOUNCE_MS);

  WINDOW_REORGANIZE_TIMERS.set(windowId, timer);
}

async function suggestTabs(inputText) {
  const query = (inputText || "").trim();
  if (!query) {
    return [];
  }

  const tokens = tokenizeForSearch(query);
  if (tokens.length === 0) {
    return [];
  }

  const allTabs = await chrome.tabs.query({});
  const candidates = allTabs
    .filter((tab) => tab.id !== undefined && isSearchableTab(tab))
    .map((tab) => ({ tab, score: scoreTabForQuery(tab, tokens) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }

      const indexA = a.tab.index ?? Number.MAX_SAFE_INTEGER;
      const indexB = b.tab.index ?? Number.MAX_SAFE_INTEGER;
      return indexA - indexB;
    })
    .slice(0, MAX_OMNIBOX_RESULTS)
    .map(({ tab }) => toOmniboxSuggestion(tab));

  return candidates;
}

async function activateSuggestedTab(inputText) {
  const query = (inputText || "").trim();
  if (!query) {
    return;
  }

  const directTabId = parseOmniboxTabId(query);
  if (directTabId !== null) {
    await focusTabById(directTabId);
    return;
  }

  const suggestions = await suggestTabs(query);
  if (suggestions.length === 0) {
    return;
  }

  const bestTabId = parseOmniboxTabId(suggestions[0].content);
  if (bestTabId !== null) {
    await focusTabById(bestTabId);
  }
}

function tokenizeForSearch(value) {
  return value
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean);
}

function scoreTabForQuery(tab, tokens) {
  const title = (tab.title || "").toLowerCase();
  const host = extractHost(tab.url) || "";
  const url = (tab.url || "").toLowerCase();

  let score = 0;
  tokens.forEach((token) => {
    if (title.includes(token)) {
      score += 5;
    }
    if (host.includes(token)) {
      score += 4;
    }
    if (url.includes(token)) {
      score += 2;
    }
  });

  return score;
}

function toOmniboxSuggestion(tab) {
  const tabId = tab.id;
  const title = sanitizeForOmnibox(tab.title || "Untitled");
  const host = sanitizeForOmnibox(extractHost(tab.url) || "unknown-host");
  return {
    content: `tab:${tabId}`,
    description: `${title} <dim>- ${host}</dim>`
  };
}

function sanitizeForOmnibox(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function parseOmniboxTabId(value) {
  const match = /^tab:(\d+)$/.exec(value.trim());
  if (!match) {
    return null;
  }

  return Number.parseInt(match[1], 10);
}

async function focusTabById(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab) {
    return;
  }

  await chrome.tabs.update(tab.id, { active: true });
  if (typeof tab.windowId === "number") {
    await chrome.windows.update(tab.windowId, { focused: true });
  }
}

async function reorganizeWindow(windowId) {
  const tabs = await chrome.tabs.query({ windowId });
  const normalTabs = tabs.filter(isNormalTab);

  if (normalTabs.length <= 1) {
    return;
  }

  const { buckets, categoryByTabId } = await buildBuckets(normalTabs);

  const targetOrder = [];

  GROUPING_RULES.forEach((rule) => {
    const bucket = buckets.get(rule.key) || [];
    bucket.sort(compareTabs);
    targetOrder.push(...bucket);
  });

  const otherBucket = buckets.get("other") || [];
  otherBucket.sort(compareTabs);
  targetOrder.push(...otherBucket);

  const pinnedTabs = tabs
    .filter((tab) => tab.pinned)
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  for (let i = 0; i < targetOrder.length; i += 1) {
    const tab = targetOrder[i];
    if (tab.id === undefined) {
      continue;
    }

    const expectedIndex = pinnedTabs.length + i;
    if (tab.index !== expectedIndex) {
      await chrome.tabs.move(tab.id, { index: expectedIndex });
    }
  }

  await applyTabGroups(windowId, categoryByTabId);
}

async function buildBuckets(tabs) {
  const buckets = new Map();
  const categoryByTabId = new Map();

  GROUPING_RULES.forEach((rule) => {
    buckets.set(rule.key, []);
  });
  buckets.set("other", []);

  const categorizedTabs = await Promise.all(
    tabs.map(async (tab) => ({
      tab,
      category: await resolveCategoryForTab(tab)
    }))
  );

  categorizedTabs.forEach(({ tab, category }) => {
    const resolvedCategory = buckets.has(category) ? category : "other";
    buckets.get(resolvedCategory).push(tab);
    if (tab.id !== undefined) {
      categoryByTabId.set(tab.id, resolvedCategory);
    }
  });

  return { buckets, categoryByTabId };
}

async function applyTabGroups(windowId, categoryByTabId = new Map()) {
  const tabs = await chrome.tabs.query({ windowId });
  const tabsByCategory = new Map();
  const groupedTabIdsByCategory = new Map();
  const groupIdsByCategory = new Map();
  const categoriesByGroupId = new Map();

  GROUPING_RULES.forEach((rule) => {
    tabsByCategory.set(rule.key, []);
    groupedTabIdsByCategory.set(rule.key, []);
    groupIdsByCategory.set(rule.key, new Set());
  });

  tabs.forEach((tab) => {
    if (!isNormalTab(tab)) {
      return;
    }

    if (tab.id === undefined) {
      return;
    }

    const category = categoryByTabId.get(tab.id);
    const rule = GROUPING_RULES_BY_KEY.get(category);
    if (!rule) {
      return;
    }

    tabsByCategory.get(rule.key).push(tab.id);
    if (tab.groupId !== undefined && tab.groupId >= 0) {
      groupedTabIdsByCategory.get(rule.key).push(tab.id);
      groupIdsByCategory.get(rule.key).add(tab.groupId);

      if (!categoriesByGroupId.has(tab.groupId)) {
        categoriesByGroupId.set(tab.groupId, new Set());
      }
      categoriesByGroupId.get(tab.groupId).add(rule.key);
    }
  });

  for (const rule of GROUPING_RULES) {
    const tabIds = tabsByCategory.get(rule.key);
    const groupedTabIds = groupedTabIdsByCategory.get(rule.key);
    const groupIds = groupIdsByCategory.get(rule.key);

    if (tabIds.length < 2) {
      if (groupedTabIds.length > 0) {
        await chrome.tabs.ungroup(groupedTabIds);
      }
      continue;
    }

    const hasMixedGroup = Array.from(groupIds).some((groupId) => {
      const categories = categoriesByGroupId.get(groupId);
      return categories && categories.size > 1;
    });
    const hasSingleCleanGroup =
      groupIds.size === 1 && groupedTabIds.length === tabIds.length && !hasMixedGroup;

    let groupId;
    if (hasSingleCleanGroup) {
      groupId = groupIds.values().next().value;
    } else {
      if (groupedTabIds.length > 0) {
        await chrome.tabs.ungroup(groupedTabIds);
      }
      groupId = await chrome.tabs.group({ tabIds });
    }

    await chrome.tabGroups.update(groupId, {
      title: rule.title,
      color: rule.color,
      collapsed: false
    });
  }
}

async function resolveCategoryForTab(tab) {
  const host = extractHost(tab.url);
  if (!host) {
    return "other";
  }

  const matchedRule = findGroupingRuleForHost(host);
  if (matchedRule) {
    return matchedRule.key;
  }

  const settings = await getAISettings();
  if (!settings.enabled || !settings.apiKey) {
    return "other";
  }

  const cachedCategory = await getCachedCategory(host);
  if (cachedCategory) {
    return cachedCategory;
  }

  const aiCategory = await classifyWithOpenRouter(tab, host, settings);
  if (!aiCategory) {
    return "other";
  }

  await setCachedCategory(host, aiCategory, settings.maxCacheEntries);
  return aiCategory;
}

async function classifyWithOpenRouter(tab, host, settings) {
  const prompt = [
    "You are a tab classifier.",
    `Choose exactly one category from: ${AI_CATEGORY_KEYS.join(", ")}.`,
    "Return strict JSON only, like: {\"category\":\"work\"}.",
    "No explanation and no extra keys.",
    "Classify using title + hostname + URL.",
    `Title: ${tab.title || ""}`,
    `Hostname: ${host}`,
    `URL: ${tab.url || ""}`
  ].join("\n");

  try {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${settings.apiKey}`
      },
      body: JSON.stringify({
        model: settings.model,
        temperature: 0,
        max_tokens: 30,
        messages: [
          {
            role: "system",
            content:
              "Classify tabs into one allowed category. Always reply with valid JSON: {\"category\":\"<category>\"}."
          },
          { role: "user", content: prompt }
        ]
      })
    });

    if (!response.ok) {
      return null;
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content || "";
    return extractCategory(content);
  } catch {
    return null;
  }
}

function extractCategory(content) {
  if (!content || typeof content !== "string") {
    return null;
  }

  const normalized = content.trim().replace(/^```json\s*/i, "").replace(/^```/, "").replace(/```$/, "").trim();

  try {
    const parsed = JSON.parse(normalized);
    const candidate = normalizeCategoryKey(parsed?.category);
    if (candidate) {
      return candidate;
    }
  } catch {
    // fall through to pattern matching
  }

  const lower = normalized.toLowerCase();
  const matched = AI_CATEGORY_KEYS.find((key) => new RegExp(`\\b${escapeRegExp(key)}\\b`, "i").test(lower));
  return matched || null;
}

async function getAISettings() {
  await ensureRuntimeStateLoaded();
  return RUNTIME_STATE.settings;
}

async function getCachedCategory(host) {
  await ensureRuntimeStateLoaded();
  const entry = RUNTIME_STATE.classificationCache.get(host);
  if (!entry) {
    return null;
  }

  return normalizeCategoryKey(entry.category);
}

async function setCachedCategory(host, category, maxCacheEntries) {
  await ensureRuntimeStateLoaded();
  const normalizedCategory = normalizeCategoryKey(category);
  if (!normalizedCategory) {
    return;
  }

  if (RUNTIME_STATE.classificationCache.has(host)) {
    RUNTIME_STATE.classificationCache.delete(host);
  }

  RUNTIME_STATE.classificationCache.set(host, {
    category: normalizedCategory,
    updatedAt: Date.now()
  });

  pruneCache(maxCacheEntries);
  scheduleCachePersist();
}

function pruneCache(maxCacheEntries) {
  const limit = Number.isFinite(maxCacheEntries) ? Math.max(50, Math.floor(maxCacheEntries)) : DEFAULT_AI_SETTINGS.maxCacheEntries;
  while (RUNTIME_STATE.classificationCache.size > limit) {
    const oldestKey = RUNTIME_STATE.classificationCache.keys().next().value;
    RUNTIME_STATE.classificationCache.delete(oldestKey);
  }
}

function scheduleCachePersist() {
  if (RUNTIME_STATE.cacheSaveTimer) {
    clearTimeout(RUNTIME_STATE.cacheSaveTimer);
  }

  RUNTIME_STATE.cacheSaveTimer = setTimeout(async () => {
    RUNTIME_STATE.cacheSaveTimer = null;
    await chrome.storage.local.set({
      [STORAGE_KEYS.classificationCache]: serializeCache(RUNTIME_STATE.classificationCache)
    });
  }, CACHE_SAVE_DEBOUNCE_MS);
}

async function ensureRuntimeStateLoaded() {
  if (RUNTIME_STATE.initialized) {
    return;
  }

  const stored = await chrome.storage.local.get([STORAGE_KEYS.aiSettings, STORAGE_KEYS.classificationCache]);
  RUNTIME_STATE.settings = normalizeAISettings(stored[STORAGE_KEYS.aiSettings] || {});
  RUNTIME_STATE.classificationCache = deserializeCache(stored[STORAGE_KEYS.classificationCache] || {});
  RUNTIME_STATE.initialized = true;
}

function normalizeAISettings(raw) {
  return {
    enabled: Boolean(raw?.enabled),
    apiKey: typeof raw?.apiKey === "string" ? raw.apiKey.trim() : "",
    model: typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim() : DEFAULT_AI_SETTINGS.model,
    maxCacheEntries: Number.isFinite(raw?.maxCacheEntries)
      ? Math.max(50, Math.floor(raw.maxCacheEntries))
      : DEFAULT_AI_SETTINGS.maxCacheEntries
  };
}

function deserializeCache(raw) {
  const map = new Map();
  if (!raw || typeof raw !== "object") {
    return map;
  }

  Object.entries(raw).forEach(([host, value]) => {
    if (!host || typeof host !== "string") {
      return;
    }

    const category = normalizeCategoryKey(typeof value === "string" ? value : value?.category);
    if (!category) {
      return;
    }

    map.set(host, {
      category,
      updatedAt: typeof value?.updatedAt === "number" ? value.updatedAt : Date.now()
    });
  });

  return map;
}

function serializeCache(cacheMap) {
  const serialized = {};
  cacheMap.forEach((value, host) => {
    serialized[host] = {
      category: value.category,
      updatedAt: value.updatedAt
    };
  });

  return serialized;
}

function normalizeCategoryKey(category) {
  if (typeof category !== "string") {
    return null;
  }

  const normalized = category.trim().toLowerCase();
  return AI_CATEGORY_KEYS.includes(normalized) ? normalized : null;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getEntertainmentCategory(url) {
  const host = extractHost(url);
  if (!host) {
    return null;
  }

  const rule = ENTERTAINMENT_RULES.find((item) => matchesAny(host, item.matchers));
  return rule ? rule.key : null;
}

function findGroupingRuleForHost(host) {
  return GROUPING_RULES.find((rule) => matchesAny(host, rule.matchers));
}

function canonicalizeUrl(url) {
  const parsed = parseHttpUrl(url);
  return parsed ? parsed.href : null;
}

function extractHost(url) {
  const parsed = parseHttpUrl(url);
  return parsed ? parsed.hostname.toLowerCase() : null;
}

function matchesAny(host, patterns) {
  return patterns.some((pattern) => host === pattern || host.endsWith(`.${pattern}`) || host.includes(pattern));
}

function isNormalTab(tab) {
  return isManagedTab(tab, { allowPinned: false });
}

function isSearchableTab(tab) {
  return isManagedTab(tab, { allowPinned: true });
}

function isManagedTab(tab, { allowPinned }) {
  if (!tab || tab.windowId === undefined || tab.windowId < 0) {
    return false;
  }

  if (!allowPinned && tab.pinned) {
    return false;
  }

  return Boolean(extractHost(tab.url));
}

function parseHttpUrl(url) {
  if (!url || typeof url !== "string") {
    return null;
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

function compareTabs(a, b) {
  const hostA = extractHost(a.url) || "";
  const hostB = extractHost(b.url) || "";
  if (hostA !== hostB) {
    return hostA.localeCompare(hostB);
  }

  const titleA = (a.title || "").toLowerCase();
  const titleB = (b.title || "").toLowerCase();
  if (titleA !== titleB) {
    return titleA.localeCompare(titleB);
  }

  return (a.index ?? 0) - (b.index ?? 0);
}
