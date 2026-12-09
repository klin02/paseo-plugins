# File Preview Local

This locally maintained plugin is based on gil-pingping/paseo-file-preview at
`5100a152d262d4fed8443f55c8ad79b6e34b4e3d`. It uses the workspace scanner,
preview server and PDF.js renderer from that release. The pinch and page layout
code comes from the local Android-PDF-MD-preview plugin.

Requires Paseo 0.16.2 or later on the client and daemon.

## Open a PDF

- In Android Files or from a workspace file link, choose **PDF Preview Local**
  in **Open with**. Android can remember the choice for `.pdf`.
- In the workspace or Explorer tab bar, choose **+ → Preview Local** to browse
  workspace files. Android and remote desktop show the PDF inside the panel.
  On Android, close the Explorer sidebar to return to the conversation, then
  reopen it to continue reading.
- In the reader, scroll continuously across pages. Pinch on Android to zoom up
  to 4× and drag to pan. The daemon stores the page, position within the page
  and zoom for each workspace PDF.
- The list icon opens the PDF's embedded outline. Tap the text icon or long-press
  a page on Android to open the text extracted from that page of the PDF. The
  text view supports selection and full-page copying. Scans need a text layer.
- The download icon saves the original PDF. On Android, choose a writable
  folder in the system picker. The Android path uses the Expo file system
  bundled with Paseo 0.16.2.
- The refresh icon reloads the PDF and preserves the reading position. A PDF
  opened through Files also refreshes when Paseo detects a file update.

The original `pdf-panel` remains the Windows file reader option. On a desktop
that can reach the daemon's loopback preview server, **Preview Local** still
opens its browser-based previews.

## Maintain

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
paseo plugin install "$PWD"
paseo plugin ls file-preview-local
```

After editing the installed directory, use `paseo plugin reload file-preview-local`.
