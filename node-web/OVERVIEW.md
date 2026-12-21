# Node Web

Open an HTTP or HTTPS page from the Paseo daemon in a workspace panel. Entering a port opens that port on the daemon's loopback address. The panel sends input to a temporary Chromium session and displays screenshots. Closing the session or leaving it idle for 30 minutes discards the browser state.

Use Paseo 0.21.1 or later with the default `node-web` ID and a host that supports the Chromium sandbox. Git preparation installs the pinned Playwright Core package. Run `npx playwright-core install chromium` from the prepared plugin directory as the daemon user to install its matching browser. For a source checkout, install the package dependencies first.

Only use this on a trusted daemon. Sessions can access services reachable by that host. The plugin returns page URLs and images to the client. The optional `control.mjs` helper uses the local Paseo client; run it from a development installation with its dev dependencies. After handoff, assist actions can inspect a page, click, fill fields and select a PDF, JPEG or PNG for upload. Uploads require HTTPS or a page on `127.0.0.1`. The helper accepts files of up to 10 MB under its current working directory. Check the destination before handing over a session. Manual mode blocks assist actions, not access to the daemon RPCs.
