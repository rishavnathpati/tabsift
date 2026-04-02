const STORAGE_KEYS = {
  aiSettings: "aiSettings",
  classificationCache: "classificationCache"
};

const DEFAULT_SETTINGS = {
  enabled: false,
  apiKey: "",
  model: "meta-llama/llama-3.1-8b-instruct:free",
  maxCacheEntries: 500
};

const ui = {
  enabled: document.getElementById("enabled"),
  apiKey: document.getElementById("apiKey"),
  model: document.getElementById("model"),
  maxCacheEntries: document.getElementById("maxCacheEntries"),
  saveBtn: document.getElementById("saveBtn"),
  clearCacheBtn: document.getElementById("clearCacheBtn"),
  status: document.getElementById("status")
};

init().catch(() => {
  setStatus("Could not load settings.", true);
});

async function init() {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.aiSettings]);
  const settings = normalizeSettings(stored[STORAGE_KEYS.aiSettings] || {});

  ui.enabled.checked = settings.enabled;
  ui.apiKey.value = settings.apiKey;
  ui.model.value = settings.model;
  ui.maxCacheEntries.value = String(settings.maxCacheEntries);

  ui.saveBtn.addEventListener("click", saveSettings);
  ui.clearCacheBtn.addEventListener("click", clearCache);
}

async function saveSettings() {
  const settings = normalizeSettings({
    enabled: ui.enabled.checked,
    apiKey: ui.apiKey.value,
    model: ui.model.value,
    maxCacheEntries: Number(ui.maxCacheEntries.value)
  });

  await chrome.storage.local.set({
    [STORAGE_KEYS.aiSettings]: settings
  });

  setStatus("Settings saved.");
}

async function clearCache() {
  await chrome.storage.local.set({
    [STORAGE_KEYS.classificationCache]: {}
  });
  setStatus("AI host cache cleared.");
}

function normalizeSettings(raw) {
  return {
    enabled: Boolean(raw?.enabled),
    apiKey: typeof raw?.apiKey === "string" ? raw.apiKey.trim() : DEFAULT_SETTINGS.apiKey,
    model: typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim() : DEFAULT_SETTINGS.model,
    maxCacheEntries: Number.isFinite(raw?.maxCacheEntries)
      ? Math.min(5000, Math.max(50, Math.floor(raw.maxCacheEntries)))
      : DEFAULT_SETTINGS.maxCacheEntries
  };
}

function setStatus(message, isError = false) {
  ui.status.textContent = message;
  ui.status.style.color = isError ? "#b42318" : "#5c667a";
}
