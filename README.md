# AutoGroup Tabs (Brave Extension)

AutoGroup Tabs is a lightweight Manifest V3 extension for Brave/Chromium that:

- keeps similar tabs **sorted** next to each other by category (GitHub tabs together, in tab-strip order; **not** Chrome tab groups),
- closes a new tab that duplicates an open URL and focuses the existing one,
- keeps one tab per streaming site per window (YouTube, Hotstar, Prime Video): a new link opens **in the existing tab**,
- adds smart tab search from the address bar.

Optional AI sorting places links your rules don't cover, using the page title, hostname and URL path, so related content from different sites lands in the same category.

## Turning it on and off

Click the toolbar icon and use **Turn off** / **Turn on**. While it's off, nothing is sorted or closed automatically and the icon shows an `off` badge. **Sort tabs now** still works as a one-off, and `ag` search keeps working. Turning it back on sorts open windows once to catch up.

## Current behavior

- Sorts non-pinned HTTP/HTTPS tabs by category; pinned tabs are left alone.
- Within a category, tabs cluster by site and keep the order you gave them (titles changing, e.g. unread counts, no longer reshuffle them).
- Duplicate checks run when a tab is **new** or **arrives from another site**. Navigating inside a site (YouTube recommendations, GitHub links, single-page-app route changes) never closes the tab you're using.
- Exact duplicate URL check is global; the streaming single-instance check is per window and covers `youtube.com`/`youtu.be`, `hotstar.com`/`disneyplus.com`, and `primevideo.com`.
- After each pass, tab groups among non-pinned tabs are removed so categories stay contiguous.
- Default categories: `work`, `mail`, `shopping`, `ai`, `entertainment`, `chat`, `social`, `docs`, `news`, then everything else.
- Rules run first and are instant. AI runs only for unmatched links, in the background: rule-matched tabs are sorted immediately and AI-placed tabs move a moment later.

## Smart tab search

- Native Brave option: `Cmd+Shift+A` (or `Ctrl+Shift+A` on Windows/Linux) opens built-in tab search.
- Extension smart search: type `ag` + space in the address bar, then keywords.
- Matches tab title, hostname, and URL; Enter jumps to the best match.

## Install in Brave (Developer mode)

1. Open `brave://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this folder.

After pulling changes, click **Reload** on the extension card.

## Settings

- The toolbar icon opens a small popup: on/off, **Sort tabs now**, and a link to settings.
- **Settings** (or `brave://extensions` → Details → Extension options) opens the full page.

### Grouping rules

Add, remove, rename, and reorder categories; top to bottom is the tab order. Each category lists sites, separated by commas or new lines:

- `github.com` also matches its subdomains.
- A trailing dot like `amazon.` matches every domain ending (amazon.in, amazon.co.uk).
- Pasted links (`https://www.notion.so/page`) are reduced to the site.

Rules apply to open windows as soon as you save. **Restore defaults** loads the built-in set (`DEFAULT_GROUPING_RULES` in `shared.js`). Changing the set of category names clears cached AI answers, since the right answer may have changed. Streaming single-instance sites are set in code (`ENTERTAINMENT_RULES` in `background.js`).

### AI providers

Pick one under **Smart AI sorting**. Each provider keeps its own key and model.

| Provider | What you need |
|---|---|
| **Claude Code** | The `claude` CLI, signed in to your Claude plan, plus the one-time helper setup below. Default model `haiku`. |
| **Codex** | The `codex` CLI, signed in to your ChatGPT plan, plus the helper setup. Slower (~10 s per batch). |
| **OpenRouter** | An API key from [openrouter.ai/keys](https://openrouter.ai/keys) (starts with `sk-or-`). Default model `openrouter/free`, which picks an available free model. |
| **Gemini** | A Google AI Studio key from [aistudio.google.com/apikey](https://aistudio.google.com/apikey). |
| **Custom** | Any OpenAI-compatible endpoint: base URL (the part before `/chat/completions`), key, and model ID. |

For API providers, **Load models** fills the model field's suggestions from the provider's `/models` list (free models only, for OpenRouter). **Test connection** sends one small request with the current form values, before saving.

#### Helper setup for Claude Code / Codex (macOS, Linux)

Extensions can't start programs, so a small [native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) helper in `native-host/` runs the CLI for them. Settings show the exact command with your extension ID; from this folder it looks like:

```sh
node native-host/install.mjs <extension-id>
```

It registers the helper with every Chromium-family browser it finds (Brave, Chrome, Chromium, Edge, Vivaldi) and pins the current `node` and `PATH`, so run it from a terminal where `claude` / `codex` work. Run it again if you move this folder or install a CLI later.

Each request runs the CLI as a plain completion: Claude Code with no tools, settings, hooks, MCP servers, or saved session; Codex with its shell and web tools disabled and a read-only sandbox. Tab titles are untrusted input, so the model can't act on them.

## Privacy and cost notes

- Only unmatched links are sent, as `host | path | title`. Query strings, fragments, and page bodies never leave the browser.
- Answers are cached by that signature for 30 days; an `other` answer is re-asked after 6 hours. Failed requests aren't cached, so fixing a key or model takes effect right away.
- Links are batched (16 per request for APIs, 50 for CLIs). The same link isn't asked twice within 10 minutes.
- AI problems (bad key, retired model, timeout, rate limit) put a `!` badge on the icon and show in the popup and settings.
- OpenRouter's "Missing Authentication header" means the key isn't an OpenRouter key; settings warn when it doesn't start with `sk-or-`.

## Files

- `manifest.json`: MV3 manifest.
- `background.js`: service worker: sorting, duplicate policies, AI classification, omnibox search.
- `shared.js`: storage keys, default rules, settings normalization, providers, and the request code shared by the worker and pages.
- `classification.js`: compact link payloads for the AI and response parsing.
- `popup.html` / `popup.js`: toolbar popup.
- `options.html` / `options.js`: full settings page.
- `controls.js`: on/off, Sort now, and the status summary used by both pages.
- `options.css`: styles for both pages (system light/dark).
- `native-host/host.mjs`, `native-host/install.mjs`: the Claude Code / Codex helper and its installer.
- `tests/`: `npm test` (Node's built-in test runner).
