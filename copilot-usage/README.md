# Copilot quota for Paseo

A local server-only usage source for Copilot AI credits and legacy premium requests.
It supplements the built-in account information card without changing the Paseo installation.

```sh
npm run typecheck
npm test
paseo plugin install github:klin02/paseo-plugins:copilot-usage
paseo usage inspect copilot-quota:default --refresh
```

Development dependencies reuse the existing local Antigravity plugin's node_modules.
To make this directory independent, replace the node_modules symlink with npm install.

Quota mapping follows Microsoft's VS Code implementation at commit
`d87cc50416bc681e05d41d78b6c8ba6013f42e3e`,
`src/vs/workbench/services/chat/common/chatEntitlementService.ts`, lines 865-920.
The API is internal. AI credits and legacy request counts have different units.
Numeric allowance, remaining and resets come from GitHub, without hardcoded plan limits.
The source reads the same environment/GitHub CLI stores as Paseo's built-in source.
The Account detail identifies the account behind that store, which can differ from the CLI login.

Remove with `paseo plugin remove copilot-quota`; the built-in Copilot card is unaffected.
