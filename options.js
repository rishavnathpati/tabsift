import {
  STORAGE_KEYS,
  normalizeAISettings,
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
  status: document.getElementById("status")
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

  ui.provider.addEventListener("change", updateProviderUI);
  ui.sortNowBtn.addEventListener("click", sortAllTabs);
  ui.saveBtn.addEventListener("click", saveSettings);
  ui.testBtn.addEventListener("click", testConnection);
  ui.clearCacheBtn.addEventListener("click", clearCache);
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
  } catch (err) {
    setStatus(`Sort failed: ${err?.message || String(err)}`, true);
  } finally {
    ui.sortNowBtn.disabled = false;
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

function setStatus(message, isError = false) {
  ui.status.textContent = message;
  ui.status.classList.toggle("status--error", isError);
}
