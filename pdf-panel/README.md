# Paseo PDF reading position

Replaces the local `pdf-panel` contribution while keeping its installation ID and `pdf` panel ID, so existing file associations continue to resolve.

The PDF.js reader preserves page number, PDF coordinates, zoom mode and rotation across file updates. Paseo's tab state persists the position across tab restoration, scoped to the host, workspace and file. Position updates are saved when received from the live reader; unmount cleanup never writes through a setter that may already target another workspace. The viewer coalesces scrolling coordinates over 200 ms, while page, zoom and rotation changes report immediately. A tab closed during scrolling can retain coordinates up to 200 ms old. Legacy path-only saved positions are ignored once because their workspace ownership cannot be verified. A shorter document clamps the page number. A transient failed read or invalid intermediate PDF keeps the reader mounted for the next successful update. Search resets on update so it cannot move the restored view. Hold Ctrl (or Command) and scroll to zoom around the pointer; an unmodified wheel scrolls the document.

Build and check:

```sh
npm ci --ignore-scripts
npm run build
npm run typecheck
npm test
```

`npm test` checks the panel state. After building, set `PDF_TEST_PLAYWRIGHT` to the absolute path of a Playwright module and optionally set `PDF_TEST_CHROMIUM` to a Chromium executable before running `npm run test:browser`. The browser suite generates real PDF fixtures and checks restoration, search, selectable text, repeated updates, errors, remount, compact layout, Ctrl+wheel pointer anchoring, and chapter-outline navigation. Generated HTML and fixtures stay under `tests/`.

Install with runtime ID `pdf-panel` to preserve existing associations.

```sh
paseo plugin install github:klin02/paseo-plugins:pdf-panel
```

Use the “大纲” toolbar button to show the PDF’s embedded chapter outline. Nested chapters can be collapsed; clicking a title follows its destination, including named PDF destinations. PDFs without an outline show an explicit message. Headings are not inferred from page text.

Desktop/Web only; mobile retains the original DocumentFrame. Position means page plus coordinates, so content reflow can change the sentence at that position. This is a reading preview, with PDF scripting disabled. It does not provide the browser viewer's printing UI, editable forms or an encryption-password dialog.

PDF.js is Apache-2.0 licensed. Its embedded worker retains its license notice; bundled font, CMap and decoder licenses are in `node_modules/pdfjs-dist`.

Download status appears in the PDF tab’s lower-right corner. Click it to dismiss it; further updates from that download keep it hidden. A new download shows its status again. When the client supports the save-file picker, the reader writes the displayed PDF in chunks and reports success only after closing the file. Cancellation and write failures remain visible. Otherwise, it starts the download from the app window and shows “handed to browser, awaiting confirmation”; this path cannot confirm the final disk save. The PDF's original basename is used.

Terminal results are sent to `paseo plugin logs pdf-panel` with filename, byte counts, timestamp, error or handoff reason, and browser/client version information. PDF bytes and full source paths are not logged. Earlier versions did not log download outcomes, so past silent failures cannot be recovered from the daemon's plugin logs.
