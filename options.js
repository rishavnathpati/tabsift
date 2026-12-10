import {
  STORAGE_KEYS,
  AI_PROVIDERS,
  DEFAULT_GROUPING_RULES,
  normalizeAISettings,
  normalizeGroupingRules,
  normalizeMatcher,
  activeProvider,
  providerProblem,
  complete,
  listModels,
  callNativeHost
} from "./shared.js";
import { initQuickPanel } from "./controls.js";

// Copy for each provider. Endpoints and default models live in shared.js.
const PROVIDER_UI = {
  "claude-code": {
    modelHint: "Blank uses haiku, the fastest. Any model Claude Code accepts works, such as sonnet."
  },
  codex: {
    modelPlaceholder: "Codex default",
    modelHint: "Blank uses Codex's default model. Codex is slower: about 10 seconds per batch of tabs."
  },
  openrouter: {
    keyPlaceholder: "sk-or-…",
    keyUrl: "https://openrouter.ai/keys",
    modelHint: "openrouter/free picks an available free model for you. Load models lists every free one."
  },
  gemini: {
    keyPlaceholder: "Paste a Google AI Studio key",
    keyUrl: "https://aistudio.google.com/apikey",
    modelHint: "Load models lists the models your key can use."
  },
  custom: {
    keyPlaceholder: "Paste the provider's API key",
    modelPlaceholder: "Exact model ID",
    modelHint: "Use the exact model ID your endpoint expects."
  }
};

const ui = {
  versionLabel: document.getElementById("versionLabel"),
  enabled: document.getElementById("enabled"),
  aiFields: document.getElementById("aiFields"),
  providerPicker: document.querySelector(".provider-picker"),
  connectionTitle: document.getElementById("connectionTitle"),
  helperRow: document.getElementById("helperRow"),
  helperStatus: document.getElementById("helperStatus"),
  helperSetup: document.getElementById("helperSetup"),
  installCommand: document.getElementById("installCommand"),
  copyCommandBtn: document.getElementById("copyCommandBtn"),
  recheckHelperBtn: document.getElementById("recheckHelperBtn"),
  keyRow: document.getElementById("keyRow"),
  baseUrlRow: document.getElementById("baseUrlRow"),
  apiBaseUrl: document.getElementById("apiBaseUrl"),
  apiKey: document.getElementById("apiKey"),
  toggleApiKeyBtn: document.getElementById("toggleApiKeyBtn"),
  keyWarning: document.getElementById("keyWarning"),
  keyHint: document.getElementById("keyHint"),
  model: document.getElementById("model"),
  modelOptions: document.getElementById("modelOptions"),
  modelToggle: document.getElementById("modelToggle"),
  loadModelsBtn: document.getElementById("loadModelsBtn"),
  modelHint: document.getElementById("modelHint"),
  maxCacheEntries: document.getElementById("maxCacheEntries"),
  testBtn: document.getElementById("testBtn"),
  clearCacheBtn: document.getElementById("clearCacheBtn"),
  status: document.getElementById("status"),
  rulesList: document.getElementById("rulesList"),
  addRuleBtn: document.getElementById("addRuleBtn"),
  saveRulesBtn: document.getElementById("saveRulesBtn"),
  resetRulesBtn: document.getElementById("resetRulesBtn"),
  rulesStatus: document.getElementById("rulesStatus")
};

// AI settings being edited, with a key/model per provider. Saved as a whole.
let draft = normalizeAISettings({});
let savedSettingsJson = "";
// Model IDs from the last "Load models" for the current provider.
let loadedModels = [];

init().catch((err) => {
  console.error("Tabsift: failed to load settings", err);
  setStatus(`Could not load settings: ${err?.message || String(err)}`, "error");
});

async function init() {
  // Fail fast with a clear message if the HTML is stale (extension not reloaded after update).
  const missing = Object.entries(ui).filter(([, el]) => el === null).map(([k]) => k);
  if (missing.length > 0) {
    throw new Error(`Reload the extension — missing DOM elements: ${missing.join(", ")}`);
  }

  showPane();
  window.addEventListener("hashchange", showPane);
  ui.versionLabel.textContent = `Version ${chrome.runtime.getManifest().version}`;

  const stored = await chrome.storage.local.get([STORAGE_KEYS.aiSettings, STORAGE_KEYS.groupingRules]);
  draft = normalizeAISettings(stored[STORAGE_KEYS.aiSettings]);

  ui.enabled.checked = draft.enabled;
  ui.maxCacheEntries.value = String(draft.maxCacheEntries);
  ui.installCommand.textContent = `node native-host/install.mjs ${chrome.runtime.id}`;
  renderProviderFields();
  updateAIEnabledUI();
  savedSettingsJson = JSON.stringify(draft);
  renderRules(normalizeGroupingRules(stored[STORAGE_KEYS.groupingRules]));
  setRulesDirty(false);

  // AI settings save as soon as a choice is made; text fields save when
  // they lose focus, so a half-typed key never reaches the background.
  ui.enabled.addEventListener("change", () => {
    updateAIEnabledUI();
    saveSettings();
  });
  ui.providerPicker.addEventListener("change", (event) => {
    draft.provider = event.target.value;
    renderProviderFields();
    saveSettings();
  });
  ui.aiFields.addEventListener("input", (event) => {
    if (event.target.name !== "provider") {
      readFieldsIntoDraft();
      updateKeyWarning();
    }
  });
  ui.aiFields.addEventListener("change", (event) => {
    if (event.target.name !== "provider") {
      saveSettings();
    }
  });
  window.addEventListener("pagehide", saveSettings);
  window.addEventListener("beforeunload", (event) => {
    if (!ui.saveRulesBtn.disabled) {
      event.preventDefault();
    }
  });
  ui.toggleApiKeyBtn.addEventListener("click", toggleApiKeyVisibility);
  ui.loadModelsBtn.addEventListener("click", loadModels);
  initModelPicker();
  ui.copyCommandBtn.addEventListener("click", copyInstallCommand);
  ui.recheckHelperBtn.addEventListener("click", checkHelper);
  ui.testBtn.addEventListener("click", testConnection);
  ui.clearCacheBtn.addEventListener("click", clearCache);
  ui.rulesList.addEventListener("input", markRulesDirty);
  ui.addRuleBtn.addEventListener("click", addRule);
  ui.saveRulesBtn.addEventListener("click", saveRules);
  ui.resetRulesBtn.addEventListener("click", resetRules);

  await initQuickPanel();
}

function showPane() {
  const panes = [...document.querySelectorAll(".pane")];
  const requested = location.hash.slice(1);
  const name = panes.some((pane) => pane.dataset.pane === requested) ? requested : "general";
  for (const pane of panes) {
    pane.hidden = pane.dataset.pane !== name;
  }
  for (const link of document.querySelectorAll(".nav-item")) {
    if (link.dataset.pane === name) {
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }
  }
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------------------
// AI provider form
// ---------------------------------------------------------------------------

function renderProviderFields() {
  const id = draft.provider;
  const definition = AI_PROVIDERS[id];
  const copy = PROVIDER_UI[id];
  const entry = draft.providers[id];
  const isCli = definition.kind === "cli";

  ui.providerPicker.querySelector(`input[value="${id}"]`).checked = true;
  ui.connectionTitle.textContent = definition.label;
  ui.helperRow.hidden = !isCli;
  ui.keyRow.hidden = isCli;
  ui.baseUrlRow.hidden = id !== "custom";
  if (!isCli) {
    ui.helperSetup.hidden = true;
  }
  ui.loadModelsBtn.hidden = isCli;

  ui.apiBaseUrl.value = entry.apiBaseUrl;
  ui.apiKey.value = entry.apiKey;
  ui.apiKey.placeholder = copy.keyPlaceholder || "";
  ui.keyHint.replaceChildren(...keyHintNodes(copy.keyUrl));
  ui.model.value = entry.model;
  ui.model.placeholder = definition.defaultModel || copy.modelPlaceholder || "";
  ui.modelHint.textContent = copy.modelHint;
  loadedModels = [];
  ui.modelToggle.hidden = true;
  closeModelList();
  updateKeyWarning();

  if (isCli) {
    checkHelper();
  }
}

function keyHintNodes(url) {
  if (!url) {
    return ["Stored only in this browser."];
  }
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noreferrer";
  link.textContent = new URL(url).host + new URL(url).pathname;
  return ["Get a key at ", link, ". Stored only in this browser."];
}

function readFieldsIntoDraft() {
  const entry = draft.providers[draft.provider];
  entry.apiKey = ui.apiKey.value.trim();
  entry.model = ui.model.value.trim();
  if (draft.provider === "custom") {
    entry.apiBaseUrl = ui.apiBaseUrl.value.trim().replace(/\/+$/, "");
  }
}

function updateKeyWarning() {
  const provider = activeProvider(draft);
  const looksWrong = Boolean(provider.keyPrefix && provider.apiKey && !provider.apiKey.startsWith(provider.keyPrefix));
  ui.keyWarning.hidden = !looksWrong;
  ui.keyWarning.textContent = looksWrong
    ? `${provider.label} keys start with "${provider.keyPrefix}". This one looks like it's from another service.`
    : "";
}

function updateAIEnabledUI() {
  ui.aiFields.disabled = !ui.enabled.checked;
}

function toggleApiKeyVisibility() {
  const reveal = ui.apiKey.type === "password";
  ui.apiKey.type = reveal ? "text" : "password";
  ui.toggleApiKeyBtn.textContent = reveal ? "Hide" : "Show";
  ui.toggleApiKeyBtn.setAttribute("aria-label", `${reveal ? "Hide" : "Show"} API key`);
}

async function checkHelper() {
  const id = draft.provider;
  const { label, cli } = AI_PROVIDERS[id];
  ui.recheckHelperBtn.disabled = true;
  setStatusElement(ui.helperStatus, "Checking the local helper…", "pending");

  const reply = await callNativeHost({ type: "status" }, 5000);
  ui.recheckHelperBtn.disabled = false;
  if (draft.provider !== id) {
    return; // switched providers while waiting
  }

  if (!reply.ok) {
    setStatusElement(ui.helperStatus, reply.notInstalled ? "The local helper isn't set up yet." : reply.error, "error");
    ui.helperSetup.hidden = false;
  } else if (!reply.clis?.[cli]) {
    setStatusElement(
      ui.helperStatus,
      `The helper is installed but can't find the "${cli}" command. Install ${label}, sign in, then run the setup command again.`,
      "error"
    );
    ui.helperSetup.hidden = false;
  } else {
    setStatusElement(ui.helperStatus, `Helper ready and ${label} found. Test connection checks that you're signed in.`);
    ui.helperSetup.hidden = true;
  }
}

async function copyInstallCommand() {
  try {
    await navigator.clipboard.writeText(ui.installCommand.textContent);
    ui.copyCommandBtn.textContent = "Copied";
  } catch {
    ui.copyCommandBtn.textContent = "Select and copy";
  }
  setTimeout(() => {
    ui.copyCommandBtn.textContent = "Copy";
  }, 1600);
}

async function loadModels() {
  const provider = activeProvider(draft);
  if (!provider.apiBaseUrl) {
    setStatus("Add an API base URL first.", "error");
    return;
  }

  ui.loadModelsBtn.disabled = true;
  setStatus("Loading models…", "pending");
  try {
    const models = await listModels(provider);
    if (draft.provider !== provider.id) {
      return; // switched providers while waiting
    }
    loadedModels = models;
    ui.modelToggle.hidden = models.length === 0;
    if (models.length === 0) {
      setStatus("The provider returned no models.", "error");
    } else {
      setStatus(`${models.length} models loaded. Pick one from the list, or type to filter.`);
      ui.model.focus();
      openModelList("");
    }
  } catch (err) {
    setStatus(`Could not load models: ${err?.name === "AbortError" ? "the request timed out" : err?.message || String(err)}`, "error");
  } finally {
    ui.loadModelsBtn.disabled = false;
  }
}

// A custom list instead of <datalist>, which hides every model that doesn't
// contain the text already in the field.
function initModelPicker() {
  ui.model.addEventListener("input", (event) => {
    if (event.isTrusted && loadedModels.length > 0) {
      openModelList(ui.model.value.trim());
    }
  });
  ui.model.addEventListener("click", () => {
    if (loadedModels.length > 0 && ui.modelOptions.hidden) {
      openModelList("");
    }
  });
  ui.model.addEventListener("keydown", onModelKeydown);
  ui.model.addEventListener("blur", closeModelList);
  ui.modelToggle.addEventListener("mousedown", (event) => event.preventDefault());
  ui.modelToggle.addEventListener("click", () => {
    if (ui.modelOptions.hidden) {
      openModelList("");
    } else {
      closeModelList();
    }
    ui.model.focus();
  });
  // Keep focus in the field so blur doesn't close the list before the click lands.
  ui.modelOptions.addEventListener("mousedown", (event) => event.preventDefault());
  ui.modelOptions.addEventListener("click", (event) => {
    const option = event.target.closest('[role="option"]');
    if (option) {
      chooseModel(option.dataset.value);
    }
  });
  ui.modelOptions.addEventListener("mousemove", (event) => {
    const option = event.target.closest('[role="option"]');
    if (option) {
      setActiveOption(modelOptionElements().indexOf(option), false);
    }
  });
}

function openModelList(query) {
  const needle = query.toLowerCase();
  const matches = needle ? loadedModels.filter((id) => id.toLowerCase().includes(needle)) : loadedModels;
  const current = ui.model.value.trim();

  const items = matches.map((id, index) => {
    const item = document.createElement("li");
    item.id = `model-option-${index}`;
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", String(id === current));
    item.dataset.value = id;
    item.textContent = id;
    return item;
  });
  if (items.length === 0) {
    const empty = document.createElement("li");
    empty.className = "combobox-empty";
    empty.textContent = `No loaded model contains "${query}".`;
    items.push(empty);
  }

  ui.modelOptions.replaceChildren(...items);
  ui.modelOptions.hidden = false;
  ui.model.setAttribute("aria-expanded", "true");
  setActiveOption(needle ? 0 : matches.indexOf(current));
}

function closeModelList() {
  ui.modelOptions.hidden = true;
  ui.model.setAttribute("aria-expanded", "false");
  ui.model.removeAttribute("aria-activedescendant");
}

function modelOptionElements() {
  return [...ui.modelOptions.querySelectorAll('[role="option"]')];
}

function activeOptionIndex() {
  return modelOptionElements().findIndex((option) => option.classList.contains("is-active"));
}

function setActiveOption(index, scroll = true) {
  const options = modelOptionElements();
  options.forEach((option, i) => option.classList.toggle("is-active", i === index));
  const active = options[index];
  if (active) {
    ui.model.setAttribute("aria-activedescendant", active.id);
    if (scroll) {
      active.scrollIntoView({ block: "nearest" });
    }
  } else {
    ui.model.removeAttribute("aria-activedescendant");
  }
}

function chooseModel(id) {
  ui.model.value = id;
  closeModelList();
  ui.model.dispatchEvent(new Event("input", { bubbles: true }));
  ui.model.dispatchEvent(new Event("change", { bubbles: true }));
}

function onModelKeydown(event) {
  if (loadedModels.length === 0) {
    return;
  }
  const open = !ui.modelOptions.hidden;
  const count = modelOptionElements().length;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (!open) {
      openModelList("");
      return;
    }
    const step = event.key === "ArrowDown" ? 1 : -1;
    const current = activeOptionIndex();
    setActiveOption(current === -1 ? (step === 1 ? 0 : count - 1) : (current + step + count) % count);
  } else if (event.key === "Enter" && open) {
    const active = modelOptionElements()[activeOptionIndex()];
    if (active) {
      event.preventDefault();
      chooseModel(active.dataset.value);
    }
  } else if (event.key === "Escape" && open) {
    event.preventDefault();
    closeModelList();
  }
}

async function testConnection() {
  readFieldsIntoDraft();
  const provider = activeProvider(draft);
  const problem = providerProblem(provider);
  if (problem) {
    setStatus(problem, "error");
    return;
  }

  ui.testBtn.disabled = true;
  setStatus(
    provider.kind === "cli" ? `Asking ${provider.label}. This takes a few seconds…` : "Sending a test request…",
    "pending"
  );
  try {
    const result = await complete(provider, {
      user: 'Reply with valid JSON only, no markdown: {"ping":"pong"}',
      maxTokens: 1024
    });
    if (!result.ok) {
      setStatus(result.error, "error");
      return;
    }

    const content = result.content.trim();
    const model = provider.model || "its default model";
    if (/\bpong\b/i.test(content)) {
      setStatus(`Connected. ${provider.label} answered with ${model}.`);
    } else if (content) {
      setStatus(`Connected, but the reply was unexpected: ${content.slice(0, 100)}${content.length > 100 ? "…" : ""}`, "error");
    } else {
      setStatus("Connected, but the reply was empty. Try another model.", "error");
    }
  } finally {
    ui.testBtn.disabled = false;
  }
}

async function saveSettings() {
  readFieldsIntoDraft();
  draft.enabled = ui.enabled.checked;
  draft.maxCacheEntries = Number(ui.maxCacheEntries.value);
  const settings = normalizeAISettings(draft);
  const json = JSON.stringify(settings);
  // Every save makes the background re-sort all windows, so skip no-ops.
  if (json === savedSettingsJson) {
    return;
  }
  savedSettingsJson = json;

  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.aiSettings]: settings });
    ui.maxCacheEntries.value = String(settings.maxCacheEntries);
    const problem = settings.enabled ? providerProblem(activeProvider(settings)) : "";
    setStatus(problem ? `Saved, but AI sorting can't run yet. ${problem}` : "Saved.", problem ? "error" : "");
  } catch (err) {
    savedSettingsJson = "";
    setStatus(`Could not save: ${err?.message || String(err)}`, "error");
  }
}

async function clearCache() {
  ui.clearCacheBtn.disabled = true;
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.classificationCache]: {} });
    setStatus("Cache cleared. Open tabs will be classified again.");
  } catch (err) {
    setStatus(`Could not clear: ${err?.message || String(err)}`, "error");
  } finally {
    ui.clearCacheBtn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Grouping rules editor
// ---------------------------------------------------------------------------

const ICON_PATHS = {
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  remove: "M7 7l10 10M17 7L7 17"
};

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICON_PATHS[name]);
  svg.append(path);
  return svg;
}

function renderRules(rows) {
  ui.rulesList.replaceChildren(...rows.map((row, index) => buildRuleRow(row, index, rows.length)));
}

function buildRuleRow(row, index, total) {
  const item = document.createElement("li");
  item.className = "rule";

  const number = document.createElement("span");
  number.className = "rule-index";
  number.setAttribute("aria-hidden", "true");
  number.textContent = String(index + 1);

  const name = row.key || `category ${index + 1}`;
  const keyInput = document.createElement("input");
  keyInput.type = "text";
  keyInput.className = "rule-key";
  keyInput.placeholder = "Category name";
  keyInput.value = row.key || "";
  keyInput.setAttribute("aria-label", `Category ${index + 1} name`);

  const chips = document.createElement("div");
  chips.className = "chips";
  const chipInput = document.createElement("input");
  chipInput.type = "text";
  chipInput.className = "chip-input";
  chipInput.spellcheck = false;
  chipInput.autocomplete = "off";
  chipInput.placeholder = row.matchers?.length ? "Add site" : "github.com, jira.";
  chipInput.value = row.pending || "";
  chipInput.setAttribute("aria-label", `Add a site to ${name}`);
  chips.append(chipInput);
  (row.matchers || []).forEach((site) => addChip(chips, site));

  chips.addEventListener("click", (event) => {
    if (event.target === chips) {
      chipInput.focus();
    }
  });
  chipInput.addEventListener("keydown", onChipKeydown);
  chipInput.addEventListener("paste", () => setTimeout(() => commitChipInput(chipInput)));
  chipInput.addEventListener("blur", () => commitChipInput(chipInput));

  const controls = document.createElement("div");
  controls.className = "rule-controls";
  controls.append(
    makeControl("up", "Move up", index === 0, () => moveRule(index, -1)),
    makeControl("down", "Move down", index === total - 1, () => moveRule(index, 1)),
    makeControl("remove", "Remove category", false, () => removeRule(index), "rule-remove")
  );

  item.append(number, keyInput, chips, controls);
  return item;
}

// Returns false when the site is already in this category.
function addChip(chips, site) {
  const existing = [...chips.querySelectorAll(".chip")].some((chip) => chip.dataset.site === site);
  if (existing) {
    return false;
  }
  const chip = document.createElement("span");
  chip.className = "chip";
  chip.dataset.site = site;
  const remove = document.createElement("button");
  remove.type = "button";
  remove.setAttribute("aria-label", `Remove ${site}`);
  remove.append(icon("remove"));
  remove.addEventListener("click", () => {
    const input = chips.querySelector(".chip-input");
    chip.remove();
    input.focus();
    markRulesDirty();
  });
  chip.append(site, remove);
  chips.querySelector(".chip-input").before(chip);
  return true;
}

function commitChipInput(input) {
  const sites = input.value.split(/[\s,]+/).map(normalizeMatcher).filter(Boolean);
  input.value = "";
  if (sites.map((site) => addChip(input.parentElement, site)).some(Boolean)) {
    input.placeholder = "Add site";
    markRulesDirty();
  }
}

function onChipKeydown(event) {
  const input = event.target;
  if (event.key === "Enter" || event.key === ",") {
    event.preventDefault();
    commitChipInput(input);
  } else if (event.key === "Backspace" && input.value === "") {
    const last = input.previousElementSibling;
    if (last?.classList.contains("chip")) {
      last.remove();
      markRulesDirty();
    }
  }
}

function makeControl(iconName, title, disabled, onClick, extraClass = "") {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "icon-button";
  btn.title = title;
  btn.setAttribute("aria-label", title);
  btn.disabled = disabled;
  btn.append(icon(iconName));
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
    matchers: [...el.querySelectorAll(".chip")].map((chip) => chip.dataset.site),
    pending: el.querySelector(".chip-input").value
  }));
}

function addRule() {
  const rows = readFormRules();
  rows.push({ key: "", matchers: [], pending: "" });
  renderRules(rows);
  markRulesDirty();
  ui.rulesList.querySelector(".rule:last-child .rule-key")?.focus();
}

function removeRule(index) {
  const rows = readFormRules();
  const removedName = rows[index]?.key.trim() || `Category ${index + 1}`;
  rows.splice(index, 1);
  renderRules(rows);
  setRulesDirty(true);
  setRulesStatus(`${removedName} removed. Save rules to apply.`, "pending");
}

function moveRule(index, delta) {
  const rows = readFormRules();
  const target = index + delta;
  if (target < 0 || target >= rows.length) {
    return;
  }
  [rows[index], rows[target]] = [rows[target], rows[index]];
  renderRules(rows);
  markRulesDirty();
  // Keep keyboard focus on the moved row's control.
  const moved = ui.rulesList.children[target];
  moved?.querySelector(`.icon-button[aria-label="${delta < 0 ? "Move up" : "Move down"}"]:not(:disabled)`)?.focus();
}

// Validate editor rows into storable rules, counting how many incomplete rows
// were dropped so the user gets honest feedback.
function cleanRules(rows) {
  const seenKeys = new Set();
  const cleaned = [];
  let skipped = 0;

  for (const row of rows) {
    const key = row.key.trim().toLowerCase();
    const typed = row.pending.split(/[\s,]+/).map(normalizeMatcher);
    const matchers = [...new Set([...row.matchers, ...typed].filter(Boolean))];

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
    setRulesStatus("Add at least one category with a name and a site.", "error");
    return;
  }

  ui.saveRulesBtn.disabled = true;
  setRulesStatus("Saving rules…", "pending");
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.groupingRules]: cleaned });
    renderRules(cleaned);
    setRulesDirty(false);

    if (skipped > 0) {
      const noun = skipped === 1 ? "category was" : "categories were";
      setRulesStatus(`Rules saved. ${skipped} incomplete ${noun} skipped (each needs a unique name and a site; "other" is reserved).`);
    } else {
      setRulesStatus("Rules saved and applied.");
    }
  } catch (err) {
    setRulesStatus(`Could not save rules: ${err?.message || String(err)}`, "error");
    ui.saveRulesBtn.disabled = false;
  }
}

function resetRules() {
  renderRules(normalizeGroupingRules(DEFAULT_GROUPING_RULES));
  setRulesDirty(true);
  setRulesStatus("Defaults loaded. Save rules to apply.", "pending");
}

function markRulesDirty() {
  setRulesDirty(true);
  setRulesStatus("Unsaved rule changes.", "pending");
}

function setRulesDirty(dirty) {
  ui.saveRulesBtn.disabled = !dirty;
}

function setRulesStatus(message, kind = "") {
  setStatusElement(ui.rulesStatus, message, kind);
}

function setStatus(message, kind = "") {
  setStatusElement(ui.status, message, kind);
}

// kind: "" (success), "pending" or "error".
function setStatusElement(element, message, kind = "") {
  element.textContent = message;
  element.classList.toggle("status--error", kind === "error");
  element.classList.toggle("status--pending", kind === "pending");
}
