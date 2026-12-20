# Anki Batch Builder

A static, GitHub Pages-compatible batch card editor.

## Deploy to GitHub Pages
1. Create a GitHub repository (for example `anki-batch-builder`).
2. Upload `index.html`, `styles.css`, and `app.js` to the repository root.
3. In **Settings → Pages**, choose **Deploy from a branch**, select `main` and `/ (root)`, then save.
4. Open the published Pages URL.

No build step, server, API key, or backend is required.

## Features
- Three configurable Anki fields per card row.
- Rich-text editing with HTML retained in the saved card data.
- Paste text and images into fields. Pasted images are stored as data URLs in browser storage and included in CSV HTML fields.
- Hierarchical tags using `Parent::Child::Grandchild`; multiple tag paths can be comma-separated.
- `Ctrl+Shift+C`: begin a sequential cloze (`{{c1::`, then `c2`, etc.). Press again to close the active cloze with `}}`.
- `Ctrl+Alt+Shift+C`: begin a cloze using the most recently allocated number (useful for repeating the same cloze number in another field).
- Auto-save and manual Save.
- CSV export with configurable delimiter.

## Storage and privacy
GitHub Pages is static hosting, so it does not provide a backend database. This version saves data in the current browser's `localStorage`. Data is local to that browser and device; it is not synchronized, backed up, or available on another device. Export CSV regularly to keep a portable backup. Large pasted images may exceed browser storage limits.

## CSV / Anki notes
The CSV contains a header row using the configured field names. Fields with blank names are omitted unless at least one card has content in that field; in that case the column is retained with an empty header. Field contents are exported as HTML so formatting and embedded image data URLs are preserved in the CSV. Anki import support for embedded media can vary; for dependable media import, extract images to Anki's media folder and replace data URLs with filenames.
