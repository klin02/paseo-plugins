# Antigravity usage

Shows Antigravity account quotas in Paseo's existing Usage panel: Gemini and Claude/GPT weekly limits and five-hour windows when reported, plus the separate Gemini 4 Argon weekly quota when the CLI reports it. The panel uses real remaining percentages and refresh countdowns; missing windows are not invented.

Requires a Linux daemon with Python 3, Paseo 0.14 or later, and an installed, signed-in `agy`. The plugin reuses the Antigravity provider's command and environment configuration, including its proxy settings. It opens the official CLI's `/usage` panel in a temporary terminal without submitting a model prompt or extracting authentication tokens.

Paseo caches reports for five minutes and its Refresh action requests a fresh reading. The reader is tested against Antigravity CLI 1.5.3 and 1.5.6, including weekly-only panels; incompatible CLI layouts, authentication failures, and timeouts appear as errors. Reset times are approximate because the CLI rounds its countdowns. This contributes account-wide Usage; per-agent quota filtering is unavailable for plugin providers in Paseo 0.14.
