Android-PDF-MD-preview 0.4.0 displays PDFs and SVG-aware Markdown in Paseo on Android and iOS. Desktop and Web register no contributions and keep their existing readers. On native clients, local PDF links have a PDF action beneath their Markdown block. This opens a full-screen reader over the originating chat or Markdown, without creating a PDF tab. Dismissing it returns to the source. Markdown block formatting is retained because the public Markdown component has no custom link callback.

PDFs scroll continuously with lazy page rendering, pinch zoom and magnified one-finger panning. There is no reader toolbar or embedded tab strip. Swipe inward from either screen edge to exit at any zoom, or use Android Back. Central panning and two-finger gestures do not dismiss it. Markdown images open a popup with pinch zoom, one-finger drag and blank-background dismissal, including SVG.

The connected daemon renders PDF pages and SVG as PNG at the client's screen density. Gesture movement updates the display immediately; a sharper raster is requested when the gesture ends. No third-party viewer receives local files.

Requires Paseo >=0.15.4 and <0.16.0 on both the app and daemon, plus a Linux daemon with Poppler, Python 3, Pillow, librsvg and Cairo. Select this plugin in the file's Open with menu. Its installation ID is android-pdf-md-preview; previous paseo-preview associations do not carry over.

Previews are read-only. PDFs refresh on opening and app foreground. Markdown and image previews offer refresh actions. PDF text selection, annotations and page-internal links are not supported. Low-resolution sources retain their original detail. Local files stay within the workspace, and SVG active content and external resources are rejected.

At fitted width on Android, lift after active native vertical scrolling before starting a two-finger pinch. When magnified, one touch stream handles panning and pinching. Pinch frames update Animated values without rerendering every PDF row. PDF viewport changes preserve the page and reading position after native layout is ready. Device touch and visual acceptance remain unverified.


Startup tab restoration retries temporary connection failures with capped backoff and retries again on app foreground. A synchronously registered recovery panel is reachable through Restore preview document tabs. Existing tabs under a different former plugin ID must be reopened once.

The public SDK 0.15.4 has no close-tab API. Existing PDF workspace tabs and file-manager tabs remain host-owned and require manual closing. File-manager PDF previews no longer create an additional workspace preview tab. Other document types retain their workspace previews. Desktop file links retain host behavior.

PDF activity follows the originating Markdown view when opened from chat. Delayed requests cannot open over a hidden retained chat. Scrolling the source message off-screen while reading does not dismiss the PDF. Backgrounding suspends the Modal; returning refreshes metadata and restores the committed reading position.

File associations are stored per device. On the phone, choose PDF preview from this plugin in Open with and remember it for .pdf if the PDF.js panel is still selected. The test host upgrade passed typechecking, 72 tests and live daemon rendering; Android device and emulator behavior have not been verified.
