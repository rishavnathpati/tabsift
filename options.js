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
  testOpenRouterBtn: document.getElementById("testOpenRouterBtn"),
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
  ui.testOpenRouterBtn.addEventListener("click", testOpenRouter);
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

async function testOpenRouter() {
  const settings = normalizeSettings({
    enabled: ui.enabled.checked,
    apiKey: ui.apiKey.value,
    model: ui.model.value,
    maxCacheEntries: Number(ui.maxCacheEntries.value)
  });

  if (!settings.apiKey) {
    setStatus("Add an OpenRouter API key before testing.", true);
    return;
  }

  ui.testOpenRouterBtn.disabled = true;
  setStatus("Sending test request to OpenRouter…");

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
        max_tokens: 40,
        messages: [
          {
            role: "user",
            content:
              'Reply with valid JSON only, no markdown: {"ping":"pong"}. No other text.'
          }
        ]
      })
    });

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
      let message = `OpenRouter error (${response.status}): ${err}`;
      if (response.status === 404 && /no endpoints/i.test(String(err))) {
        message +=
          " Use the exact model id from openrouter.ai (example: qwen/qwen3.6-plus:free — not …-preview…).";
      }
      setStatus(message, true);
      return;
    }

    const content = (data?.choices?.[0]?.message?.content || "").trim();
    const looksLikePong = /"pong"/i.test(content) || /\bpong\b/i.test(content);

    if (looksLikePong) {
      setStatus("OpenRouter OK — the model returned a valid test reply.");
    } else if (content) {
      setStatus(
        `Connected, but the reply was unexpected. First part: ${content.slice(0, 100)}${content.length > 100 ? "…" : ""}`,
        false
      );
    } else {
      setStatus("Connected, but the response had no message content. Check the model id.", true);
    }
  } catch (err) {
    setStatus(`Request failed: ${err?.message || String(err)}`, true);
  } finally {
    ui.testOpenRouterBtn.disabled = false;
  }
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
