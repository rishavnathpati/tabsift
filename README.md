# AutoGroup Tabs (Brave Extension)

AutoGroup Tabs is a lightweight Manifest V3 extension for Brave/Chromium that does two things:

- keeps similar tabs **sorted** next to each other by category (for example GitHub tabs together in strip order — **not** Chrome tab groups),
- purges exact duplicate URLs globally (close new tab, focus existing tab).
- enforces single-instance tabs for entertainment sites (YouTube, Hotstar, Prime Video): the **existing** tab is **navigated** to the new URL so you keep one tab but see the link you opened.
- adds smart tab search from the address bar.

It also supports an optional AI fallback classifier (OpenRouter) for domains that are not covered by hardcoded matchers.

When an exact duplicate URL tab is opened, the new tab is closed and focus switches to the existing tab.
If no exact URL duplicate exists, entertainment single-instance rules apply next.

## Current behavior

- Auto-sorts non-pinned HTTP/HTTPS tabs by category and domain.
- After each organize pass, **removes tab groups** for those tabs so categories do not disappear when you close tabs; manual groups among non-pinned tabs are also cleared on reorganize.
- Leaves pinned tabs untouched.
- Exact URL single-instance logic applies to all HTTP/HTTPS tabs (strict URL match).
- Entertainment single-instance logic currently applies to:
  - `youtube.com` / `youtu.be`
  - `hotstar.com` / `disneyplus.com`
  - `primevideo.com`
- Default sort categories include:
  - `Work` (GitHub/GitLab/Bitbucket/Jira/Atlassian, Google Calendar)
  - `Mail`, `Shopping`, `AI` (incl. DeepSeek and major chat LLMs), `Entertainment`
  - `Chat`, `Social`, `Docs`, `News`
- Optional AI fallback can classify unmatched tabs into fixed **sort categories** (same keys as above).
- **Built-in domain matchers** run first (fast, deterministic). Common work apps (e.g. Google Calendar) and AI chats (e.g. DeepSeek) are covered there when listed in `GROUPING_RULES`.
- **Clear AI Cache** in extension options is mainly for hostnames that were previously classified wrong by the LLM—new or updated matchers apply immediately without clearing cache.

## Smart tab search

- Native Brave option: `Cmd+Shift+A` (or `Ctrl+Shift+A` on Windows/Linux) opens built-in tab search.
- Extension smart search: type `ag` + space in address bar, then type keywords.
- Search matches tab title, hostname, and URL, and pressing Enter jumps to best match.

## Install in Brave (Developer mode)

1. Open `brave://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked**.
4. Select this folder: `autogroup`.
5. Open tabs normally. The extension runs in the background.

## Open settings quickly

- Click the AutoGroup extension icon in the toolbar: settings open in the **small browser popup** anchored to the icon.
- From `brave://extensions` → **Details** → **Extension options**, the same page opens in a **full tab** (standard Chromium behavior).

## Files

- `manifest.json`: MV3 extension manifest.
- `background.js`: service worker (ES module) with tab sorting + single-instance logic.
- `options.html` / `options.js`: extension settings UI for OpenRouter AI fallback.
- `shared.js`: constants and helpers shared by the service worker and the settings page (storage keys, default grouping rules, settings/rules normalization, chat-completions request).

## Customize rules

Sort categories are editable from the extension settings (toolbar popup or
**Extension options**) under **Grouping Rules** — no code edit needed:

- Add, remove, rename, and reorder categories. Top-to-bottom order is the sort order.
- Each category lists hostname matchers (comma- or newline-separated). A trailing
  dot like `amazon.` matches every domain ending; a plain host like `github.com`
  also matches its subdomains.
- **Reset to defaults** restores the built-in category set.

Rules are stored per browser (`chrome.storage.local`) and applied to open windows
immediately on save. The default set ships in `shared.js` (`DEFAULT_GROUPING_RULES`)
and is also what unmatched-but-AI-classified tabs are bucketed into.

Single-instance entertainment enforcement is still configured in code via
`ENTERTAINMENT_RULES` in `background.js`.

## Optional AI setup (OpenRouter)

1. Open extension settings:
   - `brave://extensions` -> AutoGroup Tabs -> **Details** -> **Extension options**
2. Turn on **Enable AI fallback**.
3. Paste your OpenRouter API key.
4. Keep default model or choose a slightly larger model on OpenRouter if free-tier classifiers miss retail or specialty shopping sites.
5. Use **Test Connection** in settings (toolbar popup or extension options) to confirm the API key and model return a reply without saving first.
6. Save.

AI is used only for tabs that do not match existing domain rules.

After edits:

1. Go to `brave://extensions`.
2. Click **Reload** on the extension card.

## Notes

- Domain rules still run first for speed and determinism.
- AI results are cached by hostname to reduce API calls.
- Unknown hosts are classified in **batches** (one request for many hosts) to cut API calls and latency.
- A host that classifies as `other` or fails is not re-asked for ~6 hours (negative cooldown); confident results are cached for 30 days.
- Classification problems (bad key, retired model id / 404, timeout, rate-limit 429) raise a `!` badge on the toolbar icon, and the last error is shown in settings under **AI Fallback**.
- If OpenRouter returns **404 / No endpoints found**, the **model id** is wrong or retired. Copy the id from that model’s page on [openrouter.ai/models](https://openrouter.ai/models) (for example `qwen/qwen3.6-plus:free`, not `qwen/qwen3.6-plus-preview:free`).
