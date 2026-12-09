# KXYAI Usage

Shows daily, weekly, and monthly KXYAI subscription quotas as used / total USD in Paseo's host-wide Usage panel. The **KXYAI** sidebar row shows today's actual billed cost. In the popover, Daily shows that cost against the daily subscription limit, and the model cost rankings cover today and this month. The sidebar and popover share cost data, which refreshes every minute while the row is active.

The sidebar shows estimated daily and weekly Gemini costs and polls local agy usage every minute while active. The popover shares that result and shows the breakdown by model. Daily starts at midnight in Beijing. Weekly starts at the active account’s last weekly quota reset. Weekly reuses the signed-in account’s existing Switch snapshot until its weekly boundary expires. KXYAI never invokes agy to refresh it. A missing weekly boundary displays as a dash. These counts combine uncached input, cache reads and writes, and output from recorded steps. They span accounts sharing the same home. The collector reads local SQLite files and caches unchanged databases.

Gemini totals and model rows use millions of tokens (M). The USD estimate applies the Gemini Developer API Standard paid text rates to each recorded model before summing. Implicit cache writes use the input rate. An unpriced model keeps its tokens and makes the window estimate unavailable. Rates are bundled locally, from https://aistudio.google.com/docs/pricing and https://aistudio.google.com/docs/caching (2026-12-09). Subscription charges and tool fees are outside the estimate.

An authorized KXYAI account adds the configured API key's active request count, average upload time, first-token latency, and TPS to the row. The popover shows the same performance metrics by model over up to 100 recent requests, plus channel probes and the last five errors for the key. While the row is active and authorized, it checks concurrency every 15 seconds and the other metrics about every five minutes. If one of the detail queries fails, the plugin marks its last successful result as stale. The popover's Refresh button immediately requests fresh cost and performance data.

The daemon saves the last usable performance summary locally so a reload can still show it as stale when the next usage query fails or has no performance samples.

With account authorization, Add-on shows the current balance in the sidebar and the amount used / current balance in the popover. The amount used is cumulative recharges minus the current balance. These amounts refresh with the five-minute account details.

To use a proxy, set `{"proxyFile":"~/.gitproxy"}` in `~/.config/kxyai-usage/network.json` on the daemon host and reload the plugin. The file can contain an HTTP(S) proxy URL or a Git config such as `~/.gitconfig` with `http.proxy` or a GitHub-specific proxy. The setting applies to quota and account requests, including the authorization script. KXYAI connections still use HTTPS.

The daemon reads `refs.SUB2API_API_KEY` from `~/.dsh/.credentials.yaml` on each fetch. An explicit `KXYAI_API_KEY` in the daemon environment takes precedence. The plugin sends the key only to `https://api.kxyai.top/v1/usage`. The Usage panel's refresh control requests a fresh report.

Run `bash authorize.sh` on the daemon host as the daemon user, in the plugin directory. Enter the KXYAI account that owns the API key. The password is entered without echo and sent to KXYAI's official login endpoint. The plugin saves and renews the session tokens in `~/.config/kxyai-usage/session.json` with owner-only permissions. Use **Refresh** in the popover after authorization. Delete that file to stop polling with this session.

Install locally with `paseo plugin install /absolute/path/to/paseo-kxyai-usage`. Run `npm ci`, `npm run typecheck`, and `npm test` for development.
