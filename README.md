# Media Grabber

An extension for Chrome and Firefox: it lists every image and video on the
current page in a table, lets you pick the ones you want and download them —
with one click, a keyboard shortcut, one by one or as an archive.

<p>
  <img src="docs/screenshots/list.png" width="400" alt="The Media Grabber window: a table of the page's images and videos with sizes and formats, five of ten rows ticked, and a “Download selected (5)” button">
  <img src="docs/screenshots/preview.png" width="400" alt="A larger preview of one picture, opened over the table">
</p>

## Features

**Finding media**
- `<img>`, CSS `background-image` (including via `getComputedStyle`),
  `<video>`/`<source>`.
- **Stream video** (the `<video>` has a `blob:` address and no file behind it —
  this is how YouTube, Instagram and most HLS/DASH players work): the extension
  records the pieces the player receives and, on download, joins them into one
  file with sound. See "Stream video" below.
- Attached `.css` files and `<style>` blocks are parsed — this finds background
  images set through selectors (`:hover`, `::before`, etc.) that
  `getComputedStyle` of ordinary elements doesn't show.
- Network request records (`performance.getEntriesByType('resource')`) — picks
  up images/videos the page has already loaded even if they are not in the DOM
  right now (lazy-loaded, replaced, etc.).
- All sources are merged into one list **without duplicates** — compared by
  absolute URL.

**Table and selection**
- Columns "Picture / Size / Format", click a header to sort.
- Click — select/deselect one row.
- **Shift+click** — select a range of rows.
- **Ctrl/Cmd+click** — add/remove a single row from the selection.
- **Drag** (hold the button and move across rows) — select/deselect many rows
  at once.
- Filter by type (All / Images / Videos) and **by size** ("from … to …" px on
  the longer side of the image/video) — items of unknown size are never hidden
  by the filter.
- Hovering a row outlines the matching element on the page with a **red inner
  border** (for images from CSS files — by matching the background image, when
  no single DOM node can be identified).
- Double-click a row or the "⤢" icon — open a larger preview (image/video)
  right in the popup.
- The selection is **remembered per exact page URL** — come back to the same
  page and you'll see the checkboxes as you left them.

![The page with a red outline around the picture whose row is under the pointer](docs/screenshots/highlight.png)

**Downloading**
- The "Download selected" button and a **keyboard shortcut** (`Ctrl+Shift+M` by
  default, `⌘+Shift+M` on Mac) download everything ticked in one action, with
  no dialog per file.
- Three save modes (set once in Settings):
  1. **Downloads folder** — files go to `Downloads/<folder>/<site>/…`, no
     dialog is ever shown.
  2. **Single .zip archive** — everything selected is packed into one file and
     downloaded at once.
  3. **A folder I choose** — you pick a folder on disk **once**, after that
     all files are written straight there with no further prompts (you can
     change the folder or go back to the regular mode in Settings at any
     time). Chrome/Edge only — this is how the browser's File System Access
     API works.
- The shortcut downloads everything entirely in the background, without
  opening the popup — except in the "A folder I choose" mode, for which the
  browser requires an open extension window (a limitation of the folder
  picker API itself).

**Side panel**
- The "⇱" icon in the popup opens the same interface in a side panel: the side
  panel in Chrome (116+), the sidebar in Firefox. The panel rescans by itself
  when you switch tabs and after a new page loads.

**Settings** (the "⚙" icon or via `chrome://extensions`)
- Interface language: system (the browser's language) or one of 54 picked
  explicitly — see "Languages" below.
- Theme: system / light / dark (the quick 🌙/☀ toggle in the popup sets light
  or dark by hand; "system" can only be restored here; in "system" the theme
  follows the OS live).
- Save mode and folder (see above), the sub-folder name for the "Downloads
  folder" mode.
- The current keyboard shortcut and a button to change it (opens the browser's
  own shortcuts page — extensions can't change shortcuts any other way).
- Clearing the remembered per-page selections (the last 300 pages are kept,
  older ones are evicted automatically).
- Accessibility (see below) and a button to show the welcome tour again.

<img src="docs/screenshots/settings.png" width="400" alt="Settings: language, theme, where files are saved, keyboard shortcut">

**Accessibility**
- **Interface size** — 100 %, 115 % or 130 %: the whole window is scaled,
  text and controls together.
- **High contrast** — stronger text and borders in both themes; the selected
  rows get a marker bar, so selection doesn't depend on a background shade.
- **Reduce motion** — no animations or smooth scrolling. The system setting
  (`prefers-reduced-motion`) is always respected; this switch forces it.
- **Larger buttons and rows** — bigger click targets for mouse and touch.
- Always on: visible keyboard focus, names for icon-only buttons and row
  checkboxes for screen readers, the status line is announced, table headers
  can be sorted from the keyboard (Enter/Space), and the welcome tour is a
  proper modal dialog (focus stays inside, Escape closes it).

<img src="docs/screenshots/dark-contrast.png" width="400" alt="The window in the dark theme with high contrast and larger buttons and rows: selected rows carry a marker bar">

**First run**
- After the extension is installed, the first time the window is opened it
  shows a welcome screen with the accessibility settings — so the rest is
  displayed the way you need it — followed by a four-step tour of the window
  (filters, the table, the download button, the toolbar). It can be skipped
  at any point and is shown once; Settings → "Show the welcome tour again"
  brings it back. An update of the extension does not trigger it.

<p>
  <img src="docs/screenshots/welcome.png" width="400" alt="The welcome screen with interface size, high contrast, reduce motion and larger buttons">
  <img src="docs/screenshots/tour.png" width="400" alt="Step 3 of the tour, explaining how to pick rows in the table">
</p>

**Languages**
- 54 interface languages: ar, am, bg, bn, ca, cs, da, de, el, en, en_GB,
  en_US, es, es_419, et, fa, fi, fil, fr, gu, he, hi, hr, hu, id, it, ja, kn,
  ko, lt, lv, ml, mr, ms, nl, no, pl, pt_BR, pt_PT, ro, ru, sk, sl, sr, sv, sw,
  ta, te, th, tr, uk, vi, zh_CN, zh_TW.
- "System" picks the closest one to the browser's language (`pt-AO` → pt_PT,
  `es-MX` → es_419, `zh-HK` → zh_TW, `nb` → no, …); anything else falls back
  to English, which is also the manifest's `default_locale`.
- Arabic, Persian and Hebrew switch the whole window **right-to-left**; sizes,
  formats, paths and number fields stay left-to-right.
- Apart from en, ru and uk the translations are machine-made and have not
  been reviewed by native speakers — corrections are welcome
  (`public/_locales/<code>/messages.json`).

## Installation (for development)

```bash
npm install
npm run build          # dist/chrome and dist/firefox
```

**Chrome / Chromium / Edge**
1. `chrome://extensions` → turn on "Developer mode".
2. "Load unpacked" → choose the `dist/chrome` folder.

**Firefox (128+)**
1. `about:debugging#/runtime/this-firefox` → "Load Temporary Add-on…" →
   choose `dist/firefox/manifest.json`.
2. If access to websites (`<all_urls>`) has been revoked on `about:addons`, the
   popup shows an "Allow" banner — without that access, third-party CSS files
   are not parsed and stream video is not recorded.
3. The "A folder I choose" mode is not available in Firefox (no File System
   Access API) — use "Downloads folder" or ".zip".

## Development

| Command | What it does |
|---|---|
| `npm run dev:chrome` / `dev:firefox` | build in watch mode |
| `npm run build` | both builds |
| `npm run build:chrome:store` | Chrome Web Store build in `dist/chrome-store`: stream recording is off on YouTube (a store requirement) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | unit tests (Vitest + jsdom); if `ffmpeg` is installed, the video files the muxer produces are also decoded by it end to end |
| `npm run test:e2e` | e2e in a real Chromium with the extension loaded (Playwright); first time: `npx playwright install chromium` |
| `npm run zip` | all builds + archives in `dist/`: the full Chrome version, the Chrome Web Store version, Firefox (AMO) and the source archive for AMO |
| `npm run check:locales` | every `_locales/*/messages.json` against `en`: same keys, placeholders and `$TOKENS$`, store length limits |
| `npm run screenshots` | regenerates `docs/screenshots/*.png` from the real extension on a generated demo page |
| `npm run check` | typecheck + locale check + tests + build |

How the code is organised, the decisions behind it and the roadmap are in
[ARCHITECTURE.md](ARCHITECTURE.md).

## Stream video

On YouTube, Instagram and many other sites a video has no file: the player
downloads it in small pieces and feeds them to the browser through
MediaSource, and the `<video>` holds a `blob:` address with nothing behind it.
The only way to save such a video is to keep those pieces as the player
receives them.

- **How to use it.** Open the page, let the video play (or skip to the end —
  the player doesn't always load what was skipped, see below), open the
  extension. The size column shows how much has been recorded:
  `⏺ 3:10 / 10:02`. The "⟳" button refreshes the numbers. Downloading works in
  all three save modes and with the shortcut.
- **Only what the player has loaded is saved.** If half was played, the file
  holds half. Parts skipped by seeking are cut out of the file (from picture
  and sound alike, so they stay in sync), and the recording plays straight
  through without pauses.
- **Recording starts when the page loads.** If the tab was open before the
  extension was installed or before recording was turned on, reload the page.
- **The file format** depends on what the site serves: `.mp4` (H.264/AV1 +
  AAC), `.webm` (VP9/AV1 + Opus — the usual case on YouTube) or `.mkv` (mixed
  cases). Nothing is re-encoded; the quality is whatever the player was
  showing, and if the player switched quality on the fly, the file switches
  too.

<img src="docs/screenshots/videos.png" width="400" alt="The Videos tab: a regular MP4 file and a stream video being recorded, 4 of 6 seconds so far">
- **Memory.** The recording is kept in the tab's memory, up to 2 GB per tab;
  when you move on to another video the old recording is released.
- **DRM.** Protected video (Netflix and the like) is not saved — the row is
  marked "DRM".
- **The switch** is "Record stream video" in Settings. While recording is on,
  a small script is added to every page as it loads; when it is off, the
  script is not added anywhere.
- **The Chrome Web Store** does not accept extensions that save video from
  YouTube. For publishing there, a separate build exists
  (`npm run build:chrome:store`) in which recording is off on YouTube.

## Limitations

- In the "Downloads folder" mode (the default), `blob:` videos are downloaded
  by a native click on an invisible link in the page itself — the browser
  streams the file to disk on its own, with no size limit and no need for the
  popup to stay open. The price is that such files always go to the browser's
  default downloads folder (without the per-site sub-folder) — the path for
  `blob:` videos can't be set; that is a limitation of `<a download>` itself.
- In the ".zip" and "A folder I choose" modes, `blob:` videos are handed over
  in pieces of a few MB (not blown up into one base64 string), so large files
  don't fail for lack of memory. For .zip, though, the final file is still
  assembled entirely in memory before it is downloaded — for very large sets
  (several hour-long videos at once) "Downloads folder" or "A folder I choose"
  is more reliable than ".zip".
- "A folder I choose" is the only mode that needs an extension window (popup
  or side panel) open for the whole download: that is how the browser's File
  System Access API works and it can't be worked around. "Downloads folder"
  and ".zip" hand all the work to the extension's background process and
  survive the popup closing.
- The extension does not bypass DRM and does not download anything the
  browser couldn't have loaded in the current session anyway.
- Stream video inside an `<iframe>` (a player embedded on another site) is not
  recorded — open the video on the site itself.
- "A folder I choose" is Chrome/Edge only.
- Third-party `.css` files are searched for `url(...)` as text (no full CSS
  parsing; comments are stripped first).
- In the "A folder I choose" mode a file whose name already exists is not
  overwritten — it is saved as `name (2).jpg`.
