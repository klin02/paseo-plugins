Web Notifier tracks ChatGPT and Gemini conversations in Paseo Desktop. It shows replies in progress and completed unread replies, sends desktop notifications on completion, and can also send notices through ntfy.

In Settings, enter the addresses to monitor, separated by commas. A site address such as `chatgpt.com` or `gemini.google.com` includes all its supported chat tabs. A full conversation URL limits monitoring to that conversation. Both sites are enabled by default. Keep the relevant tabs open in Paseo Desktop, including when working in another workspace. Requires Paseo Desktop and daemon 0.14.x through 0.20.x.

The Web Notifier sidebar lists monitored tabs. Click a task or its desktop notification to return to the original tab. Viewing that tab acknowledges its latest completed reply. Existing history, stopped replies, and visible generation errors do not produce completion notices. Detection uses the site's page controls and waits for reply text to stabilize, so changes to either site can affect detection.

Allow Paseo notifications in your operating system. For ntfy, enter the server, topic, and optional token in the plugin settings on the connected host. A completion notice contains the conversation title, link, and a fixed message. Reply text stays in the Desktop browser tab. Monitoring, activity, and unread state belong to the current Desktop window.
