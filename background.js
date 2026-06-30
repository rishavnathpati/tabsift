import {
  STORAGE_KEYS,
  DEFAULT_AI_SETTINGS,
  DEFAULT_GROUPING_RULES,
  normalizeAISettings,
  normalizeGroupingRules,
  requestChatCompletion,
  readMessageContent
} from "./shared.js";

// Live sort rules. Seeded with the defaults, then replaced by the user's
// stored rules once runtime state loads (and on every storage change).
let groupingRules = normalizeGroupingRules(DEFAULT_GROUPING_RULES);

const ENTERTAINMENT_RULES = [
  { key: "youtube", matchers: ["youtube.com", "youtu.be"] },
  { key: "hotstar", matchers: ["hotstar.com", "disneyplus.com"] },
  { key: "primevideo", matchers: ["primevideo.com"] }
];

const DEBOUNCE_MS = 400;
const CACHE_SAVE_DEBOUNCE_MS = 1000;
const WINDOW_REORGANIZE_TIMERS = new Map();
// windowId -> { promise, rerun }: in-flight reorganize, used to serialize passes.
const WINDOW_REORGANIZE_LOCKS = new Map();
// Cap concurrent AI classification requests during a single reorganize so a
// fresh window full of unknown hosts doesn't fire dozens of calls at once.
const AI_CLASSIFY_CONCURRENCY = 4;
// Hosts classified per AI request — batching cuts calls dramatically on a fresh
// window full of unknown sites.
const AI_BATCH_SIZE = 16;
// Cached host→category classifications expire after this long and get re-asked.
const CACHE_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 30; // 30 days
// A host that classified as "other" (or whose classification failed) is not
// re-asked until this cooldown elapses, so unknown hosts aren't hammered on
// every reorganize.
const NEGATIVE_COOLDOWN_MS = 1000 * 60 * 60 * 6; // 6 hours
// Built-in rubric lines for the well-known categories. Custom categories the
// user adds get a generic description so the AI prompt always covers every key.
const CATEGORY_RUBRIC = {
  work: "engineering/productivity for jobs (code hosts, issue trackers, internal tools, SaaS dashboards, work calendars and scheduling e.g. Google Calendar).",
  mail: "email inboxes and webmail.",
  shopping: "browsing or buying products — e‑commerce, carts, checkout, marketplaces, brand stores, specialty retail (bikes, parts, gear), product listing/detail pages. Not news blogs unless it is clearly a store.",
  ai: "LLM/chat assistant products (ChatGPT-class, DeepSeek, Claude, Gemini, etc.).",
  entertainment: "streaming/video for leisure.",
  chat: "team chat (Slack-class), Discord.",
  social: "social networks, forums used socially.",
  docs: "documents, wikis, note tools, cloud file browsing when focused on docs.",
  news: "journalism, aggregators, topical articles."
};

// Derived from groupingRules; recomputed by rebuildDerivedFromRules() whenever
// the rules change so AI classification always matches the live categories.
let aiCategoryKeys = [];
let aiCategoryRegexes = [];
let openRouterSystemPrompt = "";

function buildSystemPrompt(keys) {
  const rubricLines = keys.map((key) => {
    if (key === "other") {
      return "- other: only when nothing else fits.";
    }
    const description = CATEGORY_RUBRIC[key] || `tabs that best fit the "${key}" category.`;
    return `- ${key}: ${description}`;
  });

  return [
    "You classify browser tabs into categories. Each tab gets exactly one category.",
    `Allowed keys: ${keys.join(", ")}.`,
    "",
    "Category rubric (pick the most specific match; prefer a real category over other):",
    ...rubricLines,
    "",
    "Reply with valid JSON only: a JSON array with one object per tab, each",
    '{"host":"<host>","category":"<key>"}. No markdown, no commentary, no extra keys.'
  ].join("\n");
}

function rebuildDerivedFromRules() {
  aiCategoryKeys = [...groupingRules.map((rule) => rule.key), "other"];
  aiCategoryRegexes = aiCategoryKeys.map(
    (key) => ({ key, regex: new RegExp(`\\b${escapeRegExp(key)}\\b`, "i") })
  );
  openRouterSystemPrompt = buildSystemPrompt(aiCategoryKeys);
}

rebuildDerivedFromRules();

const MAX_OMNIBOX_RESULTS = 8;
const RUNTIME_STATE = {
  initialized: false,
  settings: { ...DEFAULT_AI_SETTINGS },
  classificationCache: new Map(),
  cacheSaveTimer: null,
  lastAIError: null,
  lastAIErrorAt: 0
};
// Sentinel promise that prevents concurrent callers from racing through ensureRuntimeStateLoaded.
let _runtimeStateLoadPromise = null;

// ---------------------------------------------------------------------------
// Event listeners
// ---------------------------------------------------------------------------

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

  if (changes[STORAGE_KEYS.groupingRules]) {
    groupingRules = normalizeGroupingRules(changes[STORAGE_KEYS.groupingRules].newValue);
    rebuildDerivedFromRules();
    // Apply edited rules to already-open windows right away.
    scheduleReorganizeAllWindows();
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

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.action === "reorganizeAll") {
    reorganizeAllWindowsNow()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true; // keep channel open for async response
  }

  if (message.action === "getAIStatus") {
    sendResponse({ lastError: RUNTIME_STATE.lastAIError, lastErrorAt: RUNTIME_STATE.lastAIErrorAt });
    return false; // responded synchronously
  }
});

// ---------------------------------------------------------------------------
// Tab lifecycle
// ---------------------------------------------------------------------------

function processTabLifecycle(tab) {
  handleDuplicatePolicies(tab)
    .then((didCloseNewTab) => {
      if (!didCloseNewTab) {
        // Immediately snap the tab to its category slot so it never sits at the
        // "opener + 1" position for the full debounce duration.
        positionNewTab(tab).catch(() => {});
        scheduleReorganizeWindow(tab.windowId);
      }
    })
    .catch(() => {
      scheduleReorganizeWindow(tab.windowId);
    });
}

// Immediately move a tab to its category slot using fast domain-rule matching only.
// Called before the debounced full reorganize so the tab never visibly "jumps" later.
async function positionNewTab(tab) {
  if (!tab.id || !isNormalTab(tab)) return;

  const host = extractHost(tab.url);
  if (!host) return;

  await ensureRuntimeStateLoaded(); // custom rules may change the target slot

  const rule = findGroupingRuleForHost(host);
  if (!rule) return; // "other" category — full reorganize will place it at the end

  const category = rule.key;
  const allTabs = await chrome.tabs.query({ windowId: tab.windowId });

  // Single pass: count pinned tabs and bucket every other tab by category
  // (fast path: domain rules only — no AI lookups here).
  let pinnedCount = 0;
  const categoryCounts = new Map();
  for (const t of allTabs) {
    if (t.pinned) {
      pinnedCount += 1;
      continue;
    }
    if (t.id === tab.id || !isNormalTab(t)) continue;
    const key = findGroupingRuleForHost(extractHost(t.url) || "")?.key;
    if (key) {
      categoryCounts.set(key, (categoryCounts.get(key) || 0) + 1);
    }
  }

  // Sum the slots occupied by every category up to and including this one.
  let targetIndex = pinnedCount;
  for (const r of groupingRules) {
    targetIndex += categoryCounts.get(r.key) || 0;
    if (r.key === category) break;
  }

  try {
    await chrome.tabs.move(tab.id, { index: targetIndex });
  } catch {
    // Tab closed between query and move.
  }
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

  await handoffEntertainmentTabToExisting(tab, existing);

  return true;
}

// Shared helper: focus an existing tab (and optionally navigate it to a new URL).
async function focusExistingTab(existingTabId, existingWindowId, url = null) {
  const update = url !== null ? { url, active: true } : { active: true };
  await chrome.tabs.update(existingTabId, update);
  if (typeof existingWindowId === "number") {
    await chrome.windows.update(existingWindowId, { focused: true });
  }
}

async function handoffEntertainmentTabToExisting(newTab, existingTab) {
  if (!newTab.url || newTab.id === undefined || existingTab.id === undefined) {
    return;
  }

  await chrome.tabs.remove(newTab.id);
  await focusExistingTab(existingTab.id, existingTab.windowId, newTab.url);
}

async function closeTabAndFocusExisting(newTabId, existingTabId, existingWindowId) {
  await chrome.tabs.remove(newTabId);
  await focusExistingTab(existingTabId, existingWindowId);
}

// ---------------------------------------------------------------------------
// Window reorganization
// ---------------------------------------------------------------------------

async function reorganizeAllWindowsNow() {
  const windows = await chrome.windows.getAll({});
  await Promise.all(
    windows
      .filter((win) => typeof win.id === "number")
      .map((win) => reorganizeWindow(win.id))
  );
}

async function scheduleReorganizeAllWindows() {
  try {
    const windows = await chrome.windows.getAll({});
    windows.forEach((win) => {
      if (typeof win.id === "number") {
        scheduleReorganizeWindow(win.id);
      }
    });
  } catch {
    // Extension context may be unavailable during startup.
  }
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

// Serialize reorganizes per window: a scheduled pass, a manual "Sort Now", and
// the startup sweep can all target the same window. Overlapping passes would
// race on tab indices, so coalesce concurrent requests — if one is running,
// flag a single rerun to pick up whatever changed instead of interleaving.
async function reorganizeWindow(windowId) {
  const inFlight = WINDOW_REORGANIZE_LOCKS.get(windowId);
  if (inFlight) {
    inFlight.rerun = true;
    return inFlight.promise;
  }

  const state = { rerun: false };
  state.promise = (async () => {
    try {
      do {
        state.rerun = false;
        await reorganizeWindowOnce(windowId);
      } while (state.rerun);
    } finally {
      WINDOW_REORGANIZE_LOCKS.delete(windowId);
    }
  })();

  WINDOW_REORGANIZE_LOCKS.set(windowId, state);
  return state.promise;
}

async function reorganizeWindowOnce(windowId) {
  await ensureRuntimeStateLoaded(); // make sure custom rules are in effect
  const tabs = await chrome.tabs.query({ windowId });
  const normalTabs = tabs.filter(isNormalTab);

  if (normalTabs.length <= 1) {
    await ungroupAllManagedTabs(windowId, tabs);
    return;
  }

  const buckets = await buildBuckets(normalTabs);

  const targetOrder = [];

  groupingRules.forEach((rule) => {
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

    try {
      await chrome.tabs.move(tab.id, { index: pinnedTabs.length + i });
    } catch {
      // Tab was closed between query and move; skip it.
    }
  }

  await ungroupAllManagedTabs(windowId, tabs);
}

async function buildBuckets(tabs) {
  const buckets = new Map();
  groupingRules.forEach((rule) => buckets.set(rule.key, []));
  buckets.set("other", []);

  const settings = await getAISettings();
  const aiEnabled = Boolean(settings.enabled && settings.apiKey);

  const assignments = new Map(); // tab -> category
  const unknownHosts = new Map(); // host -> { info, tabs[] }

  // Phase 1: domain rules + cache. Collect hosts that still need the AI.
  for (const tab of tabs) {
    const host = extractHost(tab.url);
    if (!host) {
      assignments.set(tab, "other");
      continue;
    }

    const ruleKey = findGroupingRuleForHost(host)?.key;
    if (ruleKey) {
      assignments.set(tab, ruleKey);
      continue;
    }

    if (!aiEnabled) {
      assignments.set(tab, "other");
      continue;
    }

    const cached = lookupCachedCategory(host);
    if (cached) {
      assignments.set(tab, cached);
      continue;
    }

    let group = unknownHosts.get(host);
    if (!group) {
      group = { info: { host, title: tab.title || "", url: tab.url || "" }, tabs: [] };
      unknownHosts.set(host, group);
    }
    group.tabs.push(tab);
  }

  // Phase 2: classify the unknown hosts in batches, cache, and assign.
  if (unknownHosts.size > 0) {
    const classified = await classifyUnknownHosts([...unknownHosts.values()].map((g) => g.info), settings);
    for (const [host, group] of unknownHosts) {
      const category = classified.get(host) || "other";
      storeCachedCategory(host, category);
      group.tabs.forEach((tab) => assignments.set(tab, category));
    }
    pruneCache(settings.maxCacheEntries);
    scheduleCachePersist();
  }

  for (const tab of tabs) {
    const category = assignments.get(tab) || "other";
    buckets.get(buckets.has(category) ? category : "other").push(tab);
  }

  return buckets;
}

// Pass the already-fetched tabs snapshot to avoid a redundant chrome.tabs.query call.
async function ungroupAllManagedTabs(windowId, tabs = null) {
  const allTabs = tabs ?? (await chrome.tabs.query({ windowId }));
  const groupedIds = allTabs
    .filter(
      (tab) =>
        isNormalTab(tab) &&
        tab.id !== undefined &&
        tab.groupId !== undefined &&
        tab.groupId >= 0
    )
    .map((tab) => tab.id);

  if (groupedIds.length > 0) {
    try {
      await chrome.tabs.ungroup(groupedIds);
    } catch {
      // Batch ungroup failed (likely a stale ID); fall back to per-tab ungroup.
      await Promise.allSettled(groupedIds.map((id) => chrome.tabs.ungroup([id])));
    }
  }
}

// ---------------------------------------------------------------------------
// Omnibox search
// ---------------------------------------------------------------------------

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
    .map((tab) => {
      // Extract host once per tab; reused in both scoring and the suggestion label.
      const host = extractHost(tab.url) || "";
      return { tab, host, score: scoreTabForQuery(tab, host, tokens) };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }

      const indexA = a.tab.index ?? Number.MAX_SAFE_INTEGER;
      const indexB = b.tab.index ?? Number.MAX_SAFE_INTEGER;
      return indexA - indexB;
    })
    .slice(0, MAX_OMNIBOX_RESULTS)
    .map(({ tab, host }) => toOmniboxSuggestion(tab, host));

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
  // split(/\s+/) already produces trimmed tokens; no need for an extra .trim() pass.
  return value.toLowerCase().split(/\s+/).filter(Boolean);
}

function scoreTabForQuery(tab, host, tokens) {
  const title = (tab.title || "").toLowerCase();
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

function toOmniboxSuggestion(tab, host) {
  const title = sanitizeForOmnibox(tab.title || "Untitled");
  const hostLabel = sanitizeForOmnibox(host || "unknown-host");
  return {
    content: `tab:${tab.id}`,
    description: `${title} <dim>- ${hostLabel}</dim>`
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
  // chrome.tabs.get rejects (not returns null) when the tab no longer exists.
  try {
    const tab = await chrome.tabs.get(tabId);
    await chrome.tabs.update(tab.id, { active: true });
    if (typeof tab.windowId === "number") {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
  } catch {
    // Tab no longer exists or is inaccessible.
  }
}

// ---------------------------------------------------------------------------
// AI classification
// ---------------------------------------------------------------------------

// Classify a set of unique hosts, batched into AI_BATCH_SIZE-sized requests run
// with bounded concurrency. Returns a Map host -> category (real or "other").
async function classifyUnknownHosts(hostInfos, settings) {
  const chunks = chunkArray(hostInfos, AI_BATCH_SIZE);
  const chunkResults = await mapWithConcurrency(chunks, AI_CLASSIFY_CONCURRENCY, (chunk) =>
    classifyHostBatch(chunk, settings)
  );

  const result = new Map();
  chunkResults.forEach((map) => {
    if (map) {
      map.forEach((category, host) => result.set(host, category));
    }
  });
  return result;
}

// Classify one batch of hosts. Always returns a Map covering every host in the
// chunk — hosts the model omits or that fail to classify fall back to "other".
async function classifyHostBatch(chunk, settings) {
  const userContent = buildBatchUserContent(chunk);
  // ~28 tokens/host of JSON, plus headroom; capped so a huge batch can't blow up.
  const maxTokens = Math.min(2048, 64 + chunk.length * 28);

  let parsed = extractBatchCategories(await requestClassificationContent(settings, userContent, maxTokens), chunk);
  if (!parsed) {
    const retry = `${userContent}\n\nReturn ONLY a JSON array, one object per tab: [{"host":"<host>","category":"<key>"}]. Allowed keys: ${aiCategoryKeys.join(", ")}.`;
    parsed = extractBatchCategories(await requestClassificationContent(settings, retry, maxTokens), chunk);
  }

  const map = new Map();
  for (const item of chunk) {
    map.set(item.host, (parsed && parsed.get(item.host)) || "other");
  }
  return map;
}

function buildBatchUserContent(chunk) {
  const lines = chunk.map((item, i) =>
    `${i + 1}. host=${item.host} | title=${(item.title || "").slice(0, 160)} | url=${(item.url || "").slice(0, 200)}`
  );
  return [
    "Classify each browser tab below into exactly one allowed category.",
    `Allowed keys: ${aiCategoryKeys.join(", ")}.`,
    'Return ONLY a JSON array, one object per tab: [{"host":"<host>","category":"<key>"}].',
    "",
    "Tabs:",
    ...lines
  ].join("\n");
}

// Send one classification request, with a single 429 backoff retry. Returns the
// raw message content, or null on failure. Records/clears the surfaced AI error.
async function requestClassificationContent(settings, userContent, maxTokens) {
  const messages = [
    { role: "system", content: openRouterSystemPrompt },
    { role: "user", content: userContent }
  ];

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await requestChatCompletion(settings, messages, { maxTokens });

      if (response.status === 429 && attempt === 0) {
        await delay(Math.min(retryAfterMs(response) ?? 1500, 8000));
        continue;
      }

      if (!response.ok) {
        recordAIError(response.status === 429 ? "Rate limited (HTTP 429) — try again later" : `Provider returned HTTP ${response.status}`);
        return null;
      }

      const data = await response.json();
      clearAIError();
      return readMessageContent(data);
    } catch (err) {
      recordAIError(err?.name === "AbortError" ? "Request timed out" : err?.message || "Request failed");
      return null;
    }
  }

  return null;
}

// Tolerant parse of a batch reply into Map host -> category. Accepts a JSON
// array of {host,category}, or an object {host: category} / {host:{category}}.
// Returns null if nothing usable parses (caller then retries or falls back).
function extractBatchCategories(content, chunk) {
  const json = extractJsonBlock(content);
  if (!json) {
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }

  const hostsInChunk = new Set(chunk.map((item) => item.host));
  const byHost = new Map();
  const assign = (host, category) => {
    const h = typeof host === "string" ? host.trim().toLowerCase() : "";
    const c = normalizeCategoryKey(category);
    if (h && c && hostsInChunk.has(h)) {
      byHost.set(h, c);
    }
  };

  if (Array.isArray(parsed)) {
    parsed.forEach((item) => assign(item?.host, item?.category));
  } else if (parsed && typeof parsed === "object") {
    Object.entries(parsed).forEach(([host, value]) =>
      assign(host, typeof value === "string" ? value : value?.category)
    );
  } else {
    return null;
  }

  return byHost.size > 0 ? byHost : null;
}

// Pull the first JSON array (preferred) or object out of a reply, tolerating
// code fences and surrounding prose.
function extractJsonBlock(content) {
  if (!content || typeof content !== "string") {
    return null;
  }

  const stripped = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();

  const arrStart = stripped.indexOf("[");
  const arrEnd = stripped.lastIndexOf("]");
  if (arrStart !== -1 && arrEnd > arrStart) {
    return stripped.slice(arrStart, arrEnd + 1);
  }

  const objStart = stripped.indexOf("{");
  const objEnd = stripped.lastIndexOf("}");
  if (objStart !== -1 && objEnd > objStart) {
    return stripped.slice(objStart, objEnd + 1);
  }

  return null;
}

function recordAIError(message) {
  RUNTIME_STATE.lastAIError = message;
  RUNTIME_STATE.lastAIErrorAt = Date.now();
  setBadge("!", "#b42318");
}

function clearAIError() {
  RUNTIME_STATE.lastAIError = null;
  RUNTIME_STATE.lastAIErrorAt = 0;
  setBadge("", "");
}

function setBadge(text, color) {
  try {
    chrome.action.setBadgeText({ text });
    if (color) {
      chrome.action.setBadgeBackgroundColor({ color });
    }
  } catch {
    // action API unavailable in this context; ignore.
  }
}

function chunkArray(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

// ---------------------------------------------------------------------------
// Runtime state / cache
// ---------------------------------------------------------------------------

async function getAISettings() {
  await ensureRuntimeStateLoaded();
  return RUNTIME_STATE.settings;
}

// Synchronous cache read (callers ensure runtime state is loaded first).
// Positive categories live until the 30-day TTL applied at load; a cached
// "other" is only honored within NEGATIVE_COOLDOWN_MS, then re-asked.
function lookupCachedCategory(host) {
  const entry = RUNTIME_STATE.classificationCache.get(host);
  if (!entry) {
    return null;
  }

  const category = normalizeCategoryKey(entry.category);
  if (!category) {
    RUNTIME_STATE.classificationCache.delete(host);
    return null;
  }

  if (category !== "other") {
    return category;
  }

  if (Date.now() - entry.updatedAt < NEGATIVE_COOLDOWN_MS) {
    return "other";
  }

  RUNTIME_STATE.classificationCache.delete(host);
  return null;
}

// Synchronous cache write. Stores "other"/negative results too so the cooldown
// can suppress repeat lookups. Re-inserts to refresh LRU recency.
function storeCachedCategory(host, category) {
  const normalized = normalizeCategoryKey(category) || "other";
  RUNTIME_STATE.classificationCache.delete(host);
  RUNTIME_STATE.classificationCache.set(host, {
    category: normalized,
    updatedAt: Date.now()
  });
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

  RUNTIME_STATE.cacheSaveTimer = setTimeout(() => {
    RUNTIME_STATE.cacheSaveTimer = null;
    chrome.storage.local
      .set({ [STORAGE_KEYS.classificationCache]: serializeCache(RUNTIME_STATE.classificationCache) })
      .catch(() => {
        // Cache persist failed (e.g. storage full); will retry on next cache update.
      });
  }, CACHE_SAVE_DEBOUNCE_MS);
}

async function ensureRuntimeStateLoaded() {
  if (RUNTIME_STATE.initialized) {
    return;
  }
  // Use a single shared promise so concurrent callers don't issue redundant storage reads.
  if (!_runtimeStateLoadPromise) {
    _runtimeStateLoadPromise = (async () => {
      const stored = await chrome.storage.local.get([
        STORAGE_KEYS.aiSettings,
        STORAGE_KEYS.classificationCache,
        STORAGE_KEYS.groupingRules
      ]);
      RUNTIME_STATE.settings = normalizeAISettings(stored[STORAGE_KEYS.aiSettings] || {});
      RUNTIME_STATE.classificationCache = deserializeCache(stored[STORAGE_KEYS.classificationCache] || {});
      if (stored[STORAGE_KEYS.groupingRules] !== undefined) {
        groupingRules = normalizeGroupingRules(stored[STORAGE_KEYS.groupingRules]);
        rebuildDerivedFromRules();
      }
      RUNTIME_STATE.initialized = true;
    })();
  }
  await _runtimeStateLoadPromise;
}

function deserializeCache(raw) {
  const map = new Map();
  if (!raw || typeof raw !== "object") {
    return map;
  }

  const now = Date.now();
  Object.entries(raw).forEach(([host, value]) => {
    if (!host || typeof host !== "string") {
      return;
    }

    const category = normalizeCategoryKey(typeof value === "string" ? value : value?.category);
    if (!category) {
      return;
    }

    const updatedAt = typeof value?.updatedAt === "number" ? value.updatedAt : now;
    // Drop stale classifications so a site that changed purpose (or an early
    // misclassification) gets re-evaluated instead of being cached forever.
    if (now - updatedAt > CACHE_MAX_AGE_MS) {
      return;
    }

    map.set(host, { category, updatedAt });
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

// ---------------------------------------------------------------------------
// Pure utilities
// ---------------------------------------------------------------------------

// Run mapper over items with at most `limit` in flight at once, preserving
// input order in the result array.
async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  }

  const poolSize = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: poolSize }, worker));
  return results;
}

function normalizeCategoryKey(category) {
  if (typeof category !== "string") {
    return null;
  }

  const normalized = category.trim().toLowerCase();
  return aiCategoryKeys.includes(normalized) ? normalized : null;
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
  return groupingRules.find((rule) => matchesAny(host, rule.matchers));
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
  return patterns.some((pattern) => {
    if (pattern.endsWith(".")) {
      // Dot-suffix pattern (e.g. "amazon.") matches amazon.com, amazon.co.uk, www.amazon.com
      // but NOT famazon.com. Uses startsWith for root domains and includes for subdomains.
      return host.startsWith(pattern) || host.includes(`.${pattern}`);
    }
    return host === pattern || host.endsWith(`.${pattern}`);
  });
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

// Empty / "New tab" / loading titles sort before real strings in localeCompare,
// which pushed freshly opened tabs to the top of each host cluster. Real titles first.
function titlePlaceholderRank(title) {
  const t = (title || "").trim().toLowerCase();
  if (!t) return 2;
  if (t === "new tab" || t === "untitled") return 1;
  if (t.startsWith("loading")) return 1;
  return 0;
}

function compareTabs(a, b) {
  const hostA = extractHost(a.url) || "";
  const hostB = extractHost(b.url) || "";
  if (hostA !== hostB) {
    return hostA.localeCompare(hostB);
  }

  const rankA = titlePlaceholderRank(a.title);
  const rankB = titlePlaceholderRank(b.title);
  if (rankA !== rankB) {
    return rankA - rankB;
  }

  const titleA = (a.title || "").trim().toLowerCase();
  const titleB = (b.title || "").trim().toLowerCase();
  if (titleA !== titleB) {
    return titleA.localeCompare(titleB);
  }

  const idA = a.id ?? 0;
  const idB = b.id ?? 0;
  return idA - idB;
}
