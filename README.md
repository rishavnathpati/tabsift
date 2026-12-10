<img src="icons/icon-128.png" width="72" alt="" />

# Tabsift

Tabsift keeps your browser tabs in order. When you open a tab, Tabsift moves it next to tabs of the same kind, closes it if you already have that page open, and can ask an AI model where to put sites it doesn't recognize.

It runs in Brave, Chrome, Edge, and other Chromium browsers.

![The same seven tabs before and after Tabsift sorts them](docs/screenshots/sorting.png)

## What it does

### Sorts tabs by category

Tabsift checks each tab's site against a list of categories and moves the tab into its category's place in the tab strip. GitHub tabs sit with other work tabs, Gmail with mail, and Amazon with Flipkart. Categories run left to right in the order you set, and tabs that match no category go at the end.

Tabsift reorders the tabs you have; it doesn't create Chrome tab groups. Pinned tabs stay where they are.

### Closes duplicates

If you open a page that is already open in any window, Tabsift closes the new tab and switches you to the old one. YouTube, Hotstar, and Prime Video get one tab per window: a new video link plays in the tab you already have.

Clicking links inside a site never closes your tab. Tabsift checks for duplicates only when a tab opens or arrives from another site.

### Pauses from the toolbar

![The toolbar popup, on and paused](docs/screenshots/popup.png)

Click the Tabsift icon to turn sorting off or on. While it's off, Tabsift leaves your tabs alone and the icon shows an `off` badge. **Sort tabs now** still sorts every window on demand. When you turn Tabsift back on, it sorts all open windows once.

### Lets you edit the categories

![The grouping rules page](docs/screenshots/settings-rules.png)

Each category is a list of sites. Type a site and press Enter or a comma to add it; click × to remove one.

- `github.com` also matches its subdomains, such as `gist.github.com`.
- A trailing dot matches every ending: `amazon.` covers amazon.in, amazon.com, and amazon.co.uk.
- A pasted link such as `https://www.notion.so/my-page` becomes `notion.so`.

The arrows reorder categories, and the order on this page is the order of your tabs. Tabsift ships with nine categories: work, mail, shopping, ai, entertainment, chat, social, docs, and news. **Restore defaults** brings them back.

### Asks AI about sites you have no rule for

![The AI sorting page with OpenRouter selected](docs/screenshots/settings-ai.png)

Rules handle the sites you know. For any other site, Tabsift can send the tab's title, site, and path to an AI model, which picks one of your categories. A tab from a bike shop you've never visited lands in shopping without a rule for it.

AI sorting is off until you turn it on. Rules always run first, so the AI sees only tabs that no rule matches. Pick one provider:

| Provider | What you need |
|---|---|
| Claude Code | The `claude` CLI, signed in to your Claude plan, and the [one-time helper setup](#claude-code-and-codex-setup). Uses `haiku` unless you choose another model. |
| Codex | The `codex` CLI, signed in to your ChatGPT plan, and the same helper setup. Slower: about 10 seconds per batch of tabs. |
| OpenRouter | An API key from [openrouter.ai/keys](https://openrouter.ai/keys). The default model, `openrouter/free`, picks a free model for you. |
| Gemini | An API key from [aistudio.google.com/apikey](https://aistudio.google.com/apikey). |
| Custom | Any OpenAI-compatible endpoint: its base URL, an API key, and a model ID. |

For API providers, **Load models** lists the provider's models (only the free ones, for OpenRouter), and **Test connection** sends one small request. Changes save on their own.

**What leaves your browser:** the site, path, and title of tabs that no rule matches. Tabsift never sends page content, query strings, or the part of a URL after `#`. It stores API keys in the browser's extension storage and sends them only to the provider you chose.

**How often it asks:** Tabsift sends tabs in batches and remembers each answer for up to 30 days, so a site you visit often costs one request, not one per visit. If a request fails, the icon shows a `!` badge and the settings page shows the error.

### Searches tabs from the address bar

Type `ts`, press Space, and type part of a tab's title or site. Press Enter to jump to the best match.

## Install

Tabsift isn't in the Chrome Web Store yet, so you load it from this folder.

1. Download this repository, or clone it:

   ```sh
   git clone https://github.com/rishavnathpati/tabsift.git
   ```

2. Open `brave://extensions` or `chrome://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose the `tabsift` folder.

To update, pull the latest changes and click the reload button on the Tabsift card.

![The settings page](docs/screenshots/settings-general.png)

Open the settings page from the popup's **Settings** button. It has three pages: **General**, **Grouping rules**, and **AI sorting**.

## Claude Code and Codex setup

Browser extensions can't start programs, so Tabsift uses a small helper to run the `claude` or `codex` command for it. The helper works on macOS and Linux and needs Node.js 18 or later.

1. Install Claude Code or Codex and sign in.
2. In Tabsift's settings, open **AI sorting** and choose **Claude Code** or **Codex**. The page shows a command with your extension ID filled in.
3. In a terminal where `claude` or `codex` works, go to the `tabsift` folder and run that command. It looks like this:

   ```sh
   node native-host/install.mjs <extension-id>
   ```

4. Back in settings, click **Check again**, then **Test connection**.

The installer registers the helper with every Chromium browser it finds. Run it again if you move the folder or install a CLI later.

The helper runs each request as a plain question with no tools. Claude Code runs without tools, hooks, MCP servers, or a saved session; Codex runs in a read-only sandbox with its shell and web search turned off. A tab title can't make either one act on your computer.

## Development

Tabsift is plain JavaScript with no build step and no dependencies.

```sh
npm test
```

| File | Purpose |
|---|---|
| `manifest.json` | Extension manifest (Manifest V3) |
| `background.js` | Sorting, duplicate handling, AI requests, and address-bar search |
| `shared.js` | Default categories, settings, providers, and request code |
| `classification.js` | Builds the AI request and reads its answer |
| `popup.html`, `popup.js` | Toolbar popup |
| `options.html`, `options.js`, `options.css` | Settings page (`options.css` also styles the popup) |
| `controls.js` | On/off switch, **Sort tabs now**, and status, shared by both pages |
| `native-host/` | The Claude Code and Codex helper and its installer |
| `tests/` | Tests for Node's built-in test runner |
