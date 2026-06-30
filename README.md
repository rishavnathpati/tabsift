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
- `shared.js`: constants and helpers shared by the service worker and the settings page (storage keys, settings normalization, chat-completions request).

## Customize rules

Edit `background.js`:

- `GROUPING_RULES` controls sort category keys, labels, and domain matchers.
- `ENTERTAINMENT_RULES` controls single-instance domain enforcement.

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
- If OpenRouter returns **404 / No endpoints found**, the **model id** is wrong or retired. Copy the id from that model’s page on [openrouter.ai/models](https://openrouter.ai/models) (for example `qwen/qwen3.6-plus:free`, not `qwen/qwen3.6-plus-preview:free`).
