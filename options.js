import {
  STORAGE_KEYS,
  DEFAULT_GROUPING_RULES,
  normalizeAISettings,
  normalizeGroupingRules,
  requestChatCompletion,
  readMessageContent
} from "./shared.js";

const PROVIDER_DEFAULTS = {
  openrouter: {
    apiBaseUrl: "https://openrouter.ai/api/v1",
    modelPlaceholder: "meta-llama/llama-3.1-8b-instruct:free",
    modelHint: "Copy exact model ID from openrouter.ai/models — free models end in <code>:free</code>."
  },
  custom: {
    apiBaseUrl: "",
    modelPlaceholder: "glm-4.7-flash",
    modelHint: "Z.AI examples: <code>glm-4.7-flash</code> · <code>glm-4.7</code> · <code>glm-5.1</code>"
  }
};

const ui = {
  enabled: document.getElementById("enabled"),
  provider: document.getElementById("provider"),
  sectionOpenrouter: document.getElementById("section-openrouter"),
  sectionCustom: document.getElementById("section-custom"),
  apiKey: document.getElementById("apiKey"),
  apiBaseUrl: document.getElementById("apiBaseUrl"),
  model: document.getElementById("model"),
  modelHint: document.getElementById("model-hint"),
  maxCacheEntries: document.getElementById("maxCacheEntries"),
  sortNowBtn: document.getElementById("sortNowBtn"),
  saveBtn: document.getElementById("saveBtn"),
  testBtn: document.getElementById("testBtn"),
  clearCacheBtn: document.getElementById("clearCacheBtn"),
  status: document.getElementById("status"),
  aiHealth: document.getElementById("aiHealth"),
  rulesList: document.getElementById("rulesList"),
  addRuleBtn: document.getElementById("addRuleBtn"),
  saveRulesBtn: document.getElementById("saveRulesBtn"),
  resetRulesBtn: document.getElementById("resetRulesBtn"),
  rulesStatus: document.getElementById("rulesStatus")
};

init().catch((err) => {
  console.error("AutoGroup: failed to load settings", err);
  setStatus("Could not load settings.", true);
});

async function init() {
  // Fail fast with a clear message if the HTML is stale (extension not reloaded after update).
  const missing = Object.entries(ui).filter(([, el]) => el === null).map(([k]) => k);
  if (missing.length > 0) {
    throw new Error(`Reload the extension — missing DOM elements: ${missing.join(", ")}`);
  }

  const stored = await chrome.storage.local.get([STORAGE_KEYS.aiSettings]);
  const settings = normalizeAISettings(stored[STORAGE_KEYS.aiSettings] || {});

  ui.enabled.checked = settings.enabled;
  ui.provider.value = settings.provider;
  ui.apiKey.value = settings.apiKey;
  ui.apiBaseUrl.value = settings.provider === "custom" ? settings.apiBaseUrl : "";
  ui.model.value = settings.model;
  ui.maxCacheEntries.value = String(settings.maxCacheEntries);

  updateProviderUI();

  const storedRules = await chrome.storage.local.get([STORAGE_KEYS.groupingRules]);
  renderRules(normalizeGroupingRules(storedRules[STORAGE_KEYS.groupingRules]));

  showAIHealth();

  ui.provider.addEventListener("change", updateProviderUI);
  ui.sortNowBtn.addEventListener("click", sortAllTabs);
  ui.saveBtn.addEventListener("click", saveSettings);
  ui.testBtn.addEventListener("click", testConnection);
  ui.clearCacheBtn.addEventListener("click", clearCache);
  ui.addRuleBtn.addEventListener("click", addRule);
  ui.saveRulesBtn.addEventListener("click", saveRules);
  ui.resetRulesBtn.addEventListener("click", resetRules);
}

function updateProviderUI() {
  const isCustom = ui.provider.value === "custom";
  ui.sectionOpenrouter.style.display = isCustom ? "none" : "block";
  ui.sectionCustom.style.display = isCustom ? "block" : "none";

  const defaults = PROVIDER_DEFAULTS[isCustom ? "custom" : "openrouter"];
  ui.model.placeholder = defaults.modelPlaceholder;
  ui.modelHint.innerHTML = defaults.modelHint;
}

function getFormSettings() {
  const provider = ui.provider.value === "custom" ? "custom" : "openrouter";
  const rawApiBaseUrl = provider === "custom" ? ui.apiBaseUrl.value : "";
  return normalizeAISettings({
    enabled: ui.enabled.checked,
    provider,
    apiKey: ui.apiKey.value,
    apiBaseUrl: rawApiBaseUrl,
    model: ui.model.value,
    maxCacheEntries: Number(ui.maxCacheEntries.value)
  });
}

async function sortAllTabs() {
  ui.sortNowBtn.disabled = true;
  setStatus("Sorting tabs…");
  try {
    await chrome.runtime.sendMessage({ action: "reorganizeAll" });
    setStatus("Tabs sorted.");
    showAIHealth(); // a sort may have hit (or cleared) an AI error
  } catch (err) {
    setStatus(`Sort failed: ${err?.message || String(err)}`, true);
  } finally {
    ui.sortNowBtn.disabled = false;
  }
}

// Pull the worker's last AI classification error (if any) and surface it.
async function showAIHealth() {
  try {
    const status = await chrome.runtime.sendMessage({ action: "getAIStatus" });
    if (status?.lastError) {
      const when = status.lastErrorAt ? ` (${new Date(status.lastErrorAt).toLocaleString()})` : "";
      ui.aiHealth.textContent = `Last AI classification error: ${status.lastError}${when}`;
      ui.aiHealth.classList.add("status--error");
    } else {
      ui.aiHealth.textContent = "";
      ui.aiHealth.classList.remove("status--error");
    }
  } catch {
    // Worker asleep or messaging unavailable; leave the line blank.
  }
}

async function saveSettings() {
  const settings = getFormSettings();
  await chrome.storage.local.set({ [STORAGE_KEYS.aiSettings]: settings });
  setStatus("Settings saved.");
}

async function clearCache() {
  await chrome.storage.local.set({ [STORAGE_KEYS.classificationCache]: {} });
  setStatus("AI host cache cleared.");
}

async function testConnection() {
  const settings = getFormSettings();

  if (!settings.apiKey) {
    setStatus("Add an API key before testing.", true);
    return;
  }

  ui.testBtn.disabled = true;
  setStatus("Sending test request…");

  try {
    const response = await requestChatCompletion(settings, [
      {
        role: "user",
        content: 'Reply with valid JSON only, no markdown: {"ping":"pong"}. No other text.'
      }
    ]);

    const rawText = await response.text();
    let data = {};
    try {
      data = JSON.parse(rawText);
    } catch {
      data = {};
    }

    if (!response.ok) {
      const err =
        (typeof data?.error === "string" ? data.error : data?.error?.message) ||
        data?.message ||
        rawText.slice(0, 200) ||
        response.statusText;
      let message = `Error (${response.status}): ${err}`;
      if (response.status === 404 && /no endpoints/i.test(String(err))) {
        message += " — check the model ID matches your provider's exact format.";
      }
      setStatus(message, true);
      return;
    }

    const content = readMessageContent(data).trim();
    const looksLikePong = /"pong"/i.test(content) || /\bpong\b/i.test(content);

    if (looksLikePong) {
      setStatus("Connection OK — model replied correctly.");
    } else if (content) {
      setStatus(
        `Connected, but reply was unexpected: ${content.slice(0, 100)}${content.length > 100 ? "…" : ""}`,
        false
      );
    } else {
      setStatus("Connected, but response had no content. Check the model ID.", true);
    }
  } catch (err) {
    const message = err?.name === "AbortError"
      ? "Request timed out — check the endpoint URL and your network."
      : `Request failed: ${err?.message || String(err)}`;
    setStatus(message, true);
  } finally {
    ui.testBtn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Grouping rules editor
// ---------------------------------------------------------------------------

function rowMatchersText(row) {
  if (typeof row.matchersText === "string") {
    return row.matchersText;
  }
  return Array.isArray(row.matchers) ? row.matchers.join(", ") : "";
}

function renderRules(rows) {
  ui.rulesList.textContent = "";
  rows.forEach((row, index) => {
    ui.rulesList.appendChild(buildRuleRow(row, index, rows.length));
  });
}

function buildRuleRow(row, index, total) {
  const wrap = document.createElement("div");
  wrap.className = "rule";

  const head = document.createElement("div");
  head.className = "rule-head";

  const keyInput = document.createElement("input");
  keyInput.type = "text";
  keyInput.className = "rule-key";
  keyInput.placeholder = "category key (e.g. work)";
  keyInput.value = row.key || "";

  const controls = document.createElement("div");
  controls.className = "rule-controls";
  controls.append(
    makeControl("↑", "Move up", index === 0, () => moveRule(index, -1)),
    makeControl("↓", "Move down", index === total - 1, () => moveRule(index, 1)),
    makeControl("✕", "Remove category", false, () => removeRule(index), "rule-remove")
  );

  head.append(keyInput, controls);

  const matchers = document.createElement("textarea");
  matchers.className = "rule-matchers";
  matchers.rows = 2;
  matchers.placeholder = "github.com, gitlab.com, jira.";
  matchers.value = rowMatchersText(row);

  wrap.append(head, matchers);
  return wrap;
}

function makeControl(label, title, disabled, onClick, extraClass = "") {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = label;
  btn.title = title;
  btn.disabled = disabled;
  if (extraClass) {
    btn.classList.add(extraClass);
  }
  btn.addEventListener("click", onClick);
  return btn;
}

// Read the current editor rows verbatim (unparsed) so in-progress edits survive
// structural changes like add/remove/reorder.
function readFormRules() {
  return Array.from(ui.rulesList.querySelectorAll(".rule")).map((el) => ({
    key: el.querySelector(".rule-key").value,
    matchersText: el.querySelector(".rule-matchers").value
  }));
}

function addRule() {
  const rows = readFormRules();
  rows.push({ key: "", matchersText: "" });
  renderRules(rows);
}

function removeRule(index) {
  const rows = readFormRules();
  rows.splice(index, 1);
  renderRules(rows);
}

function moveRule(index, delta) {
  const rows = readFormRules();
  const target = index + delta;
  if (target < 0 || target >= rows.length) {
    return;
  }
  [rows[index], rows[target]] = [rows[target], rows[index]];
  renderRules(rows);
}

function splitMatchers(text) {
  return text.split(/[\s,]+/).map((m) => m.trim()).filter(Boolean);
}

// Validate editor rows into storable rules, counting how many incomplete rows
// were dropped so the user gets honest feedback.
function cleanRules(rows) {
  const seenKeys = new Set();
  const cleaned = [];
  let skipped = 0;

  for (const row of rows) {
    const key = row.key.trim().toLowerCase();
    const matchers = [...new Set(splitMatchers(row.matchersText).map((m) => m.toLowerCase()))];

    if (!key || key === "other" || seenKeys.has(key) || matchers.length === 0) {
      if (key || matchers.length > 0) {
        skipped += 1; // had partial content but isn't a valid rule
      }
      continue;
    }

    seenKeys.add(key);
    cleaned.push({ key, matchers });
  }

  return { cleaned, skipped };
}

async function saveRules() {
  const { cleaned, skipped } = cleanRules(readFormRules());

  if (cleaned.length === 0) {
    setRulesStatus("Add at least one category with a key and at least one domain.", true);
    return;
  }

  await chrome.storage.local.set({ [STORAGE_KEYS.groupingRules]: cleaned });
  renderRules(cleaned);

  if (skipped > 0) {
    const noun = skipped === 1 ? "category was" : "categories were";
    setRulesStatus(`Rules saved. ${skipped} incomplete ${noun} skipped (blank, duplicate, or reserved key, or no domains).`);
  } else {
    setRulesStatus("Rules saved and applied.");
  }
}

async function resetRules() {
  const defaults = normalizeGroupingRules(DEFAULT_GROUPING_RULES);
  await chrome.storage.local.set({ [STORAGE_KEYS.groupingRules]: defaults });
  renderRules(defaults);
  setRulesStatus("Reset to default rules.");
}

function setRulesStatus(message, isError = false) {
  ui.rulesStatus.textContent = message;
  ui.rulesStatus.classList.toggle("status--error", isError);
}

function setStatus(message, isError = false) {
  ui.status.textContent = message;
  ui.status.classList.toggle("status--error", isError);
}
