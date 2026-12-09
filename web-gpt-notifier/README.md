# Web Notifier

Monitor ChatGPT and Gemini replies in Paseo Desktop, with native completion notifications and optional ntfy delivery.

## Install

```sh
paseo plugin install github:klin02/paseo-plugins:web-gpt-notifier
```

Install on the daemon your Desktop is connected to. Desktop and daemon support Paseo 0.14.x through 0.20.x. The runtime ID and storage paths retain the name `web-gpt-notifier` to preserve settings and delivery history.

In **Settings → Web Notifier**, enter site addresses or full conversation URLs, separated by commas. Both sites are enabled by default. Use `chatgpt.com` for all ChatGPT conversations, `gemini.google.com` for all Gemini conversations, or a link such as `https://gemini.google.com/app/example` for a single conversation. Open matching tabs in the built-in browser.

Allow Paseo notifications in your operating system. To enable ntfy, enter the server, topic, and optional token on the same settings screen, save, and send a test notice. These values are stored only in the host's local Paseo settings. Keep notification credentials and production logs out of the repository.

The Web Notifier sidebar and workspace badges show running and unread replies. Viewing the original tab in a visible, focused Desktop window marks its latest reply read. Clicking a task or native notification acknowledges the reply after its original tab opens successfully.

## Detection and delivery

Activity and native notifications belong to the computer/window observing each task. Two computers connected to the same daemon monitor their own browser tabs; native notices are emitted locally and ntfy completion IDs are deduplicated by the shared daemon. Activity is kept in client memory and closing a tab removes its row. Unread state is local to each client and is cleared with the activity when the plugin reloads. A completed historical page starts as “暂无新问答” after reload; existing history is not marked unread.

The client reads matching webviews in its own Desktop window, including resident inactive panes. A first completed page establishes a baseline. A captured submission followed by a changed message, or observed generation, arms the monitor. It waits for generation to stop and the latest answer to remain unchanged for 1.8 seconds. Manual stops and visible generation errors suppress success. Navigation resets the baseline when switching conversations.

The browser returns message identifiers and hashes, not prompt or reply text. The daemon receives a completion ID, conversation title and URL, then publishes a fixed notice with a link to that conversation. It retries transient errors and stores the newest 1,000 delivered IDs under `$PASEO_HOME/plugin-data/web-gpt-notifier/` (default `~/.paseo/plugin-data/web-gpt-notifier/`). Topic and token are not stored in the delivery file. Ambiguous HTTP failures may result in duplicate notices.

The plugin uses internal Paseo Desktop interfaces for resident webviews, browser focus, and native notifications. Recheck those interfaces before widening compatibility. Closing Desktop stops monitoring. Frozen tabs and background timer throttling can delay detection. Completion detection depends on the page DOM and can miss replies that start and finish between samples without a captured submission.

The detection design is informed by [ChatGPT Response Complete Notifier](https://github.com/ramhaidar/ChatGPT-Response-Complete-Notifier), with independent implementation for Paseo and direct ntfy delivery.

## Develop

```sh
npm install
npm run typecheck --workspace @klin02/paseo-web-gpt-notifier
npm test --workspace @klin02/paseo-web-gpt-notifier
```

Tests cover task states, workspace indicators, themes, compact layouts, original-tab navigation, native notification deduplication, per-reply read acknowledgements, foreground visibility, ntfy stalls and later turns. They execute the guest snapshot script against DOM fixtures, simulate resident and frozen webviews, and exercise ntfy delivery against a local HTTP server. They are separate from validation on a logged-in ChatGPT page in a real Desktop client.
