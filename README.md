# AutoGroup Tabs (Brave Extension)

AutoGroup Tabs is a lightweight Manifest V3 extension for Brave/Chromium that does two things:

- keeps similar tabs **sorted** next to each other by category (for example GitHub tabs together in strip order — **not** Chrome tab groups),
- purges exact duplicate URLs globally (close new tab, focus existing tab).
- enforces single-instance tabs for entertainment sites (YouTube, Hotstar, Prime Video).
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
  - `Work` (GitHub/GitLab/Bitbucket/Jira/Atlassian)
  - `Mail`, `Shopping`, `AI`, `Entertainment`
  - `Chat`, `Social`, `Docs`, `News`
- Optional AI fallback can classify unmatched tabs into fixed **sort categories** (same keys as above).
- If you change AI prompts or domain rules, use **Clear AI Cache** in extension options so old hostname labels are not reused.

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

- Click the AutoGroup extension icon in the toolbar.
- It now opens the options UI directly in its own popup-style window.
- If the settings page is already open, clicking the icon focuses that existing window/tab.

## Files

- `manifest.json`: MV3 extension manifest.
- `background.js`: service worker with tab sorting + single-instance logic.
- `options.html` / `options.js`: extension settings UI for OpenRouter AI fallback.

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
5. Save.

AI is used only for tabs that do not match existing domain rules.

After edits:

1. Go to `brave://extensions`.
2. Click **Reload** on the extension card.

## Notes

- Domain rules still run first for speed and determinism.
- AI results are cached by hostname to reduce API calls.
