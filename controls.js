// The on/off switch, "Sort tabs now" and the status summary. Shared by the
// toolbar popup and the settings page, which use the same element IDs.
import {
  STORAGE_KEYS,
  activeProvider,
  normalizeAISettings,
  normalizeGroupingRules
} from "./shared.js";

const el = (id) => document.getElementById(id);
let automationEnabled = true;

export function initQuickPanel() {
  el("powerBtn").addEventListener("click", togglePower);
  el("sortNowBtn").addEventListener("click", sortAllTabs);
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.action === "statusChanged") {
      renderSummary();
    }
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    const relevant = [STORAGE_KEYS.automationEnabled, STORAGE_KEYS.aiSettings, STORAGE_KEYS.groupingRules];
    if (area === "local" && relevant.some((key) => key in changes)) {
      renderSummary();
    }
  });
  return renderSummary();
}

export async function renderSummary() {
  const [stored, status] = await Promise.all([
    chrome.storage.local.get([STORAGE_KEYS.automationEnabled, STORAGE_KEYS.aiSettings, STORAGE_KEYS.groupingRules]),
    chrome.runtime.sendMessage({ action: "getStatus" }).catch(() => ({}))
  ]);

  automationEnabled = stored[STORAGE_KEYS.automationEnabled] !== false;
  document.body.dataset.automation = automationEnabled ? "on" : "off";
  el("powerState").textContent = automationEnabled ? "Auto-sort is on" : "Auto-sort is paused";
  el("powerDetail").textContent = automationEnabled
    ? "New tabs are sorted and duplicates closed."
    : "Tabs stay where you put them.";
  el("powerBtn").textContent = automationEnabled ? "Turn off" : "Turn on";
  el("powerBtn").classList.toggle("button--primary", !automationEnabled);
  el("powerBtn").classList.toggle("button--secondary", automationEnabled);

  const ruleCount = normalizeGroupingRules(stored[STORAGE_KEYS.groupingRules]).length;
  el("categoryCount").textContent = `${ruleCount} ${ruleCount === 1 ? "category" : "categories"}`;

  const settings = normalizeAISettings(stored[STORAGE_KEYS.aiSettings]);
  const aiState = el("aiState");
  aiState.textContent = settings.enabled ? `AI: ${activeProvider(settings).label}` : "AI off";
  aiState.dataset.state = !settings.enabled ? "off" : status?.lastError ? "error" : "on";

  const aiError = el("aiError");
  if (aiError) {
    aiError.textContent = settings.enabled && status?.lastError
      ? `AI sorting failed ${timeAgo(status.lastErrorAt)} with ${status.lastErrorModel}: ${status.lastError}`
      : "";
  }
  return status;
}

function timeAgo(timestamp) {
  const minutes = Math.round((Date.now() - timestamp) / 60000);
  if (minutes < 1) {
    return "just now";
  }
  return minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
}

async function togglePower() {
  const button = el("powerBtn");
  button.disabled = true;
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.automationEnabled]: !automationEnabled });
    await renderSummary();
  } finally {
    button.disabled = false;
  }
}

async function sortAllTabs() {
  const button = el("sortNowBtn");
  button.disabled = true;
  setSortStatus("Sorting tabs…", "pending");
  try {
    const result = await chrome.runtime.sendMessage({ action: "reorganizeAll" });
    if (!result?.ok) {
      throw new Error(result?.error || "The background worker could not sort the tabs.");
    }
    setSortStatus("Tabs sorted.");
    renderSummary(); // a sort may have hit (or cleared) an AI error
  } catch (err) {
    setSortStatus(`Sort failed: ${err?.message || String(err)}`, "error");
  } finally {
    button.disabled = false;
  }
}

function setSortStatus(message, kind = "") {
  const status = el("sortStatus");
  status.textContent = message;
  status.classList.toggle("status--error", kind === "error");
  status.classList.toggle("status--pending", kind === "pending");
}
