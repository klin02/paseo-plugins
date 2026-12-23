import test from "node:test";
import assert from "node:assert/strict";
import {
  US_CMIN_FILTER,
  US_ONLY_FILTER,
  assessProviderFilterForUs,
  compileFilterRegex,
  isSelectableEntityName,
  isUsOnlyGroupFilter,
} from "../shared/filters.ts";
import {
  buildChainSummaries,
  computeRevision,
  extractSecret,
  formatRuleString,
  maskUrl,
  maskYamlSecrets,
  mutateDeleteGroup,
  mutateDeleteListener,
  mutateDeleteProvider,
  mutateDeleteProxy,
  mutateMode,
  mutateRules,
  mutateUpsertGroup,
  mutateUpsertListener,
  mutateUpsertProvider,
  mutateUpsertProxy,
  mutateUpsertRuleProvider,
  parseConfigSummary,
  parseRuleString,
  sanitizeControllerDiagnostic,
  sanitizeDiagnosticsForYaml,
} from "../server/yaml-config.ts";

const SAMPLE_CONFIG = `# Top-level comment should survive edits
mixed-port: 7890
allow-lan: false
bind-address: 127.0.0.1
mode: rule
log-level: info
external-controller: 127.0.0.1:9090
secret: super-secret-token
authentication:
  - "admin:topsecret123"

proxy-providers:
  sub-main:
    type: http
    url: "https://airport.example.com/api/v1/client/subscribe?token=abcdef123456&flag=meta"
    interval: 86400
    path: ./providers/sub-main.yaml
    filter: "日本|新加坡"
    header:
      User-Agent:
        - Clash.Meta
      Authorization:
        - "Bearer secret-header-val"
    health-check:
      enable: true
      url: https://www.gstatic.com/generate_204
      interval: 300
      timeout: 5000
      lazy: false
      expected-status: 204

proxies:
  - name: RES-STATIC
    type: socks5
    server: 198.51.100.42
    port: 1337
    username: resuser
    password: res-secret-password
    dialer-proxy: FIRST-HOP-AUTO
    custom-vendor-flag: keep-me
  - name: VLESS-NODE
    type: vless
    server: 198.51.100.55
    port: 443
    uuid: 11111111-2222-3333-4444-555555555555

listeners:
  - name: app-dedicated
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: RES-STATIC
    rule: sub-rule-alpha
    users:
      - username: luser
        password: listener-secret-pwd

proxy-groups:
  - name: PROXY
    type: select
    use:
      - sub-main
  - name: FIRST-HOP-AUTO
    type: url-test
    use:
      - sub-main
    url: https://www.gstatic.com/generate_204
    interval: 300
    timeout: 5000
    tolerance: 20

rules:
  - IN-NAME,app-dedicated,RES-STATIC # keep listener rule comment
  - DOMAIN-SUFFIX,example.org,DIRECT # keep direct comment
  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve,src
  - AND,((DOMAIN-SUFFIX,foo.com),(DST-PORT,443)),PROXY
  - MATCH,PROXY
`;

test("R2-H3 & R5-H3: maskUrl conservatively masks path tokens, bare query tokens, and opaque query keys", () => {
  const masked = maskUrl(
    "https://user:pass@airport.example.com/subscribe/0123456789abcdef0123456789?token=secret&flag=meta",
  );
  assert.equal(masked, "https://••••@airport.example.com/subscribe/••••?token=••••&flag=••••");

  const shortToken = maskUrl("https://example.org/download/Ab12Cd34");
  assert.equal(shortToken, "https://example.org/download/••••");
  assert.ok(!shortToken.includes("Ab12Cd34"));

  // R5-H3: bare query tokens and unrecognized query keys are masked completely
  const bareQuery = maskUrl("https://example.org/sub?SENTINEL");
  assert.equal(bareQuery, "https://example.org/sub?••••");
  assert.ok(!bareQuery.includes("SENTINEL"));

  const mixedQuery = maskUrl("https://example.org/sub?SENTINEL&OPAQUE_KEY=val&flag=clash");
  assert.equal(mixedQuery, "https://example.org/sub?••••&••••=••••&flag=••••");
  assert.ok(!mixedQuery.includes("SENTINEL"));
  assert.ok(!mixedQuery.includes("OPAQUE_KEY"));
});

test("R2-H3: maskYamlSecrets redacts alias-backed secrets, inline payload sequences, authentication, users, and headers", () => {
  const aliasSecretYaml = `shared-value: &credential example-private-value
secret: *credential
proxy-providers:
  inline-sub:
    type: inline
    payload:
      - "ss://secret-inline-node-uri"
      - name: inline-socks
        type: socks5
        server: 198.51.100.9
        port: 1080
        password: inline-pwd-value
`;
  const maskedAlias = maskYamlSecrets(aliasSecretYaml);
  assert.ok(!maskedAlias.includes("example-private-value"));
  assert.ok(!maskedAlias.includes("secret-inline-node-uri"));
  assert.ok(!maskedAlias.includes("inline-pwd-value"));

  const maskedYaml = maskYamlSecrets(SAMPLE_CONFIG);
  assert.ok(!maskedYaml.includes("super-secret-token"));
  assert.ok(!maskedYaml.includes("topsecret123"));
  assert.ok(!maskedYaml.includes("abcdef123456"));
  assert.ok(!maskedYaml.includes("secret-header-val"));
  assert.ok(!maskedYaml.includes("res-secret-password"));
  assert.ok(!maskedYaml.includes("11111111-2222-3333-4444-555555555555"));
  assert.ok(!maskedYaml.includes("listener-secret-pwd"));
  assert.ok(maskedYaml.includes("# Top-level comment should survive edits"));
});

test("R2-H4: deleting unsupported proxy or removing/altering complex rules is rejected server-side", () => {
  assert.throws(() => mutateDeleteProxy(SAMPLE_CONFIG, "VLESS-NODE"), /受只读保护/);
  assert.throws(
    () =>
      mutateRules(SAMPLE_CONFIG, [
        "IN-NAME,app-dedicated,RES-STATIC",
        "DOMAIN-SUFFIX,example.org,DIRECT",
        "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve,src",
        "MATCH,PROXY",
      ]),
    /受只读保护/,
  );
});

test("R2-H1 & R2-H2: merge keys and referenced anchor definitions reject structured mutation", () => {
  const mergedYaml = `defaults: &defaults
  proxies:
    - { name: A, type: socks5, server: 192.0.2.1, port: 1080 }
<<: *defaults
rules:
  - MATCH,DIRECT
`;
  assert.throws(
    () =>
      mutateUpsertProxy(mergedYaml, {
        name: "B",
        type: "socks5",
        server: "192.0.2.2",
        port: 1080,
      }),
    /合并键/,
  );

  const sharedAnchorYaml = `mixed-port: 7890
proxies:
  - name: A
    type: socks5
    server: 192.0.2.1
    port: 1080
    password: &shared_password old-password
  - name: B
    type: socks5
    server: 192.0.2.2
    port: 1080
    password: *shared_password
rules:
  - MATCH,DIRECT
`;
  assert.throws(
    () =>
      mutateUpsertProxy(sharedAnchorYaml, {
        originalName: "A",
        name: "A",
        type: "socks5",
        server: "192.0.2.1",
        port: 1080,
        password: "new-password",
      }),
    /锚点/,
  );
});

test("R2-M1: editing commented rules and duplicate rules with sourceIndices preserves exact comments", () => {
  const dupYaml = `mixed-port: 7890
rules:
  - DOMAIN-SUFFIX,example.org,DIRECT # first comment
  - DOMAIN-SUFFIX,example.org,DIRECT # second comment
  - MATCH,DIRECT # fallback comment
`;
  const edited = mutateRules(
    dupYaml,
    ["DOMAIN-SUFFIX,example.org,PROXY", "DOMAIN-SUFFIX,example.org,DIRECT", "MATCH,DIRECT"],
    [0, 1, 2],
  );
  assert.ok(edited.includes("DOMAIN-SUFFIX,example.org,PROXY # first comment"));
  assert.ok(edited.includes("DOMAIN-SUFFIX,example.org,DIRECT # second comment"));
  assert.ok(edited.includes("MATCH,DIRECT # fallback comment"));
});

test("R2-M2 & R3-M5: nested IN-NAME, sub-rules, and multi-option targets block rename and delete", () => {
  const nestedYaml = `mixed-port: 7890
proxies:
  - name: STATIC-A
    type: socks5
    server: 198.51.100.1
    port: 1080
listeners:
  - name: app-a
    type: mixed
    listen: 127.0.0.1
    port: 7891
sub-rules:
  custom-sub:
    - IP-CIDR,10.0.0.0/8,STATIC-A,no-resolve,src
rules:
  - AND,((IN-NAME,app-a),(DST-PORT,443)),DIRECT
  - MATCH,DIRECT
`;
  assert.throws(() => mutateDeleteListener(nestedYaml, "app-a"), /复杂逻辑规则/);
  assert.throws(
    () =>
      mutateUpsertListener(nestedYaml, {
        originalName: "app-a",
        name: "app-b",
        type: "mixed",
        listen: "127.0.0.1",
        port: 7891,
      }),
    /复杂逻辑规则/,
  );
  // Multi-option trailing target inside sub-rules blocks proxy delete and rename
  assert.throws(() => mutateDeleteProxy(nestedYaml, "STATIC-A"), /sub-rules\.custom-sub/);
  assert.throws(
    () =>
      mutateUpsertProxy(nestedYaml, {
        originalName: "STATIC-A",
        name: "STATIC-B",
        type: "socks5",
        server: "198.51.100.1",
        port: 1080,
      }),
    /sub-rules\.custom-sub/,
  );
});

test("R3-H1, R5-H1 & R5-H2: two-pass redaction handles sensitive-anchored alias keys and sanitizes syntax diagnostics", () => {
  const aliasedAuthYaml = `key-pwd: &pwdKey password
key-auth: &authKey Authorization
key-complex: &complexKey
  nested: key
credentials: &creds
  - "admin:super-secret-pass"
authentication: *creds
shared-headers: &hdrs
  *authKey :
    - "Bearer super-secret-hdr"
proxies:
  - name: P1
    type: socks5
    server: 198.51.100.1
    port: 1080
    *pwdKey : aliased-key-secret
    *complexKey :
      inner: unclassifiable-key-secret
proxy-providers:
  s1:
    type: http
    url: https://example.org/sub/token123
    header: *hdrs
`;
  const masked = maskYamlSecrets(aliasedAuthYaml);
  assert.ok(!masked.includes("super-secret-pass"));
  assert.ok(!masked.includes("super-secret-hdr"));
  assert.ok(!masked.includes("aliased-key-secret"));
  assert.ok(!masked.includes("unclassifiable-key-secret"));
  assert.ok(!masked.includes("token123"));

  // R5-H1: key anchor defined inside a sensitive field must still classify later alias keys before mutation
  const sensitiveKeyAnchorYaml = `secret: &field password
proxies:
  - name: P1
    type: socks5
    server: 198.51.100.1
    port: 1080
    *field : SENTINEL_VALUE
`;
  const maskedSensitiveKey = maskYamlSecrets(sensitiveKeyAnchorYaml);
  assert.ok(!maskedSensitiveKey.includes("password"));
  assert.ok(!maskedSensitiveKey.includes("SENTINEL_VALUE"));

  // R5-H2: malformed YAML diagnostics report error code + location without exposing source excerpts
  const malformedWithSecret = `secret: TOP_SECRET_EXCERPT_123
proxies:
  - [BAD_SECRET_TOKEN_456
`;
  assert.throws(
    () => maskYamlSecrets(malformedWithSecret),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.match(msg, /语法错误/);
      assert.match(msg, /第 \d+ 行/);
      assert.ok(!msg.includes("TOP_SECRET_EXCERPT_123"));
      assert.ok(!msg.includes("BAD_SECRET_TOKEN_456"));
      return true;
    },
  );
  assert.throws(
    () => parseConfigSummary(malformedWithSecret),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.match(msg, /解析失败/);
      assert.match(msg, /第 \d+ 行/);
      assert.ok(!msg.includes("TOP_SECRET_EXCERPT_123"));
      assert.ok(!msg.includes("BAD_SECRET_TOKEN_456"));
      return true;
    },
  );
});

test("R5-M1, R5-M2 & R5-M3: alias key mutation guard, comment-preserving unchanged group lists, and US filter semantics", () => {
  // R5-M1: structured mutation rejects alias-backed mapping keys instead of silently skipping clearPassword
  const aliasedKeyProxyYaml = `mixed-port: 7890
key-pwd: &pwdKey password
proxies:
  - name: P1
    type: socks5
    server: 198.51.100.1
    port: 1080
    *pwdKey : aliased-key-secret
rules:
  - MATCH,DIRECT
`;
  assert.throws(
    () =>
      mutateUpsertProxy(aliasedKeyProxyYaml, {
        originalName: "P1",
        name: "P1",
        type: "socks5",
        server: "198.51.100.1",
        port: 1080,
        clearPassword: true,
      }),
    /别名引用/,
  );

  // R5-M2: resubmitting unchanged use and proxies preserves inline comments on both lists
  const commentedGroupYaml = `mixed-port: 7890
proxy-providers:
  p1:
    type: http
    url: https://example.org/p1
proxy-groups:
  - name: AUTO-HOP
    type: url-test
    use:
      - p1 # keep sub comment
    proxies:
      - DIRECT # keep static member comment
    url: https://www.gstatic.com/generate_204
    interval: 300
rules:
  - MATCH,AUTO-HOP
`;
  const filterOnlyResubmitted = mutateUpsertGroup(commentedGroupYaml, {
    originalName: "AUTO-HOP",
    name: "AUTO-HOP",
    type: "select",
    use: ["p1"],
    proxies: ["DIRECT"],
    filter: US_ONLY_FILTER,
  });
  assert.ok(filterOnlyResubmitted.includes("# keep sub comment"));
  assert.ok(filterOnlyResubmitted.includes("# keep static member comment"));

  // R5-M3: US_ONLY_FILTER and US_CMIN_FILTER boundaries and provider filter assessment
  const usOnlyRe = compileFilterRegex(US_ONLY_FILTER);
  const usCminRe = compileFilterRegex(US_CMIN_FILTER);
  assert.ok(usOnlyRe);
  assert.ok(usCminRe);
  assert.equal(usOnlyRe.test("US-01"), true);
  assert.equal(usOnlyRe.test("☀US-美国SJC-[CMIN2][三网优]-1x"), true);
  assert.equal(usOnlyRe.test("AUS-01"), false);
  assert.equal(usOnlyRe.test("Russia-01"), false);
  assert.equal(usCminRe.test("☀US-美国SJC-[CMIN2][三网优]-1x"), true);
  assert.equal(usCminRe.test("US-01 CMIN2"), true);
  assert.equal(usCminRe.test("AUS-CMIN"), false);
  assert.equal(usCminRe.test("Russia-CMIN"), false);
  assert.equal(usCminRe.test("US-01"), false);

  assert.equal(isUsOnlyGroupFilter(US_ONLY_FILTER), true);
  assert.equal(isUsOnlyGroupFilter(US_CMIN_FILTER), true);
  assert.equal(isUsOnlyGroupFilter(".*"), false);

  assert.equal(assessProviderFilterForUs(""), "ok");
  assert.equal(assessProviderFilterForUs(".*"), "ok");
  assert.equal(assessProviderFilterForUs("(?i)(?:US-|美国|美國|🇺🇸).*CMIN"), "ok");
  assert.equal(assessProviderFilterForUs("^AUS-"), "excludes-us");
  assert.equal(assessProviderFilterForUs("日本|新加坡"), "excludes-us");
  assert.equal(assessProviderFilterForUs("(?i:US|美国)"), "unknown");

  // R6-M4: RE2-only escapes/constructs (\A, \z, \Q...\E, POSIX classes, \p{...}) assess conservatively as "unknown"
  assert.equal(assessProviderFilterForUs("\\AUS-"), "unknown");
  assert.equal(assessProviderFilterForUs("US-\\z"), "unknown");
  assert.equal(assessProviderFilterForUs("\\QUS-\\E"), "unknown");
  assert.equal(assessProviderFilterForUs("[[:alpha:]]"), "unknown");
  assert.equal(assessProviderFilterForUs("\\p{Han}"), "unknown");
  assert.equal(assessProviderFilterForUs("\\\\AUS-"), "excludes-us");

  // R6-M5: provider exclusion filters are evaluated together with inclusion filters
  assert.equal(assessProviderFilterForUs("", US_ONLY_FILTER), "excludes-us");
  assert.equal(assessProviderFilterForUs(".*", "日本|新加坡"), "ok");
  assert.equal(assessProviderFilterForUs("", "\\AUS-"), "unknown");

  // R7-M3: braced hex escapes (\x{...}) return "unknown" and Unicode rune semantics match flag emoji
  assert.equal(assessProviderFilterForUs("^\\x{55}S-"), "unknown");
  assert.equal(assessProviderFilterForUs("^.{2} 美国"), "ok");
  assert.equal(compileFilterRegex("^.{2} 美国")?.test("🇺🇸 美国 01"), true);
});

test("R7-H1, R7-H2, R7-H3 & R7-M1: exact whitespace references, provider named token, select group URL redaction, and unredacted delete guards", () => {
  // R7-H1: renaming "Edge" must NOT retarget a group referencing only " Edge "
  const wsRefYaml = `mixed-port: 7890
proxies:
  - name: "Edge"
    type: socks5
    server: 198.51.100.1
    port: 1080
  - name: " Edge "
    type: socks5
    server: 198.51.100.2
    port: 1081
    dialer-proxy: " Edge "
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: " Edge "
proxy-groups:
  - name: G1
    type: select
    proxies:
      - " Edge "
rules:
  - MATCH,G1
`;
  const renamedEdge = mutateUpsertProxy(wsRefYaml, {
    originalName: "Edge",
    name: "Edge2",
    type: "socks5",
    server: "198.51.100.1",
    port: 1080,
  });
  const renamedSummary = parseConfigSummary(renamedEdge);
  assert.deepEqual(renamedSummary.groups[0].proxies, [" Edge "]);
  assert.equal(renamedSummary.listeners[0].proxy, " Edge ");

  // Editing an unrelated listener port preserves existing whitespace-padded proxy reference verbatim
  const editedPort = mutateUpsertListener(wsRefYaml, {
    originalName: "app",
    name: "app",
    type: "mixed",
    listen: "127.0.0.1",
    port: 7892,
    proxy: " Edge ",
  });
  assert.equal(parseConfigSummary(editedPort).listeners[0].proxy, " Edge ");

  // R7-H2: a provider literally named `token` keeps its filter and health-check.enable intact while still masking url
  const tokenProviderYaml = `mixed-port: 7890
proxy-providers:
  token:
    type: http
    url: "https://airport.example.com/sub/SECRET_SUB_TOKEN"
    filter: US
    health-check:
      enable: true
      url: https://www.gstatic.com/generate_204
      interval: 300
rules:
  - MATCH,DIRECT
`;
  const tokenSummary = parseConfigSummary(tokenProviderYaml);
  assert.equal(tokenSummary.providers[0].name, "token");
  assert.equal(tokenSummary.providers[0].filter, "US");
  assert.equal(tokenSummary.providers[0].healthCheck.enable, true);
  assert.ok(!tokenSummary.providers[0].urlMasked.includes("SECRET_SUB_TOKEN"));
  const maskedTokenYaml = maskYamlSecrets(tokenProviderYaml);
  assert.ok(!maskedTokenYaml.includes("SECRET_SUB_TOKEN"));
  assert.ok(maskedTokenYaml.includes("filter: US"));
  assert.ok(maskedTokenYaml.includes("enable: true"));

  // R7-H3: `select` group URL without `interval`/`path`/`behavior`/`header` is redacted across both preview and summary
  const selectGroupUrlYaml = `mixed-port: 7890
proxy-groups:
  - name: G1
    type: select
    url: &probe "https://example.org/check?token=SENTINEL_GROUP_URL"
    filter: *probe
    proxies:
      - DIRECT
rules:
  - MATCH,G1
`;
  const maskedGroupPreview = maskYamlSecrets(selectGroupUrlYaml);
  assert.ok(!maskedGroupPreview.includes("SENTINEL_GROUP_URL"));
  const groupUrlSummary = parseConfigSummary(selectGroupUrlYaml);
  assert.ok(!JSON.stringify(groupUrlSummary.groups).includes("SENTINEL_GROUP_URL"));

  // R7-M1: deletion guards inspect unredacted references even when a reference aliases a sensitive scalar
  const sensitiveRefYaml = `mixed-port: 7890
secret: &edgeRef Edge
proxies:
  - name: Edge
    type: socks5
    server: 198.51.100.1
    port: 1080
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: *edgeRef
rules:
  - MATCH,DIRECT
`;
  assert.throws(() => mutateDeleteProxy(sensitiveRefYaml, "Edge"), /仍被引用/);
});

test("R8-H1, R8-H3, R8-M1 & R8-M2: sanitized delete errors, whitespace rule target guards, aliased identifier containers, and verbatim regex filters", () => {
  // R8-H1: delete dependency errors mask sensitive aliased listener/group names
  const privateListenerNameYaml = `mixed-port: 7890
secret: &s PRIVATE_IDENTIFIER
proxies:
  - name: Edge
    type: socks5
    server: 198.51.100.1
    port: 1080
listeners:
  - name: *s
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: Edge
rules:
  - MATCH,DIRECT
`;
  assert.throws(
    () => mutateDeleteProxy(privateListenerNameYaml, "Edge"),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.match(msg, /仍被引用/);
      assert.ok(!msg.includes("PRIVATE_IDENTIFIER"));
      return true;
    },
  );

  // R8-H3: whitespace-padded names are excluded from availableTargets and rejected in structured rules
  const wsTargetYaml = `mixed-port: 7890
proxies:
  - name: "Edge"
    type: socks5
    server: 198.51.100.1
    port: 1080
  - name: " Edge "
    type: socks5
    server: 198.51.100.2
    port: 1081
rules:
  - MATCH,DIRECT
`;
  const wsTargetSummary = parseConfigSummary(wsTargetYaml);
  assert.ok(wsTargetSummary.availableTargets.includes("Edge"));
  assert.ok(!wsTargetSummary.availableTargets.includes(" Edge "));
  assert.throws(() => mutateRules(wsTargetYaml, ["DOMAIN-SUFFIX,a.com, Edge ", "MATCH,DIRECT"]), /首尾空白字符/);
  assert.throws(() => mutateRules(wsTargetYaml, ["IN-NAME, agy ,Edge", "MATCH,DIRECT"]), /首尾空白字符/);

  // R8-M1: anchored identifier container defined earlier preserves provider metadata for a provider named `token`
  const anchoredContainerYaml = `mixed-port: 7890
definitions: &subscriptions
  token:
    type: http
    url: https://example.org/sub/PRIVATE_CONTAINER_TOK
    filter: US
    health-check:
      enable: true

proxy-providers: *subscriptions
rules:
  - MATCH,DIRECT
`;
  const anchoredSummary = parseConfigSummary(anchoredContainerYaml);
  assert.equal(anchoredSummary.providers[0].name, "token");
  assert.equal(anchoredSummary.providers[0].filter, "US");
  assert.equal(anchoredSummary.providers[0].healthCheck.enable, true);
  assert.ok(!anchoredSummary.providers[0].urlMasked.includes("PRIVATE_CONTAINER_TOK"));
  const anchoredMaskedYaml = maskYamlSecrets(anchoredContainerYaml);
  assert.ok(!anchoredMaskedYaml.includes("PRIVATE_CONTAINER_TOK"));
  assert.ok(anchoredMaskedYaml.includes("filter: US"));
  assert.ok(anchoredMaskedYaml.includes("enable: true"));

  // R8-M2: regex filters preserve literal leading/trailing spaces through assessment and mutation
  assert.equal(assessProviderFilterForUs(" US-"), "excludes-us");
  assert.equal(compileFilterRegex(" US-")?.test("US-01"), false);
  assert.equal(compileFilterRegex(" US-")?.test(" US-01"), true);

  const verbatimFilterYaml = `mixed-port: 7890
proxy-providers:
  p1:
    type: http
    url: https://example.org/p1
proxy-groups:
  - name: G1
    type: select
    use:
      - p1
rules:
  - MATCH,G1
`;
  const savedProvFilter = mutateUpsertProvider(verbatimFilterYaml, {
    originalName: "p1",
    name: "p1",
    url: "",
    filter: " US-",
  });
  assert.equal(parseConfigSummary(savedProvFilter).providers[0].filter, " US-");

  const savedGroupFilter = mutateUpsertGroup(savedProvFilter, {
    originalName: "G1",
    name: "G1",
    type: "select",
    filter: " US-",
  });
  assert.equal(parseConfigSummary(savedGroupFilter).groups[0].filter, " US-");
});

test("R9-H1, R9-H2, R9-H3, R9-H5 & R9-M1: section-named providers, comma-free rename cascades, static masked chain resolution, sanitized sub-rules errors, and padded read-only rules", () => {
  // R9-H1: providers literally named `proxy-providers`, `rule-providers`, and `sub-rules` still mask their URLs
  const sectionNamedProvidersYaml = `mixed-port: 7890
definitions: &subs
  proxy-providers:
    type: http
    url: https://example.org/sub/PRIVATE_URL_1
  rule-providers:
    type: http
    url: https://example.org/sub/PRIVATE_URL_2
  sub-rules:
    type: http
    url: https://example.org/sub/PRIVATE_URL_3
proxy-providers: *subs
rules:
  - MATCH,DIRECT
`;
  const maskedSectionNames = maskYamlSecrets(sectionNamedProvidersYaml);
  assert.ok(!maskedSectionNames.includes("PRIVATE_URL_1"));
  assert.ok(!maskedSectionNames.includes("PRIVATE_URL_2"));
  assert.ok(!maskedSectionNames.includes("PRIVATE_URL_3"));
  const directSectionNamedYaml = `mixed-port: 7890
proxy-providers:
  proxy-providers:
    type: http
    url: https://example.org/sub/DIRECT_PRIVATE_1
  rule-providers:
    type: http
    url: https://example.org/sub/DIRECT_PRIVATE_2
  sub-rules:
    type: http
    url: https://example.org/sub/DIRECT_PRIVATE_3
rules:
  - MATCH,DIRECT
`;
  const maskedDirectSectionNames = maskYamlSecrets(directSectionNamedYaml);
  assert.ok(!maskedDirectSectionNames.includes("DIRECT_PRIVATE_1"));
  assert.ok(!maskedDirectSectionNames.includes("DIRECT_PRIVATE_2"));
  assert.ok(!maskedDirectSectionNames.includes("DIRECT_PRIVATE_3"));
  const directSummary = parseConfigSummary(directSectionNamedYaml);
  assert.ok(!JSON.stringify(directSummary.providers).includes("DIRECT_PRIVATE_"));

  // R9-H2: comma-containing names are rejected across proxy, group, listener, rule-provider renames and formatRuleString
  const commaBaseYaml = `mixed-port: 7890
proxies:
  - name: Edge
    type: socks5
    server: 198.51.100.1
    port: 1080
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: Edge
proxy-groups:
  - name: G1
    type: select
    proxies:
      - Edge
rule-providers:
  rp1:
    type: file
    behavior: classical
    path: ./rules/rp1.yaml
rules:
  - IP-CIDR,10.0.0.0/8,Edge
  - MATCH,G1
`;
  assert.throws(
    () =>
      mutateUpsertProxy(commaBaseYaml, {
        originalName: "Edge",
        name: "DIRECT,no-resolve",
        type: "socks5",
        server: "198.51.100.1",
        port: 1080,
      }),
    /逗号/,
  );
  assert.throws(
    () =>
      mutateUpsertGroup(commaBaseYaml, {
        originalName: "G1",
        name: "DIRECT,no-resolve",
        type: "select",
      }),
    /逗号/,
  );
  assert.throws(
    () =>
      mutateUpsertListener(commaBaseYaml, {
        originalName: "app",
        name: "app,extra",
        type: "mixed",
        listen: "127.0.0.1",
        port: 7891,
      }),
    /逗号/,
  );
  assert.throws(
    () =>
      mutateUpsertRuleProvider(commaBaseYaml, {
        originalName: "rp1",
        name: "rp1,extra",
        type: "file",
        behavior: "classical",
      }),
    /逗号/,
  );
  assert.throws(
    () => formatRuleString({ type: "IP-CIDR", payload: "10.0.0.0/8", target: "DIRECT,no-resolve" }),
    /逗号/,
  );

  // R9-H3: distinct masked static proxies resolve separate chain identities and block placeholder deletion collisions
  const dualMaskedYaml = `mixed-port: 7890
proxies:
  - name: &s1 SECRET_STATIC_ONE
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: *s1
  - name: &s2 SECRET_STATIC_TWO
    type: socks5
    server: 198.51.100.2
    port: 1081
    password: *s2
  - name: "••••••••"
    type: socks5
    server: 198.51.100.3
    port: 1082
listeners:
  - name: app1
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: *s1
  - name: app2
    type: mixed
    listen: 127.0.0.1
    port: 7892
    proxy: *s2
rules:
  - MATCH,DIRECT
`;
  const dualSummary = parseConfigSummary(dualMaskedYaml);
  assert.equal(dualSummary.proxies[0].masked, true);
  assert.equal(dualSummary.proxies[0].editable, false);
  assert.equal(dualSummary.proxies[1].masked, true);
  assert.equal(dualSummary.proxies[1].editable, false);
  const chains = buildChainSummaries(dualSummary, {});
  assert.equal(chains[0].expectedIp, "198.51.100.1");
  assert.equal(chains[0].boundProxyIndex, 0);
  assert.equal(chains[1].expectedIp, "198.51.100.2");
  assert.equal(chains[1].boundProxyIndex, 1);
  assert.throws(() => mutateDeleteProxy(dualMaskedYaml, "••••••••"), /脱敏占位标签冲突/);

  // R9-H5: aliased sensitive sub-rules key is sanitized in nested-reference diagnostics
  const secretSubRuleYaml = `mixed-port: 7890
secret: &subSec PRIVATE_SUBRULE_KEY
proxies:
  - name: Edge
    type: socks5
    server: 198.51.100.1
    port: 1080
sub-rules:
  *subSec :
    - MATCH,Edge
rules:
  - MATCH,DIRECT
`;
  assert.throws(
    () => mutateDeleteProxy(secretSubRuleYaml, "Edge"),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.match(msg, /sub-rules\./);
      assert.ok(!msg.includes("PRIVATE_SUBRULE_KEY"));
      return true;
    },
  );

  // R9-M1: padded rule tokens are marked read-only, preserved verbatim on reorder, and block ambiguous rename cascades
  const paddedRuleYaml = `mixed-port: 7890
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
rules:
  - "IN-NAME, app ,DIRECT"
  - DOMAIN-SUFFIX,example.org,DIRECT
  - MATCH,DIRECT
`;
  const paddedSummary = parseConfigSummary(paddedRuleYaml);
  assert.equal(paddedSummary.rules[0].editable, false);
  assert.equal(paddedSummary.rules[0].raw, "IN-NAME, app ,DIRECT");
  assert.throws(
    () => mutateRules(paddedRuleYaml, ["IN-NAME,app,REJECT", "DOMAIN-SUFFIX,example.org,DIRECT", "MATCH,DIRECT"]),
    /受保护规则/,
  );
  const reorderedWithPadded = mutateRules(
    paddedRuleYaml,
    ["DOMAIN-SUFFIX,example.org,DIRECT", "IN-NAME, app ,DIRECT", "MATCH,DIRECT"],
    [1, 0, 2],
  );
  assert.ok(reorderedWithPadded.includes("IN-NAME, app ,DIRECT"));
  assert.throws(
    () =>
      mutateUpsertListener(paddedRuleYaml, {
        originalName: "app",
        name: "app2",
        type: "mixed",
        listen: "127.0.0.1",
        port: 7891,
      }),
    /复杂逻辑规则或只读规则/,
  );
});

test("R10-H1, R10-H3, R10-H4, R10-H5, R10-H6, R10-M1 & R10-M2: quoted '<<' provider, masked static rules, sanitized cascade errors, whole-entry alias collisions, non-collapsing masked provider keys, and outer-padded rule reorder", () => {
  // R10-H1: quoted literal provider keys "<<" and '<<' (direct and anchored) mask their subscription URLs
  const quotedDoubleMergeProviderYaml = `mixed-port: 7890
proxy-providers:
  "<<":
    type: http
    url: https://example.org/sub/QUOTED_MERGE_SECRET_1
rules:
  - MATCH,DIRECT
`;
  const quotedSingleMergeProviderYaml = `mixed-port: 7890
proxy-providers:
  '<<':
    type: http
    url: https://example.org/sub/QUOTED_MERGE_SECRET_2
rules:
  - MATCH,DIRECT
`;
  assert.ok(!maskYamlSecrets(quotedDoubleMergeProviderYaml).includes("QUOTED_MERGE_SECRET_1"));
  assert.ok(!maskYamlSecrets(quotedSingleMergeProviderYaml).includes("QUOTED_MERGE_SECRET_2"));

  const anchoredQuotedMergeYaml = `mixed-port: 7890
defs: &subs
  "<<":
    type: http
    url: https://example.org/sub/ANCHORED_QUOTED_MERGE_SECRET
proxy-providers: *subs
rules:
  - MATCH,DIRECT
`;
  assert.ok(!maskYamlSecrets(anchoredQuotedMergeYaml).includes("ANCHORED_QUOTED_MERGE_SECRET"));

  // R10-H3: literal rule referencing a redacted group name is masked, read-only, and survives reorder without writing masks to disk
  const maskedRuleRefYaml = `mixed-port: 7890
secret: &grpSec PRIVATE_GROUP
proxy-groups:
  - name: *grpSec
    type: select
    proxies:
      - DIRECT
rules:
  - DOMAIN-SUFFIX,example.org,DIRECT
  - MATCH,PRIVATE_GROUP
`;
  const maskedRuleSummary = parseConfigSummary(maskedRuleRefYaml);
  assert.equal(maskedRuleSummary.rules[1].editable, false);
  assert.ok(!maskedRuleSummary.rules[1].raw.includes("PRIVATE_GROUP"));
  assert.ok(!maskedRuleSummary.rules[1].target.includes("PRIVATE_GROUP"));
  // Reordering with masked display string passed back via sourceIndices keeps original PRIVATE_GROUP on disk
  const reorderedMaskedRules = mutateRules(
    maskedRuleRefYaml,
    [maskedRuleSummary.rules[1].raw, maskedRuleSummary.rules[0].raw],
    [1, 0],
  );
  assert.ok(reorderedMaskedRules.includes("MATCH,PRIVATE_GROUP"));
  assert.ok(!reorderedMaskedRules.includes("MATCH,••••••••"));

  // R10-H4: rename cascade errors sanitize sensitive aliased group names
  const cascadeSecretGroupYaml = `mixed-port: 7890
secret: &gSec PRIVATE_CASCADE_GROUP
proxies:
  - name: Edge
    type: socks5
    server: 198.51.100.1
    port: 1080
proxy-groups:
  - &sharedGrp
    name: *gSec
    type: select
    proxies:
      - Edge
mirror-group: *sharedGrp
rules:
  - MATCH,DIRECT
`;
  assert.throws(
    () =>
      mutateUpsertProxy(cascadeSecretGroupYaml, {
        originalName: "Edge",
        name: "Edge2",
        type: "socks5",
        server: "198.51.100.1",
        port: 1080,
      }),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.match(msg, /被其他别名引用/);
      assert.ok(!msg.includes("PRIVATE_CASCADE_GROUP"));
      return true;
    },
  );

  // R10-H5 & R10-H6: whole-entry aliased masked proxy blocks deleting/targeting literal placeholder `••••••••`, and rule-provider upsert checks collisions too
  const wholeEntryAliasYaml = `mixed-port: 7890
secret: &pSec SECRET_WHOLE_ENTRY
tpl-proxy: &aliasedMasked
  name: *pSec
  type: socks5
  server: 198.51.100.1
  port: 1080
proxies:
  - *aliasedMasked
  - name: "••••••••"
    type: socks5
    server: 198.51.100.2
    port: 1081
rule-providers:
  *pSec :
    type: file
    behavior: classical
    path: ./rules/s.yaml
  "••••••••":
    type: file
    behavior: classical
    path: ./rules/lit.yaml
rules:
  - MATCH,DIRECT
`;
  assert.throws(() => mutateDeleteProxy(wholeEntryAliasYaml, "••••••••"), /脱敏占位标签冲突/);
  assert.throws(
    () =>
      mutateUpsertListener(wholeEntryAliasYaml, {
        name: "app",
        type: "mixed",
        listen: "127.0.0.1",
        port: 7891,
        proxy: "••••••••",
      }),
    /脱敏占位标签冲突/,
  );
  assert.throws(
    () =>
      mutateUpsertRuleProvider(wholeEntryAliasYaml, {
        originalName: "••••••••",
        name: "••••••••",
        type: "file",
        behavior: "domain",
      }),
    /脱敏占位标签冲突/,
  );

  // R10-M1: two distinct providers whose keys both mask to `••••••••` do not collapse or misalign a third provider
  const dualMaskedProvidersYaml = `mixed-port: 7890
secret: &k1 SECRET_PROV_KEY_1
proxies:
  - name: P1
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: &k2 SECRET_PROV_KEY_2
proxy-providers:
  *k1 :
    type: http
    url: https://one.example.org/sub/tok1
    filter: FILTER_ONE
  *k2 :
    type: http
    url: https://two.example.org/sub/tok2
    filter: FILTER_TWO
  ordinary:
    type: http
    url: https://three.example.org/sub/tok3
    filter: FILTER_THREE
rules:
  - MATCH,DIRECT
`;
  const dualProvSummary = parseConfigSummary(dualMaskedProvidersYaml);
  assert.equal(dualProvSummary.providers.length, 3);
  assert.equal(dualProvSummary.providers[0].masked, true);
  assert.equal(dualProvSummary.providers[0].filter, "FILTER_ONE");
  assert.equal(dualProvSummary.providers[1].masked, true);
  assert.equal(dualProvSummary.providers[1].filter, "FILTER_TWO");
  assert.equal(dualProvSummary.providers[2].name, "ordinary");
  assert.equal(dualProvSummary.providers[2].masked, false);
  assert.equal(dualProvSummary.providers[2].filter, "FILTER_THREE");

  // R10-M2: existing outer-padded rule survives reorder verbatim while new outer-padded rules are rejected
  const outerPaddedRuleYaml = `mixed-port: 7890
rules:
  - DOMAIN-SUFFIX,example.org,DIRECT
  - "MATCH,DIRECT "
`;
  const outerPaddedSummary = parseConfigSummary(outerPaddedRuleYaml);
  assert.equal(outerPaddedSummary.rules[1].editable, false);
  assert.equal(outerPaddedSummary.rules[1].raw, "MATCH,DIRECT ");
  const reorderedOuter = mutateRules(
    outerPaddedRuleYaml,
    ["MATCH,DIRECT ", "DOMAIN-SUFFIX,example.org,DIRECT"],
    [1, 0],
  );
  assert.ok(reorderedOuter.includes("MATCH,DIRECT "));
  assert.throws(
    () => mutateRules(outerPaddedRuleYaml, [" DOMAIN-SUFFIX,a.com,DIRECT ", "MATCH,DIRECT "]),
    /首尾空白字符/,
  );

  // syncAutoGroup: editing a select group's subscriptions/filter atomically updates its nested url-test companion group
  const autoManualPairYaml = `mixed-port: 7890
proxy-providers:
  s1:
    type: http
    url: https://example.org/s1
  s2:
    type: http
    url: https://example.org/s2
proxy-groups:
  - name: AGY-US-AUTO
    type: url-test
    use:
      - s1
    url: https://www.gstatic.com/generate_204
    interval: 300
  - name: AGY-US-HOP
    type: select
    proxies:
      - AGY-US-AUTO
    use:
      - s1
rules:
  - MATCH,AGY-US-HOP
`;
  const syncedPair = mutateUpsertGroup(autoManualPairYaml, {
    originalName: "AGY-US-HOP",
    name: "AGY-US-HOP",
    type: "select",
    use: ["s1", "s2"],
    filter: US_ONLY_FILTER,
    syncAutoGroup: "AGY-US-AUTO",
  });
  const syncedSummary = parseConfigSummary(syncedPair);
  assert.deepEqual(syncedSummary.groups[0].use, ["s1", "s2"]);
  assert.equal(syncedSummary.groups[0].filter, US_ONLY_FILTER);
  assert.deepEqual(syncedSummary.groups[1].use, ["s1", "s2"]);
  assert.equal(syncedSummary.groups[1].filter, US_ONLY_FILTER);
  assert.deepEqual(syncedSummary.groups[1].proxies, ["AGY-US-AUTO"]);

  // syncAutoGroup must reject unrelated groups that are not direct members of the select group
  const unrelatedAutoYaml = `${autoManualPairYaml.replace(
    "rules:",
    `  - name: OTHER-AUTO
    type: url-test
    use:
      - s1
    url: https://www.gstatic.com/generate_204
    interval: 300
rules:`,
  )}`;
  assert.throws(
    () =>
      mutateUpsertGroup(unrelatedAutoYaml, {
        originalName: "AGY-US-HOP",
        name: "AGY-US-HOP",
        type: "select",
        use: ["s1", "s2"],
        syncAutoGroup: "OTHER-AUTO",
      }),
    /直属成员/,
  );
});

test("R11-H1, R11-H2, R11-M1, R11-M2 & R11-M3: short masked rule targets, literal reference redaction in preview/summary, unconditional 1-2 char controller sanitization, per-occurrence padded rule checks, and sub-rules placeholder guard", () => {
  // R11-H1: short (3-char) sensitive entity name in rules is masked, read-only, and restored via sourceIndices
  const shortRuleSecretYaml = `mixed-port: 7890
secret: &s abc
proxy-groups:
  - name: *s
    type: select
    proxies:
      - DIRECT
rules:
  - DOMAIN-SUFFIX,abc.com,DIRECT
  - IN-NAME,abc,DIRECT
  - SUB-RULE,(IN-NAME,abc),abc
  - MATCH,abc
`;
  const shortSummary = parseConfigSummary(shortRuleSecretYaml);
  assert.equal(shortSummary.rules[0].raw, "DOMAIN-SUFFIX,abc.com,DIRECT");
  assert.equal(shortSummary.rules[0].editable, true);
  assert.equal(shortSummary.rules[1].raw, "IN-NAME,••••••••,DIRECT");
  assert.equal(shortSummary.rules[1].editable, false);
  assert.equal(shortSummary.rules[2].raw, "SUB-RULE,(IN-NAME,••••••••),••••••••");
  assert.equal(shortSummary.rules[2].editable, false);
  assert.equal(shortSummary.rules[3].raw, "MATCH,••••••••");
  assert.equal(shortSummary.rules[3].editable, false);

  const shortPreview = maskYamlSecrets(shortRuleSecretYaml);
  assert.ok(!shortPreview.includes("MATCH,abc"));
  assert.ok(!shortPreview.includes("IN-NAME,abc"));
  assert.ok(shortPreview.includes("DOMAIN-SUFFIX,abc.com,DIRECT"));

  // Reordering ordinary rule preserves masked short-name rules verbatim on disk without writing placeholders
  const reorderedShort = mutateRules(
    shortRuleSecretYaml,
    [
      "DOMAIN-SUFFIX,example.org,DIRECT",
      "DOMAIN-SUFFIX,abc.com,DIRECT",
      "IN-NAME,••••••••,DIRECT",
      "SUB-RULE,(IN-NAME,••••••••),••••••••",
      "MATCH,••••••••",
    ],
    [null, 0, 1, 2, 3],
  );
  assert.ok(reorderedShort.includes("MATCH,abc"));
  assert.ok(reorderedShort.includes("IN-NAME,abc,DIRECT"));
  assert.ok(!reorderedShort.includes("MATCH,••••••••"));
  // Attempting to delete or alter MATCH,abc must be blocked
  assert.throws(
    () =>
      mutateRules(
        shortRuleSecretYaml,
        ["DOMAIN-SUFFIX,abc.com,DIRECT", "IN-NAME,••••••••,DIRECT", "SUB-RULE,(IN-NAME,••••••••),••••••••", "MATCH,DIRECT"],
        [0, 1, 2, 3],
      ),
    /只读保护/,
  );

  // R11-H2: independent literal references across YAML preview & static topology are consistently redacted
  const literalRefsYaml = `mixed-port: 7890
secret: &sec PRIVATE_GROUP
proxy-providers:
  PRIVATE_GROUP:
    type: http
    url: https://example.org/sub
proxies:
  - name: Edge
    type: socks5
    server: 198.51.100.1
    port: 1080
    dialer-proxy: PRIVATE_GROUP
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: PRIVATE_GROUP
    rule: PRIVATE_GROUP
proxy-groups:
  - name: *sec
    type: select
    proxies:
      - DIRECT
  - name: Outer
    type: select
    use:
      - PRIVATE_GROUP
    proxies:
      - PRIVATE_GROUP
sub-rules:
  PRIVATE_GROUP:
    - MATCH,PRIVATE_GROUP
rules:
  - MATCH,PRIVATE_GROUP
`;
  const literalPreview = maskYamlSecrets(literalRefsYaml);
  assert.ok(!literalPreview.includes("PRIVATE_GROUP"));
  const literalSummary = parseConfigSummary(literalRefsYaml);
  assert.equal(literalSummary.proxies[0].dialerProxy, "••••••••");
  assert.equal(literalSummary.listeners[0].proxy, "••••••••");
  assert.equal(literalSummary.listeners[0].rule, "••••••••");
  assert.deepEqual(literalSummary.groups[1].use, ["••••••••"]);
  assert.deepEqual(literalSummary.groups[1].proxies, ["••••••••"]);
  assert.equal(literalSummary.rules[0].raw, "MATCH,••••••••");
  // Internal rawTopology retains unredacted provider/group references
  assert.deepEqual(literalSummary.rawTopology.groups[1].use, ["PRIVATE_GROUP"]);
  assert.deepEqual(literalSummary.rawTopology.groups[1].proxies, ["PRIVATE_GROUP"]);

  // R11-M1: unconditional 1-2 char secret sanitization regardless of punctuation or delimiter absence
  const d1 = sanitizeControllerDiagnostic(
    "Mihomo API GET /version 失败（HTTP 401）：invalid credential=prefix_ab",
    new Map(),
    ["ab"],
  );
  assert.ok(!d1.includes("ab"));
  assert.ok(d1.includes("HTTP 401"));
  const d2 = sanitizeControllerDiagnostic(
    "Unexpected token prefix_ab in JSON",
    new Map(),
    ["ab"],
  );
  assert.ok(!d2.includes("ab"));
  const d3 = sanitizeControllerDiagnostic(
    "Mihomo API GET /version 失败（HTTP 401）：bad 40",
    new Map(),
    ["40"],
  );
  assert.ok(!d3.includes("40"));

  // R11-M2: duplicate padded rule submitted alongside one existing padded rule is rejected
  const onePaddedYaml = `mixed-port: 7890
rules:
  - "MATCH,DIRECT "
`;
  assert.throws(
    () => mutateRules(onePaddedYaml, ["MATCH,DIRECT ", "MATCH,DIRECT "], [0, null]),
    /首尾空白字符/,
  );
  assert.throws(
    () => mutateRules(onePaddedYaml, ["MATCH,DIRECT ", "MATCH,DIRECT "], [0, 0]),
    /首尾空白字符/,
  );
  assert.throws(
    () => mutateRules(onePaddedYaml, ["MATCH,DIRECT ", "MATCH,DIRECT "]),
    /首尾空白字符/,
  );

  // R11-M3: listener.rule placeholder collision guard against sub-rules
  const subRuleCollisionYaml = `mixed-port: 7890
secret: &sr SECRET_SUBRULE
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
sub-rules:
  *sr :
    - MATCH,DIRECT
  "••••••••":
    - MATCH,REJECT
rules:
  - MATCH,DIRECT
`;
  assert.throws(
    () =>
      mutateUpsertListener(subRuleCollisionYaml, {
        originalName: "app",
        name: "app",
        type: "mixed",
        listen: "127.0.0.1",
        port: 7891,
        rule: "••••••••",
      }),
    /脱敏占位标签冲突/,
  );

  // Configurable provider auto-update interval: default 3600s, custom seconds, 0 disables (deletes interval),
  // and omitting interval on edit preserves existing interval and unknown fields (e.g. proxy: DIRECT).
  const provIntervalBase = `mixed-port: 7890
proxy-providers:
  existing:
    type: http
    url: https://example.org/existing
    interval: 90
    proxy: DIRECT
    path: ./providers/existing.yaml
rules:
  - MATCH,DIRECT
`;
  const addedDefaultInterval = mutateUpsertProvider(provIntervalBase, {
    name: "fresh",
    url: "https://example.org/fresh",
  });
  const freshSummary = parseConfigSummary(addedDefaultInterval);
  assert.equal(freshSummary.providers.find((p) => p.name === "fresh")?.interval, 3600);

  const editedUnchangedInterval = mutateUpsertProvider(addedDefaultInterval, {
    originalName: "existing",
    name: "existing",
    url: "",
    filter: "US",
  });
  assert.ok(editedUnchangedInterval.includes("proxy: DIRECT"));
  assert.equal(parseConfigSummary(editedUnchangedInterval).providers.find((p) => p.name === "existing")?.interval, 90);

  const editedCustomInterval = mutateUpsertProvider(editedUnchangedInterval, {
    originalName: "existing",
    name: "existing",
    url: "",
    interval: 3600,
  });
  assert.equal(parseConfigSummary(editedCustomInterval).providers.find((p) => p.name === "existing")?.interval, 3600);

  const disabledAutoUpdate = mutateUpsertProvider(editedCustomInterval, {
    originalName: "existing",
    name: "existing",
    url: "",
    interval: 0,
  });
  assert.equal(parseConfigSummary(disabledAutoUpdate).providers.find((p) => p.name === "existing")?.interval, null);
});

test("R12-H1, R12-H2, R12-H3, R12-H4 & R12-H5: chain detail redaction, nested parameterized rules, alias rule definitions, sub-rule/multiple auto-sync guards, and settings extraRedactions", () => {
  // R12-H1: buildChainSummaries sanitizes secret-matching provider names in hops[].detail
  const chainProvYaml = `mixed-port: 7890
secret: PRIVATE_PROV_NAME
proxy-providers:
  PRIVATE_PROV_NAME:
    type: http
    url: https://example.org/sub
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: G
proxy-groups:
  - name: G
    type: select
    use:
      - PRIVATE_PROV_NAME
rules:
  - MATCH,G
`;
  const chainSummary = parseConfigSummary(chainProvYaml);
  const chains = buildChainSummaries(chainSummary, {});
  assert.ok(!JSON.stringify(chains).includes("PRIVATE_PROV_NAME"));
  assert.ok(chains[0].hops[1].detail.includes("••••••••"));

  // R12-H2: nested RULE-SET with trailing modifier (no-resolve) redacts short (3-char) names
  const nestedShortYaml = `mixed-port: 7890
secret: abc
rule-providers:
  abc:
    type: http
    behavior: ipcidr
    url: https://example.org/rules
rules:
  - AND,((RULE-SET,abc,no-resolve),(NETWORK,TCP)),DIRECT
  - MATCH,DIRECT
`;
  const nestedSummary = parseConfigSummary(nestedShortYaml);
  assert.equal(nestedSummary.rules[0].raw, "AND,((RULE-SET,••••••••,no-resolve),(NETWORK,TCP)),DIRECT");
  assert.equal(nestedSummary.rules[0].editable, false);
  const nestedPreview = maskYamlSecrets(nestedShortYaml);
  assert.ok(!nestedPreview.includes("RULE-SET,abc,no-resolve"));
  assert.ok(nestedPreview.includes("RULE-SET,••••••••,no-resolve"));
  const nestedReordered = mutateRules(
    nestedShortYaml,
    ["MATCH,DIRECT", "AND,((RULE-SET,••••••••,no-resolve),(NETWORK,TCP)),DIRECT"],
    [1, 0],
  );
  assert.ok(nestedReordered.includes("AND,((RULE-SET,abc,no-resolve),(NETWORK,TCP)),DIRECT"));
  assert.throws(
    () => mutateRules(nestedShortYaml, ["MATCH,DIRECT"], [1]),
    /只读保护/,
  );

  // R12-H3: Pass 3 masks anchored scalar definitions as well as alias consumers
  const aliasRuleDefYaml = `mixed-port: 7890
secret: abc
rule-template: &r MATCH,abc
rules:
  - *r
`;
  const aliasRulePreview = maskYamlSecrets(aliasRuleDefYaml);
  assert.ok(!aliasRulePreview.includes("MATCH,abc"));
  assert.ok(aliasRulePreview.includes("MATCH,••••••••"));

  // R12-H4: sub-rules sharing and multiple auto children block auto-sync in summary and mutator
  const subRuleSharedAutoYaml = `mixed-port: 7890
proxy-providers:
  s1:
    type: http
    url: https://example.org/s1
proxy-groups:
  - name: Auto
    type: url-test
    use:
      - s1
    url: https://www.gstatic.com/generate_204
    interval: 300
  - name: Parent
    type: select
    proxies:
      - Auto
    use:
      - s1
sub-rules:
  office:
    - MATCH,Auto
rules:
  - MATCH,Parent
`;
  const sharedSummary = parseConfigSummary(subRuleSharedAutoYaml);
  const parentShared = sharedSummary.groups.find((g) => g.name === "Parent");
  assert.equal(parentShared?.autoSyncTargetIndex, null);
  assert.equal(parentShared?.autoSyncBlockedReason, "shared");
  assert.throws(
    () =>
      mutateUpsertGroup(subRuleSharedAutoYaml, {
        originalName: "Parent",
        name: "Parent",
        type: "select",
        use: ["s1"],
        syncAutoGroup: "Auto",
      }),
    /同时被其他策略或子规则引用/,
  );

  const multiAutoYaml = `mixed-port: 7890
proxy-providers:
  s1:
    type: http
    url: https://example.org/s1
proxy-groups:
  - name: US-AUTO
    type: url-test
    use:
      - s1
    url: https://www.gstatic.com/generate_204
    interval: 300
  - name: JP-AUTO
    type: url-test
    use:
      - s1
    url: https://www.gstatic.com/generate_204
    interval: 300
  - name: Parent
    type: select
    proxies:
      - US-AUTO
      - JP-AUTO
    use:
      - s1
rules:
  - MATCH,Parent
`;
  const multiSummary = parseConfigSummary(multiAutoYaml);
  const parentMulti = multiSummary.groups.find((g) => g.name === "Parent");
  assert.equal(parentMulti?.autoSyncTargetIndex, null);
  assert.equal(parentMulti?.autoSyncBlockedReason, "multiple");
  assert.throws(
    () =>
      mutateUpsertGroup(multiAutoYaml, {
        originalName: "Parent",
        name: "Parent",
        type: "select",
        use: ["s1"],
        syncAutoGroup: "US-AUTO",
      }),
    /多个自动测速子组/,
  );

  // R12-H5: settings-only extraRedactions protect listener.rule collisions and delete diagnostics
  const settingsOnlyYaml = `mixed-port: 7890
proxy-providers:
  ordinary:
    type: http
    url: https://example.org/sub
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
proxy-groups:
  - name: EXT_SETTINGS_SECRET
    type: select
    use:
      - ordinary
sub-rules:
  EXT_SETTINGS_SECRET:
    - MATCH,DIRECT
  "••••••••":
    - MATCH,REJECT
rules:
  - MATCH,EXT_SETTINGS_SECRET
`;
  const extraRedactions = new Map([["EXT_SETTINGS_SECRET", "••••••••"]]);
  assert.throws(
    () =>
      mutateUpsertListener(
        settingsOnlyYaml,
        {
          originalName: "app",
          name: "app",
          type: "mixed",
          listen: "127.0.0.1",
          port: 7891,
          rule: "••••••••",
        },
        extraRedactions,
      ),
    /脱敏占位标签冲突/,
  );
  assert.throws(
    () => mutateDeleteProvider(settingsOnlyYaml, "ordinary", extraRedactions),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.ok(!msg.includes("EXT_SETTINGS_SECRET"));
      assert.ok(msg.includes("••••••••"));
      return true;
    },
  );
});

test("R13-H1, R13-H2, R13-H3, R13-H4 & R13-M1: provider proxy sharing/redaction/cascade, pre-captured alias-key targets, cache path sanitization, validator diagnostic sanitization, and alias-backed child protection", () => {
  // R13-H1: provider-level `proxy` references participate in sharing detection, delete guards, rename cascade, and masking
  const providerProxyYaml = `mixed-port: 7890
secret: SECRET_PROV_PROXY
proxy-providers:
  sub1:
    type: http
    url: https://example.org/sub1
    proxy: Auto
  sub2:
    type: http
    url: https://example.org/sub2
    proxy: SECRET_PROV_PROXY
rule-providers:
  rp1:
    type: http
    behavior: domain
    url: https://example.org/rp1
    proxy: SECRET_PROV_PROXY
proxy-groups:
  - name: Auto
    type: url-test
    use:
      - sub1
    url: https://www.gstatic.com/generate_204
    interval: 300
  - name: Parent
    type: select
    proxies:
      - Auto
    use:
      - sub1
  - name: SECRET_PROV_PROXY
    type: select
    proxies:
      - DIRECT
rules:
  - MATCH,Parent
`;
  const provProxySummary = parseConfigSummary(providerProxyYaml);
  const parentGroup = provProxySummary.groups.find((g) => g.name === "Parent");
  assert.equal(parentGroup?.autoSyncTargetIndex, null);
  assert.equal(parentGroup?.autoSyncBlockedReason, "shared");
  assert.throws(
    () =>
      mutateUpsertGroup(providerProxyYaml, {
        originalName: "Parent",
        name: "Parent",
        type: "select",
        use: ["sub1"],
        syncAutoGroup: "Auto",
      }),
    /同时被其他策略或子规则引用/,
  );
  assert.throws(
    () => mutateDeleteGroup(providerProxyYaml, "Auto"),
    /订阅 sub1 的 proxy/,
  );
  const renamedAuto = mutateUpsertGroup(providerProxyYaml, {
    originalName: "Auto",
    name: "Auto2",
    type: "url-test",
    use: ["sub1"],
  });
  assert.ok(renamedAuto.includes("proxy: Auto2"));
  const maskedProvProxy = maskYamlSecrets(providerProxyYaml);
  assert.ok(!maskedProvProxy.includes("SECRET_PROV_PROXY"));

  // R13-H2: Pass-1 target capture preserves alias-key classification across Pass-2 scalar redaction
  const aliasKeyListenerYaml = `mixed-port: 7890
secret: &field proxy
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    *field : EXT_SECRET_R13
rules:
  - MATCH,DIRECT
`;
  const r13Extra = new Map([["EXT_SECRET_R13", "••••••••"]]);
  const aliasKeyPreview = maskYamlSecrets(aliasKeyListenerYaml, r13Extra);
  assert.ok(!aliasKeyPreview.includes("EXT_SECRET_R13"));
  const aliasKeySummary = parseConfigSummary(aliasKeyListenerYaml, undefined, r13Extra);
  assert.ok(!JSON.stringify(aliasKeySummary.listeners).includes("EXT_SECRET_R13"));
  assert.equal(aliasKeySummary.rawTopology.listeners[0].proxy, "EXT_SECRET_R13");

  // R13-H3: generated provider and rule-provider cache paths mask long and short sensitive names
  const cachePathYaml = `mixed-port: 7890
secret: abc
proxy-providers:
  EXT_SECRET_R13:
    type: http
    url: https://example.org/ext
    path: ./providers/EXT_SECRET_R13.yaml
  abc:
    type: http
    url: https://example.org/abc
    path: ./providers/abc.yaml
rule-providers:
  abc:
    type: http
    behavior: domain
    url: https://example.org/rp
    path: ./rules/abc.yaml
rules:
  - MATCH,DIRECT
`;
  const pathSummary = parseConfigSummary(cachePathYaml, undefined, r13Extra);
  assert.equal(pathSummary.providers[0].path, "./providers/••••••••.yaml");
  assert.equal(pathSummary.providers[1].path, "./providers/••••••••.yaml");
  assert.equal(pathSummary.ruleProviders[0].path, "./rules/••••••••.yaml");
  const pathPreview = maskYamlSecrets(cachePathYaml, r13Extra);
  assert.ok(!pathPreview.includes("EXT_SECRET_R13"));
  assert.ok(!pathPreview.includes("./providers/abc.yaml"));
  assert.ok(!pathPreview.includes("./rules/abc.yaml"));
  // Editing unrelated field keeps original disk path untouched
  const editedProvPath = mutateUpsertProvider(
    cachePathYaml,
    { originalName: "abc", name: "abc", url: "", filter: "US" },
    new Map([["abc", "••••••••"]]),
  );
  assert.ok(editedProvPath.includes("./providers/abc.yaml"));

  // R13-H4: sanitizeDiagnosticsForYaml masks YAML secrets (including 2-char), settings secret, and URL tokens
  const diagYaml = `mixed-port: 7890
secret: ab
proxy-providers:
  s1:
    type: http
    url: https://example.org/sub/SUPER_TOK?token=RAW_TOK
rules:
  - MATCH,DIRECT
`;
  const diagLong = sanitizeDiagnosticsForYaml(
    'level=error msg="failed to fetch https://example.org/sub/SUPER_TOK?token=RAW_TOK with EXT_SECRET_R13"',
    diagYaml,
    r13Extra,
    ["EXT_SECRET_R13"],
  );
  assert.ok(!diagLong.includes("SUPER_TOK"));
  assert.ok(!diagLong.includes("RAW_TOK"));
  assert.ok(!diagLong.includes("EXT_SECRET_R13"));
  const diagShort = sanitizeDiagnosticsForYaml(
    'level=error msg="invalid secret=prefix_ab"',
    diagYaml,
    r13Extra,
  );
  assert.ok(!diagShort.includes("ab"));

  // R13-M1: dedicated url-test child with alias-backed `use: *sources` is marked "protected"
  const aliasChildYaml = `mixed-port: 7890
sources: &sources
  - s1
proxy-providers:
  s1:
    type: http
    url: https://example.org/s1
proxy-groups:
  - name: Auto
    type: url-test
    use: *sources
    url: https://www.gstatic.com/generate_204
    interval: 300
  - name: Parent
    type: select
    proxies:
      - Auto
    use:
      - s1
rules:
  - MATCH,Parent
`;
  const aliasChildSummary = parseConfigSummary(aliasChildYaml);
  const aliasParent = aliasChildSummary.groups.find((g) => g.name === "Parent");
  assert.equal(aliasParent?.autoSyncTargetIndex, null);
  assert.equal(aliasParent?.autoSyncBlockedReason, "protected");
});

test("R14-H1, R14-H2, R14-H3, R14-H4 & R14-M1: protected-use server lock, companion protected-use guard, collision-suffixed cache paths, parenthesized URL diagnostics, and aliased proxy-groups section key", () => {
  // R14-H1: placeholder fails isSelectableEntityName, summary marks hasProtectedUse, and server blocks replacing `use`
  assert.equal(isSelectableEntityName("••••••••"), false);
  const protectedUseYaml = `mixed-port: 7890
secret: SECRET_PROV_R14
proxy-providers:
  ordinary:
    type: http
    url: https://example.org/ordinary
  SECRET_PROV_R14:
    type: http
    url: https://example.org/secret
proxy-groups:
  - name: G1
    type: select
    use:
      - ordinary
      - SECRET_PROV_R14
rules:
  - MATCH,G1
`;
  const protSummary = parseConfigSummary(protectedUseYaml);
  assert.equal(protSummary.groups[0].hasProtectedUse, true);
  assert.throws(
    () =>
      mutateUpsertGroup(protectedUseYaml, {
        originalName: "G1",
        name: "G1",
        type: "select",
        use: ["ordinary"],
      }),
    /包含脱敏或受保护的订阅引用/,
  );
  // Filter-only edit (omitting `use`) still succeeds and preserves SECRET_PROV_R14 in G1.use
  const filterOnlyRes = mutateUpsertGroup(protectedUseYaml, {
    originalName: "G1",
    name: "G1",
    type: "select",
    filter: "US",
  });
  const filterOnlyParsed = parseConfigSummary(filterOnlyRes);
  assert.deepEqual(filterOnlyParsed.rawTopology.groups[0].use, ["ordinary", "SECRET_PROV_R14"]);
  assert.equal(filterOnlyParsed.groups[0].filter, "US");

  // R14-H2: companion Auto group with protected subscription is marked protected and blocks sync overwrite
  const companionProtYaml = `mixed-port: 7890
secret: SECRET_PROV_R14
proxy-providers:
  s1:
    type: http
    url: https://example.org/s1
  s2:
    type: http
    url: https://example.org/s2
  SECRET_PROV_R14:
    type: http
    url: https://example.org/secret
proxy-groups:
  - name: Auto
    type: url-test
    use:
      - s1
      - SECRET_PROV_R14
    url: https://www.gstatic.com/generate_204
    interval: 300
  - name: Parent
    type: select
    proxies:
      - Auto
    use:
      - s1
rules:
  - MATCH,Parent
`;
  const compSummary = parseConfigSummary(companionProtYaml);
  const compParent = compSummary.groups.find((g) => g.name === "Parent");
  const compAuto = compSummary.groups.find((g) => g.name === "Auto");
  assert.equal(compParent?.hasProtectedUse, false);
  assert.equal(compAuto?.hasProtectedUse, true);
  assert.equal(compParent?.autoSyncTargetIndex, null);
  assert.equal(compParent?.autoSyncBlockedReason, "protected");
  assert.throws(
    () =>
      mutateUpsertGroup(companionProtYaml, {
        originalName: "Parent",
        name: "Parent",
        type: "select",
        use: ["s1", "s2"],
        syncAutoGroup: "Auto",
      }),
    /不可通过自动同步覆盖其订阅列表/,
  );
  // Parent can still update its own `use` without syncAutoGroup, leaving Auto.use untouched
  const parentOnlyRes = mutateUpsertGroup(companionProtYaml, {
    originalName: "Parent",
    name: "Parent",
    type: "select",
    use: ["s1", "s2"],
  });
  const parentOnlyParsed = parseConfigSummary(parentOnlyRes);
  assert.deepEqual(
    parentOnlyParsed.rawTopology.groups.find((g) => g.rawName === "Auto")?.use,
    ["s1", "SECRET_PROV_R14"],
  );
  assert.deepEqual(
    parentOnlyParsed.rawTopology.groups.find((g) => g.rawName === "Parent")?.use,
    ["s1", "s2"],
  );

  // R14-H3: generated numeric collision suffixes (`abc-2.yaml`) and hash+counter (`abc-1a2b3c4d-2.yaml`) mask short secrets
  const collisionPathYaml = `mixed-port: 7890
secret: abc
proxy-providers:
  abc:
    type: http
    url: https://example.org/abc
    path: ./providers/abc-2.yaml
  other:
    type: http
    url: https://example.org/other
    path: ./providers/abc-1a2b3c4d-2.yaml
rule-providers:
  abc:
    type: http
    behavior: domain
    url: https://example.org/rp
    path: ./rules/abc-2.yaml
rules:
  - MATCH,DIRECT
`;
  const collSummary = parseConfigSummary(collisionPathYaml);
  assert.equal(collSummary.providers[0].path, "./providers/••••••••-2.yaml");
  assert.equal(collSummary.providers[1].path, "./providers/••••••••-1a2b3c4d-2.yaml");
  assert.equal(collSummary.ruleProviders[0].path, "./rules/••••••••-2.yaml");
  const collPreview = maskYamlSecrets(collisionPathYaml);
  assert.ok(!collPreview.includes("abc-2.yaml"));
  assert.ok(!collPreview.includes("abc-1a2b3c4d-2.yaml"));

  // R14-H4: validator URLs containing balanced parentheses like `team(1)?token=URL_SENTINEL` are masked completely
  const parenUrlYaml = `mixed-port: 7890
proxy-providers:
  s1:
    type: http
    url: https://example.org/sub/team(1)?token=URL_SENTINEL
rules:
  - MATCH,DIRECT
`;
  const parenDiag1 = sanitizeDiagnosticsForYaml(
    'level=error msg="failed to fetch https://example.org/sub/team(1)?token=URL_SENTINEL"',
    parenUrlYaml,
  );
  assert.ok(!parenDiag1.includes("URL_SENTINEL"));
  // Even an echoed variant not verbatim in YAML (e.g. different query) with balanced `)` is masked
  const parenDiag2 = sanitizeDiagnosticsForYaml(
    'level=error msg="(see https://example.org/sub/team(2)?token=OTHER_SENTINEL)"',
    parenUrlYaml,
  );
  assert.ok(!parenDiag2.includes("OTHER_SENTINEL"));
  assert.ok(parenDiag2.endsWith(')"'));

  // R14-M1: aliased `proxy-groups` section key marks companion as "protected" matching ensureSeqSection()
  const aliasedSectionKeyYaml = `mixed-port: 7890
section: &k proxy-groups
proxy-providers:
  s1:
    type: http
    url: https://example.org/s1
*k :
  - name: Auto
    type: url-test
    use:
      - s1
    url: https://www.gstatic.com/generate_204
    interval: 300
  - name: Parent
    type: select
    proxies:
      - Auto
    use:
      - s1
rules:
  - MATCH,Parent
`;
  const aliasedSecSummary = parseConfigSummary(aliasedSectionKeyYaml);
  const aliasedSecParent = aliasedSecSummary.groups.find((g) => g.name === "Parent");
  assert.equal(aliasedSecParent?.autoSyncTargetIndex, null);
  assert.equal(aliasedSecParent?.autoSyncBlockedReason, "protected");
});

test("R15-H1, R15-H2 & R15-M1: scheme-overlapping credential diagnostics, overlapping cache-path redactions, and unresolved provider reference protection", () => {
  // R15-H1: credential overlapping URL scheme (`secret: https`) never prevents masking non-verbatim URL tokens
  const schemeSecretYaml = `mixed-port: 7890
secret: https
proxy-providers:
  s1:
    type: http
    url: https://example.org/sub/team(1)?token=KNOWN_TOK
rules:
  - MATCH,DIRECT
`;
  const schemeDiag = sanitizeDiagnosticsForYaml(
    'level=error msg="fetch failed: https://example.org/sub?token=OTHER_SENTINEL and https://example.org/sub/team(1)?token=KNOWN_TOK"',
    schemeSecretYaml,
  );
  assert.ok(!schemeDiag.includes("OTHER_SENTINEL"));
  assert.ok(!schemeDiag.includes("KNOWN_TOK"));
  assert.ok(!schemeDiag.includes("https"));

  // R15-H2: overlapping short secret (`abc`) + 8-hex password (`1a2b3c4d`) both get masked in proxy & rule provider paths
  const overlapPathYaml = `mixed-port: 7890
secret: abc
proxies:
  - name: P1
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: 1a2b3c4d
proxy-providers:
  abc:
    type: http
    url: https://example.org/abc
    path: ./providers/abc-1a2b3c4d-2.yaml
rule-providers:
  abc:
    type: http
    behavior: domain
    url: https://example.org/rp
    path: ./rules/abc-1a2b3c4d-2.yaml
rules:
  - MATCH,DIRECT
`;
  const overlapSummary = parseConfigSummary(overlapPathYaml);
  assert.equal(overlapSummary.providers[0].path, "./providers/••••••••-••••••••-2.yaml");
  assert.equal(overlapSummary.ruleProviders[0].path, "./rules/••••••••-••••••••-2.yaml");
  const overlapPreview = maskYamlSecrets(overlapPathYaml);
  assert.ok(!overlapPreview.includes("abc-"));
  assert.ok(!overlapPreview.includes("1a2b3c4d"));

  // R15-M1: unresolved provider reference (`missing`) in Auto.use marks Auto protected and blocks syncAutoGroup overwrite
  const unresolvedUseYaml = `mixed-port: 7890
proxy-providers:
  s1:
    type: http
    url: https://example.org/s1
  s2:
    type: http
    url: https://example.org/s2
proxy-groups:
  - name: Auto
    type: url-test
    use:
      - s1
      - missing
    url: https://www.gstatic.com/generate_204
    interval: 300
  - name: Parent
    type: select
    proxies:
      - Auto
    use:
      - s1
rules:
  - MATCH,Parent
`;
  const unresolvedSummary = parseConfigSummary(unresolvedUseYaml);
  const unresolvedAuto = unresolvedSummary.groups.find((g) => g.name === "Auto");
  const unresolvedParent = unresolvedSummary.groups.find((g) => g.name === "Parent");
  assert.equal(unresolvedAuto?.hasProtectedUse, true);
  assert.equal(unresolvedParent?.autoSyncTargetIndex, null);
  assert.equal(unresolvedParent?.autoSyncBlockedReason, "protected");
  assert.throws(
    () =>
      mutateUpsertGroup(unresolvedUseYaml, {
        originalName: "Parent",
        name: "Parent",
        type: "select",
        use: ["s1", "s2"],
        syncAutoGroup: "Auto",
      }),
    /不可通过自动同步覆盖其订阅列表/,
  );
  // Filter-only edit on Auto (omitting `use`) still preserves `missing`
  const autoFilterOnly = mutateUpsertGroup(unresolvedUseYaml, {
    originalName: "Auto",
    name: "Auto",
    type: "url-test",
    filter: "US",
  });
  assert.deepEqual(
    parseConfigSummary(autoFilterOnly).rawTopology.groups.find((g) => g.rawName === "Auto")?.use,
    ["s1", "missing"],
  );
});

test("R16-H1, R16-H2 & R16-H3: URL-shaped credentials in diagnostics, pre-counter stem precedence in paths, and alias-shared cache path scalars", () => {
  // R16-H1: URL-shaped credential (`secret: "https://"`) is NOT treated as a URL mapping before generic URL masking
  const urlShapedSecretYaml = `mixed-port: 7890
secret: "https://"
proxy-providers:
  s1:
    type: http
    url: https://example.org/sub/team(1)?token=KNOWN_TOK_R16
rules:
  - MATCH,DIRECT
`;
  const urlShapedDiag = sanitizeDiagnosticsForYaml(
    'level=error msg="fetch failed: https://example.org/sub?token=OTHER_SENTINEL_R16 and https://example.org/sub/team(1)?token=KNOWN_TOK_R16"',
    urlShapedSecretYaml,
  );
  assert.ok(!urlShapedDiag.includes("OTHER_SENTINEL_R16"));
  assert.ok(!urlShapedDiag.includes("KNOWN_TOK_R16"));
  assert.ok(!urlShapedDiag.includes("https://"));

  // R16-H2: exact credential on complete pre-counter stem (`abc-1a2b3c4d`) takes precedence over decomposing `abc` + `1a2b3c4d`
  const preCounterSecretYaml = `mixed-port: 7890
secret: abc
proxies:
  - name: P1
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: abc-1a2b3c4d
proxy-providers:
  p1:
    type: http
    url: https://example.org/p1
    path: ./providers/abc-1a2b3c4d-2.yaml
rule-providers:
  r1:
    type: http
    behavior: domain
    url: https://example.org/r1
    path: ./rules/abc-1a2b3c4d-2.yaml
rules:
  - MATCH,DIRECT
`;
  const preCounterSummary = parseConfigSummary(preCounterSecretYaml);
  assert.equal(preCounterSummary.providers[0].path, "./providers/••••••••-2.yaml");
  assert.equal(preCounterSummary.ruleProviders[0].path, "./rules/••••••••-2.yaml");
  const preCounterPreview = maskYamlSecrets(preCounterSecretYaml);
  assert.ok(!preCounterPreview.includes("abc-1a2b3c4d"));
  assert.ok(!preCounterPreview.includes("1a2b3c4d"));
  assert.ok(preCounterPreview.includes("./providers/••••••••-2.yaml"));
  assert.ok(preCounterPreview.includes("./rules/••••••••-2.yaml"));

  // R16-H3: anchored path scalar `&cache` reused as an entity name (`*cache`) still classifies against original filename
  const sharedPathScalarYaml = `mixed-port: 7890
secret: abc
proxy-providers:
  abc:
    type: http
    url: https://example.org/abc
    path: &cache ./providers/abc-1a2b3c4d-2.yaml
proxies:
  - name: *cache
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: 1a2b3c4d
rules:
  - MATCH,DIRECT
`;
  const sharedPathSummary = parseConfigSummary(sharedPathScalarYaml);
  assert.equal(sharedPathSummary.providers[0].path, "./providers/••••••••-••••••••-2.yaml");
  assert.equal(sharedPathSummary.proxies[0].name, "./providers/••••••••-••••••••-2.yaml");
  const sharedPathPreview = maskYamlSecrets(sharedPathScalarYaml);
  assert.ok(!sharedPathPreview.includes("abc-"));
  assert.ok(!sharedPathPreview.includes("1a2b3c4d"));
});

test("R17-H1, R17-H2 & R17-H3: incomplete URL diagnostics, exact whole-path redaction precedence, and structural mask propagation to literal refs/chains/rules", () => {
  // R17-H1: incomplete URL value (`url: https`) must not disrupt generic URL masking in validator diagnostics
  const incompleteUrlYaml = `mixed-port: 7890
proxy-providers:
  bad:
    type: http
    url: https
  good:
    type: http
    url: https://example.org/sub/team(1)?token=KNOWN_TOK_R17
rules:
  - MATCH,DIRECT
`;
  const incompleteDiag = sanitizeDiagnosticsForYaml(
    'level=error msg="failed: https://example.org/sub?token=OTHER_SENTINEL_R17 and https://example.org/sub/team(1)?token=KNOWN_TOK_R17"',
    incompleteUrlYaml,
  );
  assert.ok(!incompleteDiag.includes("OTHER_SENTINEL_R17"));
  assert.ok(!incompleteDiag.includes("KNOWN_TOK_R17"));
  assert.ok(!incompleteDiag.includes("https"));

  // R17-H2: exact whole-path credential match takes precedence over structural prefix decomposition
  const wholePathMatchYaml = `mixed-port: 7890
secret: abc
proxy-providers:
  abc:
    type: http
    url: https://example.org/abc
    path: &cache ./providers/abc-1a2b3c4d-2.yaml
proxies:
  - name: *cache
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: ./providers/abc-1a2b3c4d-2.yaml
rules:
  - MATCH,./providers/abc-1a2b3c4d-2.yaml
`;
  const wholeSummary = parseConfigSummary(wholePathMatchYaml);
  assert.equal(wholeSummary.providers[0].path, "••••••••");
  assert.equal(wholeSummary.proxies[0].name, "••••••••");
  assert.equal(wholeSummary.proxies[0].editable, false);
  assert.equal(wholeSummary.rules[0].raw, "MATCH,••••••••");
  assert.equal(wholeSummary.rules[0].editable, false);
  const wholePreview = maskYamlSecrets(wholePathMatchYaml);
  assert.ok(!wholePreview.includes("abc-"));
  assert.ok(!wholePreview.includes("1a2b3c4d"));
  assert.ok(wholePreview.includes("path: &cache ••••••••"));
  assert.ok(wholePreview.includes("- MATCH,••••••••"));

  // R17-H3: structural path masks propagate consistently to independent literal listeners, groups, rules, chains, and rule round-trips
  const literalRefsYaml = `mixed-port: 7890
secret: abc
proxy-providers:
  abc:
    type: http
    url: https://example.org/abc
    path: &cache ./providers/abc-1a2b3c4d-2.yaml
proxies:
  - name: *cache
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: 1a2b3c4d
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: ./providers/abc-1a2b3c4d-2.yaml
proxy-groups:
  - name: G1
    type: select
    proxies:
      - ./providers/abc-1a2b3c4d-2.yaml
rules:
  - MATCH,./providers/abc-1a2b3c4d-2.yaml
`;
  const expectedMask = "./providers/••••••••-••••••••-2.yaml";
  const litSummary = parseConfigSummary(literalRefsYaml);
  assert.equal(litSummary.providers[0].path, expectedMask);
  assert.equal(litSummary.proxies[0].name, expectedMask);
  assert.equal(litSummary.proxies[0].masked, true);
  assert.equal(litSummary.listeners[0].proxy, expectedMask);
  assert.deepEqual(litSummary.groups[0].proxies, [expectedMask]);
  assert.equal(litSummary.rules[0].raw, `MATCH,${expectedMask}`);
  assert.equal(litSummary.rules[0].editable, false);
  // Raw topology preserves original identities
  assert.equal(litSummary.rawTopology.proxies[0].rawName, "./providers/abc-1a2b3c4d-2.yaml");
  assert.equal(litSummary.rawTopology.listeners[0].proxy, "./providers/abc-1a2b3c4d-2.yaml");

  const litPreview = maskYamlSecrets(literalRefsYaml);
  assert.ok(!litPreview.includes("abc-"));
  assert.ok(!litPreview.includes("1a2b3c4d"));
  assert.ok(litPreview.includes(`proxy: ${expectedMask}`));
  assert.ok(litPreview.includes(`- MATCH,${expectedMask}`));

  const chains = buildChainSummaries(litSummary, {
    "./providers/abc-1a2b3c4d-2.yaml": { alive: true },
  });
  assert.equal(chains[0].boundProxy, expectedMask);
  assert.equal(chains[0].hops[1].name, expectedMask);
  assert.equal(chains[0].hops[1].alive, true);
  assert.ok(!JSON.stringify(chains).includes("abc-"));
  assert.ok(!JSON.stringify(chains).includes("1a2b3c4d"));

  // Round-trip rule reorder restores the original disk line without leaking or corrupting it
  const reordered = mutateRules(
    literalRefsYaml,
    ["DOMAIN,example.com,DIRECT", `MATCH,${expectedMask}`],
    [null, 0],
  );
  assert.ok(reordered.includes("- MATCH,./providers/abc-1a2b3c4d-2.yaml"));
  assert.ok(!reordered.includes(expectedMask));

  // Attempting to delete/modify the structurally masked rule is blocked with sanitized diagnostic
  assert.throws(
    () => mutateRules(literalRefsYaml, ["MATCH,DIRECT"], [null]),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.match(msg, /只读保护/);
      assert.ok(!msg.includes("abc-"));
      assert.ok(!msg.includes("1a2b3c4d"));
      return true;
    },
  );

  // Attempting to insert a new rule referencing the masked display label is rejected as placeholder collision
  assert.throws(
    () =>
      mutateRules(
        literalRefsYaml,
        [`DOMAIN,example.com,${expectedMask}`, `MATCH,${expectedMask}`],
        [null, 0],
      ),
    /脱敏占位标签冲突/,
  );
});

test("R18-H1, R18-H2, R18-H3 & R18-M1: URLs with spaces in diagnostics, overlapping multi-segment path credentials, canonical nested derived paths, and linear path scaling", () => {
  // R18-H1: complete known URL containing internal spaces is masked verbatim before generic URL regex stops at the space
  const spacedUrlYaml = `mixed-port: 7890
proxy-providers:
  bad:
    type: http
    url: https
  spaced:
    type: http
    url: "https://example.org/sub/private folder?token=R18_SENTINEL"
rules:
  - MATCH,DIRECT
`;
  const spacedDiag = sanitizeDiagnosticsForYaml(
    'level=error msg="failed: https://example.org/sub/private folder?token=R18_SENTINEL and https://example.org/other?token=OTHER_R18"',
    spacedUrlYaml,
  );
  assert.ok(!spacedDiag.includes("R18_SENTINEL"));
  assert.ok(!spacedDiag.includes("OTHER_R18"));
  assert.ok(!spacedDiag.includes("private folder"));
  assert.ok(!spacedDiag.includes("https"));

  // R18-H2: overlapping multi-segment credentials (and overlapping multi+single segment credentials) mask combined coverage
  const overlapPathYaml = `mixed-port: 7890
secret: ./providers
proxies:
  - name: P1
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: providers/team/R18_PRIVATE.yaml
  - name: P2
    type: socks5
    server: 198.51.100.2
    port: 1081
    password: team_R18_SUFFIX
proxy-providers:
  p1:
    type: file
    path: ./providers/team/R18_PRIVATE.yaml
  p2:
    type: file
    path: ./providers/team_R18_SUFFIX.yaml
rules:
  - MATCH,DIRECT
`;
  const overlapSummary = parseConfigSummary(overlapPathYaml);
  assert.equal(overlapSummary.providers[0].path, "••••••••");
  assert.ok(!overlapSummary.providers[0].path.includes("R18_PRIVATE"));
  assert.ok(!overlapSummary.providers[1].path.includes("R18_SUFFIX"));
  const overlapPreview = maskYamlSecrets(overlapPathYaml);
  assert.ok(!overlapPreview.includes("R18_PRIVATE"));
  assert.ok(!overlapPreview.includes("R18_SUFFIX"));

  // R18-H3: nested derived path mappings converge to one canonical identity regardless of provider order
  const makeNestedDerivedYaml = (reverseOrder: boolean) => {
    const provBlock = reverseOrder
      ? `  p2:
    type: file
    path: abc.yaml.bak/abc.yaml
  p1:
    type: file
    path: abc.yaml`
      : `  p1:
    type: file
    path: abc.yaml
  p2:
    type: file
    path: abc.yaml.bak/abc.yaml`;
    return `mixed-port: 7890
secret: abc
proxy-providers:
${provBlock}
proxies:
  - name: abc.yaml.bak/abc.yaml
    type: socks5
    server: 198.51.100.1
    port: 1080
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: abc.yaml.bak/abc.yaml
rules:
  - MATCH,abc.yaml.bak/abc.yaml
`;
  };
  const expectedNestedMask = "••••••••.yaml.bak/••••••••.yaml";
  for (const reversed of [false, true]) {
    const yaml = makeNestedDerivedYaml(reversed);
    const summary = parseConfigSummary(yaml);
    const preview = maskYamlSecrets(yaml);
    assert.equal(summary.proxies[0].name, expectedNestedMask);
    assert.equal(summary.listeners[0].proxy, expectedNestedMask);
    assert.equal(summary.rules[0].raw, `MATCH,${expectedNestedMask}`);
    assert.equal(summary.rules[0].editable, false);
    assert.ok(preview.includes(`path: ${expectedNestedMask}`));
    assert.ok(preview.includes(`- MATCH,${expectedNestedMask}`));
    assert.ok(!preview.includes("abc.yaml"));

    const chains = buildChainSummaries(summary, {
      "abc.yaml.bak/abc.yaml": { alive: true },
    });
    assert.equal(chains[0].boundProxy, expectedNestedMask);
    assert.equal(chains[0].hops[1].name, expectedNestedMask);
    assert.equal(chains[0].hops[1].alive, true);

    // mutateRules round-trip using the displayed rule string restores the original disk rule cleanly
    const reordered = mutateRules(
      yaml,
      ["DOMAIN,example.com,DIRECT", summary.rules[0].raw],
      [null, 0],
    );
    assert.ok(reordered.includes("- MATCH,abc.yaml.bak/abc.yaml"));
    assert.ok(!reordered.includes(expectedNestedMask));
  }

  // R18-M1: many-segment unmatched path scales linearly without cubic segment-span copying
  const deepPath = `./${Array.from({ length: 1500 }, (_, i) => `seg${i}`).join("/")}/end.yaml`;
  const deepYaml = `mixed-port: 7890
secret: s3cr3t
proxy-providers:
  deep:
    type: file
    path: ${deepPath}
rules:
  - MATCH,DIRECT
`;
  const started = Date.now();
  const deepSummary = parseConfigSummary(deepYaml);
  const elapsedMs = Date.now() - started;
  assert.equal(deepSummary.providers[0].path, deepPath);
  assert.ok(elapsedMs < 2000, `expected linear path sanitization, took ${elapsedMs}ms`);
});

test("R19-H1, R19-H2, R19-H3, R19-H4 & R19-M1: shared URL+secret anchors, unmasked scheduled scalars, equal-length overlapping derived paths, placeholder-collision rule round-trip, and dense overlap scaling", () => {
  // R19-H1: shared URL+secret anchor with internal space masks both verbatim and extended URLs without breaking scheme matching
  const sharedUrlSecretYaml = `mixed-port: 7890
proxy-providers:
  p:
    type: http
    url: &subscription "https://example.org/sub/private folder?token=R19_TOKEN"
secret: *subscription
rules:
  - MATCH,DIRECT
`;
  const diagVerbatim = sanitizeDiagnosticsForYaml(
    'level=error msg="failed: https://example.org/sub/private folder?token=R19_TOKEN and https://other.example/sub?token=OTHER_TOK_R19"',
    sharedUrlSecretYaml,
  );
  assert.ok(!diagVerbatim.includes("R19_TOKEN"));
  assert.ok(!diagVerbatim.includes("OTHER_TOK_R19"));
  assert.ok(!diagVerbatim.includes("private folder"));
  assert.ok(!diagVerbatim.includes("example.org"));

  // R19-H2: allowlisted URL scalar matching an independent secret is fully reconciled in preview & listener summary
  const allowlistedUrlSecretYaml = `mixed-port: 7890
secret: https://example.org/sub
proxy-providers:
  p:
    type: http
    url: &u https://example.org/sub
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: *u
rules:
  - MATCH,DIRECT
`;
  const allowlistedSummary = parseConfigSummary(allowlistedUrlSecretYaml);
  assert.equal(allowlistedSummary.listeners[0].proxy, "••••••••");
  const allowlistedPreview = maskYamlSecrets(allowlistedUrlSecretYaml);
  assert.ok(!allowlistedPreview.includes("https://example.org/sub"));

  // R19-H3: equal-length overlapping derived paths (`xyz/abc` & `abc.yml`) produce identical order-independent masks
  const makeEqualLenOverlapYaml = (reverseOrder: boolean) => {
    const provBlock = reverseOrder
      ? `  p2:
    type: file
    path: abc.yml
  p1:
    type: file
    path: xyz/abc`
      : `  p1:
    type: file
    path: xyz/abc
  p2:
    type: file
    path: abc.yml`;
    return `mixed-port: 7890
secret: xyz
proxies:
  - name: P1
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: abc
proxy-providers:
${provBlock}
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: xyz/abc.yml
rules:
  - MATCH,xyz/abc.yml
`;
  };
  const forwardSummary = parseConfigSummary(makeEqualLenOverlapYaml(false));
  const reverseSummary = parseConfigSummary(makeEqualLenOverlapYaml(true));
  assert.equal(forwardSummary.rules[0].raw, "MATCH,••••••••");
  assert.equal(reverseSummary.rules[0].raw, "MATCH,••••••••");
  assert.equal(forwardSummary.listeners[0].proxy, "••••••••");
  assert.equal(reverseSummary.listeners[0].proxy, "••••••••");
  for (const rev of [false, true]) {
    const yaml = makeEqualLenOverlapYaml(rev);
    const preview = maskYamlSecrets(yaml);
    assert.ok(!preview.includes("xyz"));
    assert.ok(!preview.includes("abc"));
    const reordered = mutateRules(
      yaml,
      ["DOMAIN,example.com,DIRECT", "MATCH,••••••••"],
      [null, 0],
    );
    assert.ok(reordered.includes("- MATCH,xyz/abc.yml"));
  }

  // R19-H4: placeholder-collision password (`••••••••.yaml`) keeps preview, summary, chains, and mutateRules aligned
  const placeholderCollisionYaml = `mixed-port: 7890
secret: abc
proxies:
  - name: P1
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: "••••••••.yaml"
  - name: abc.yaml
    type: socks5
    server: 198.51.100.2
    port: 1081
proxy-providers:
  p:
    type: file
    path: abc.yaml
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: abc.yaml
rules:
  - MATCH,abc.yaml
`;
  const pcSummary = parseConfigSummary(placeholderCollisionYaml);
  const pcPreview = maskYamlSecrets(placeholderCollisionYaml);
  assert.equal(pcSummary.providers[0].path, "••••••••");
  assert.equal(pcSummary.proxies[1].name, "••••••••");
  assert.equal(pcSummary.listeners[0].proxy, "••••••••");
  assert.equal(pcSummary.rules[0].raw, "MATCH,••••••••");
  assert.equal(pcSummary.rules[0].editable, false);
  assert.ok(!pcPreview.includes("••••••••.yaml"));
  assert.ok(!pcPreview.includes("abc.yaml"));
  const pcChains = buildChainSummaries(pcSummary, { "abc.yaml": { alive: true } });
  assert.equal(pcChains[0].boundProxy, "••••••••");
  assert.equal(pcChains[0].hops[1].name, "••••••••");
  const pcReordered = mutateRules(
    placeholderCollisionYaml,
    ["DOMAIN,example.com,DIRECT", pcSummary.rules[0].raw],
    [null, 0],
  );
  assert.ok(pcReordered.includes("- MATCH,abc.yaml"));

  // R19-M1: dense overlapping matches (32,768 'a's x 256 credentials of length 4..259) complete quickly with bounded O(L) storage
  const densePath = "a".repeat(32768);
  const denseCreds = Array.from(
    { length: 256 },
    (_, i) => `  - name: P${i}\n    type: socks5\n    server: 198.51.100.1\n    port: ${1080 + i}\n    password: ${"a".repeat(4 + i)}`,
  ).join("\n");
  const denseYaml = `mixed-port: 7890
proxies:
${denseCreds}
proxy-providers:
  dense:
    type: file
    path: ${densePath}
rules:
  - MATCH,DIRECT
`;
  const denseStart = Date.now();
  const denseSummary = parseConfigSummary(denseYaml);
  const denseMs = Date.now() - denseStart;
  assert.equal(denseSummary.providers[0].path, "••••••••");
  assert.ok(denseMs < 3000, `expected bounded-memory dense overlap sanitization, took ${denseMs}ms`);
});

test("R20-H1, R20-H2, R20-H3 & R20-M1: overlapping diagnostic URLs, reconciled colon credentials in canonical map, pathless placeholder collisions, and non-aliased URL+secret promotion", () => {
  // R20-H1: overlapping known provider URLs preserve scheme recognition for extended query tokens in both orders
  const makeOverlapUrlYaml = (reverseOrder: boolean) => {
    const provs = reverseOrder
      ? `  p2:
    type: http
    url: https://example.org/private/team
  p1:
    type: http
    url: https://example.org/private`
      : `  p1:
    type: http
    url: https://example.org/private
  p2:
    type: http
    url: https://example.org/private/team`;
    return `mixed-port: 7890
proxy-providers:
${provs}
rules:
  - MATCH,DIRECT
`;
  };
  for (const rev of [false, true]) {
    const diag = sanitizeDiagnosticsForYaml(
      'level=error msg="fetch failed: https://example.org/private/team?token=UNLISTED_R20"',
      makeOverlapUrlYaml(rev),
    );
    assert.ok(!diag.includes("UNLISTED_R20"));
    assert.ok(!diag.includes("private"));
    assert.ok(!diag.includes("team"));
  }

  // R20-M1: same spaced URL declared independently under `url:` and `secret:` (no alias) still upgrades to full mask
  const nonAliasedSpacedUrlYaml = `mixed-port: 7890
secret: "https://example.org/sub/private folder?token=R20_NO_ALIAS"
proxy-providers:
  p:
    type: http
    url: "https://example.org/sub/private folder?token=R20_NO_ALIAS"
rules:
  - MATCH,DIRECT
`;
  const noAliasDiag = sanitizeDiagnosticsForYaml(
    'level=error msg="failed: https://example.org/sub/private folder?token=R20_NO_ALIAS and https://other.example/sub?token=OTHER_R20"',
    nonAliasedSpacedUrlYaml,
  );
  assert.ok(!noAliasDiag.includes("R20_NO_ALIAS"));
  assert.ok(!noAliasDiag.includes("OTHER_R20"));
  assert.ok(!noAliasDiag.includes("private folder"));
  assert.ok(!noAliasDiag.includes("example.org"));

  // R20-H2: reconciled colon credentials (`alice:pw` and 3-char `bob:pw`) are published in canonical map for proxies, rules, chains, and previews
  const colonReconcileYaml = `mixed-port: 7890
secret: alice
authentication:
  - "alice:pw"
  - "bob:pw2"
proxies:
  - name: alice:pw
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: bob
  - name: bob:pw2
    type: socks5
    server: 198.51.100.2
    port: 1081
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: alice:pw
rules:
  - MATCH,alice:pw
`;
  const colonSummary = parseConfigSummary(colonReconcileYaml);
  const colonPreview = maskYamlSecrets(colonReconcileYaml);
  assert.equal(colonSummary.proxies[0].name, "••••••••:••••");
  assert.equal(colonSummary.proxies[1].name, "••••••••:••••");
  assert.equal(colonSummary.listeners[0].proxy, "••••••••:••••");
  assert.equal(colonSummary.rules[0].raw, "MATCH,••••••••:••••");
  assert.equal(colonSummary.rules[0].editable, false);
  assert.ok(!colonPreview.includes("alice"));
  assert.ok(!colonPreview.includes("bob"));
  const colonChains = buildChainSummaries(colonSummary, { "alice:pw": { alive: true } });
  assert.equal(colonChains[0].boundProxy, "••••••••:••••");
  assert.equal(colonChains[0].hops[1].name, "••••••••:••••");
  const colonReordered = mutateRules(
    colonReconcileYaml,
    ["DOMAIN,example.com,DIRECT", colonSummary.rules[0].raw],
    [null, 0],
  );
  assert.ok(colonReordered.includes("- MATCH,alice:pw"));

  // R20-H3: placeholder collision (`••••••••.yaml`) WITHOUT any provider path still reconciles entity names and rules
  const pathlessCollisionYaml = `mixed-port: 7890
secret: abcd
proxies:
  - name: P1
    type: socks5
    server: 198.51.100.1
    port: 1080
    password: "••••••••.yaml"
  - name: abcd.yaml
    type: socks5
    server: 198.51.100.2
    port: 1081
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    proxy: abcd.yaml
rules:
  - MATCH,abcd.yaml
`;
  const pathlessSummary = parseConfigSummary(pathlessCollisionYaml);
  const pathlessPreview = maskYamlSecrets(pathlessCollisionYaml);
  assert.equal(pathlessSummary.proxies[1].name, "••••••••");
  assert.equal(pathlessSummary.listeners[0].proxy, "••••••••");
  assert.equal(pathlessSummary.rules[0].raw, "MATCH,••••••••");
  assert.equal(pathlessSummary.rules[0].editable, false);
  assert.ok(!pathlessPreview.includes("••••••••.yaml"));
  assert.ok(!pathlessPreview.includes("abcd.yaml"));
  const pathlessChains = buildChainSummaries(pathlessSummary, { "abcd.yaml": { alive: true } });
  assert.equal(pathlessChains[0].boundProxy, "••••••••");
  const pathlessReordered = mutateRules(
    pathlessCollisionYaml,
    ["DOMAIN,example.com,DIRECT", pathlessSummary.rules[0].raw],
    [null, 0],
  );
  assert.ok(pathlessReordered.includes("- MATCH,abcd.yaml"));
});

test("mTLS listener x-client-listen metadata, chain clientListen projection, missing mixed-port, and TLS field preservation on edit", () => {
  const mtlsYaml = `allow-lan: false
bind-address: 127.0.0.1
mode: rule
external-controller: 127.0.0.1:27366
secret: test-controller-secret
proxies:
  - name: EXIT-STATIC
    type: socks5
    server: 198.51.100.10
    port: 1337
    dialer-proxy: US-HOP
listeners:
  - name: general
    type: mixed
    listen: 127.0.0.2
    port: 27364
    udp: false
    certificate: ./local-access/server.pem
    private-key: ./local-access/server.key
    client-auth-cert: ./local-access/client.pem
    x-client-listen: 127.0.0.1
  - name: app-dedicated
    type: mixed
    listen: 127.0.0.2
    port: 27365
    proxy: EXIT-STATIC
    udp: false
    certificate: ./local-access/server.pem
    private-key: ./local-access/server.key
    client-auth-cert: ./local-access/client.pem
    x-client-listen: 127.0.0.1
proxy-groups:
  - name: US-HOP
    type: select
    proxies:
      - DIRECT
rules:
  - MATCH,US-HOP
`;
  const summary = parseConfigSummary(mtlsYaml);
  assert.equal(summary.general.mixedPort, null);
  assert.equal(summary.listeners[0].listen, "127.0.0.2");
  assert.equal(summary.listeners[0].clientListen, "127.0.0.1");
  assert.equal(summary.listeners[0].tlsEnabled, true);
  assert.equal(summary.listeners[0].tlsClientAuth, true);
  assert.equal(summary.listeners[0].udp, false);

  const chains = buildChainSummaries(summary, {});
  assert.equal(chains[0].listen, "127.0.0.2");
  assert.equal(chains[0].clientListen, "127.0.0.1");
  assert.equal(chains[0].tlsClientAuth, true);
  assert.match(chains[0].hops[0].detail, /127\.0\.0\.1:27364 → mTLS 127\.0\.0\.2:27364/);
  assert.equal(chains[1].clientListen, "127.0.0.1");
  assert.equal(chains[1].expectedIp, "198.51.100.10");

  // Editing listener port/proxy preserves TLS certs, udp: false, and x-client-listen verbatim
  const updated = mutateUpsertListener(mtlsYaml, {
    originalName: "general",
    name: "general",
    type: "mixed",
    listen: "127.0.0.2",
    port: 27368,
    udp: false,
  });
  assert.ok(updated.includes("port: 27368"));
  assert.ok(updated.includes("certificate: ./local-access/server.pem"));
  assert.ok(updated.includes("private-key: ./local-access/server.key"));
  assert.ok(updated.includes("client-auth-cert: ./local-access/client.pem"));
  assert.ok(updated.includes("x-client-listen: 127.0.0.1"));
});

test("R6-H1, R6-H2, R6-M1, R6-M2 & R6-M3: whitespace identity guard, redacted state projection, section alias keys, empty-list comments, and provider User-Agent preservation", () => {
  // R6-H1: whitespace-bearing original names never retarget trimmed sibling entries
  const wsYaml = `mixed-port: 7890
proxies:
  - name: "Edge"
    type: socks5
    server: 198.51.100.1
    port: 1080
  - name: " Edge "
    type: socks5
    server: 198.51.100.2
    port: 1081
rules:
  - MATCH,DIRECT
`;
  const wsSummary = parseConfigSummary(wsYaml);
  assert.equal(wsSummary.proxies.find((p) => p.name === "Edge")?.editable, true);
  assert.equal(wsSummary.proxies.find((p) => p.name === " Edge ")?.editable, false);
  assert.throws(
    () =>
      mutateUpsertProxy(wsYaml, {
        originalName: " Edge ",
        name: "Edge",
        type: "socks5",
        server: "198.51.100.99",
        port: 9999,
      }),
    /首尾空白字符/,
  );
  assert.throws(() => mutateDeleteProxy(wsYaml, " Edge "), /首尾空白字符/);

  // R6-H2: anchored subscription URLs and secrets stay masked across all default state projection fields
  const sharedUrlYaml = `mixed-port: 7890
secret: &topSec TOP_SECRET_SHARED
proxy-providers:
  sub1:
    type: http
    url: &sharedSubUrl "https://airport.example.com/sub/SHARED_TOKEN_XYZ?SENTINEL_Q"
    header:
      User-Agent:
        - *topSec
    health-check:
      enable: true
      url: *sharedSubUrl
proxy-groups:
  - name: G1
    type: url-test
    use:
      - sub1
    url: *sharedSubUrl
    interval: 300
rules:
  - MATCH,G1
`;
  const sharedSummary = parseConfigSummary(sharedUrlYaml);
  const serializedPublic = JSON.stringify({
    general: sharedSummary.general,
    providers: sharedSummary.providers,
    proxies: sharedSummary.proxies,
    listeners: sharedSummary.listeners,
    groups: sharedSummary.groups,
    rules: sharedSummary.rules,
    ruleProviders: sharedSummary.ruleProviders,
  });
  assert.ok(!serializedPublic.includes("SHARED_TOKEN_XYZ"));
  assert.ok(!serializedPublic.includes("SENTINEL_Q"));
  assert.ok(!serializedPublic.includes("TOP_SECRET_SHARED"));
  assert.equal(sharedSummary.providers[0].hasUrl, true);

  // Toggling group mode without resending url preserves original unmasked URL on disk
  const modeToggleYaml = `mixed-port: 7890
proxy-providers:
  sub1:
    type: http
    url: "https://airport.example.com/sub/tok"
proxy-groups:
  - name: G1
    type: select
    use:
      - sub1
    url: "https://probe.example.com/custom/REAL_PROBE_TOKEN"
    interval: 120
rules:
  - MATCH,G1
`;
  const toggled = mutateUpsertGroup(modeToggleYaml, {
    originalName: "G1",
    name: "G1",
    type: "url-test",
  });
  assert.ok(toggled.includes("https://probe.example.com/custom/REAL_PROBE_TOKEN"));

  // R6-M1: root alias key for `rules` and listener alias key for `proxy` reject structured edits
  const aliasedRootRulesYaml = `mixed-port: 7890
k-rules: &rk rules
*rk :
  - MATCH,DIRECT
`;
  assert.throws(() => mutateRules(aliasedRootRulesYaml, ["MATCH,DIRECT"]), /别名引用/);

  const aliasedListenerProxyKeyYaml = `mixed-port: 7890
k-proxy: &pk proxy
proxies:
  - name: STATIC-A
    type: socks5
    server: 198.51.100.1
    port: 1080
listeners:
  - name: app
    type: mixed
    listen: 127.0.0.1
    port: 7891
    *pk : STATIC-A
rules:
  - MATCH,DIRECT
`;
  assert.throws(
    () =>
      mutateUpsertProxy(aliasedListenerProxyKeyYaml, {
        originalName: "STATIC-A",
        name: "STATIC-B",
        type: "socks5",
        server: "198.51.100.1",
        port: 1080,
      }),
    /别名引用/,
  );

  // R6-M2: unchanged empty `use: []` and `proxies: []` preserve inline comments
  const emptyListCommentYaml = `mixed-port: 7890
proxy-providers:
  p1:
    type: http
    url: https://example.org/p1
proxy-groups:
  - name: STATIC-ONLY
    type: select
    use: [] # intentionally static-only
    proxies:
      - DIRECT
  - name: SUB-ONLY
    type: select
    use:
      - p1
    proxies: [] # intentionally provider-only
rules:
  - MATCH,STATIC-ONLY
`;
  const keptStaticComment = mutateUpsertGroup(emptyListCommentYaml, {
    originalName: "STATIC-ONLY",
    name: "STATIC-ONLY",
    type: "url-test",
    use: [],
    proxies: ["DIRECT"],
  });
  assert.ok(keptStaticComment.includes("# intentionally static-only"));

  const keptSubComment = mutateUpsertGroup(keptStaticComment, {
    originalName: "SUB-ONLY",
    name: "SUB-ONLY",
    type: "url-test",
    use: ["p1"],
    proxies: [],
  });
  assert.ok(keptSubComment.includes("# intentionally provider-only"));

  // R6-M3: provider filter-only edit preserves multi-entry User-Agent & comments; lowercase user-agent doesn't duplicate
  const uaProviderYaml = `mixed-port: 7890
proxy-providers:
  sub1:
    type: http
    url: https://example.org/sub/tok
    header:
      user-agent:
        - Clash.Meta # keep ua comment
        - ExtraClient/1.0
rules:
  - MATCH,DIRECT
`;
  const filterOnlyProvider = mutateUpsertProvider(uaProviderYaml, {
    originalName: "sub1",
    name: "sub1",
    url: "",
    filter: US_ONLY_FILTER,
  });
  assert.ok(filterOnlyProvider.includes("# keep ua comment"));
  assert.ok(filterOnlyProvider.includes("ExtraClient/1.0"));
  assert.ok(!filterOnlyProvider.includes("User-Agent:"));

  const explicitUaUpdate = mutateUpsertProvider(uaProviderYaml, {
    originalName: "sub1",
    name: "sub1",
    url: "",
    userAgent: "CustomUA/2.0",
  });
  assert.equal((explicitUaUpdate.match(/user-agent:/gi) ?? []).length, 1);
  assert.ok(explicitUaUpdate.includes("CustomUA/2.0"));
});

test("R3-H2, R3-H3, R3-H4, R3-H5 & R3-M1: section-anchor delete guard, aliased member cascade guard, alias rules, non-map root, and clearing last sub with static members", () => {
  // R3-H2: deleting an unanchored member inside a referenced anchored section is rejected
  const sharedSectionYaml = `mixed-port: 7890
proxies: &pool
  - name: A
    type: socks5
    server: 198.51.100.1
    port: 1080
backup-pool: *pool
rules:
  - MATCH,DIRECT
`;
  assert.throws(() => mutateDeleteProxy(sharedSectionYaml, "A"), /被其他别名引用/);

  // R3-H3: renaming a listener when rules is alias-backed rejects instead of silently leaving stale IN-NAME
  const aliasedRulesYaml = `mixed-port: 7890
listeners:
  - name: app-a
    type: mixed
    listen: 127.0.0.1
    port: 7891
shared-rules: &sharedRules
  - IN-NAME,app-a,DIRECT
  - MATCH,DIRECT
rules: *sharedRules
`;
  assert.throws(
    () =>
      mutateUpsertListener(aliasedRulesYaml, {
        originalName: "app-a",
        name: "app-b",
        type: "mixed",
        listen: "127.0.0.1",
        port: 7891,
      }),
    /别名引用/,
  );

  // R3-H3 (Round 4): individual alias-backed member inside proxy-groups.use is caught on provider rename
  const aliasedUseMemberYaml = `mixed-port: 7890
sub-ref: &subName p1
proxy-providers:
  p1:
    type: http
    url: https://example.org/p1
proxy-groups:
  - name: G1
    type: select
    use:
      - *subName
rules:
  - MATCH,G1
`;
  assert.throws(
    () =>
      mutateUpsertProvider(aliasedUseMemberYaml, {
        originalName: "p1",
        name: "p1-renamed",
        url: "",
      }),
    /别名引用/,
  );

  // R3-H4: alias-backed rule inside rules sequence is rejected before rebuild
  const aliasRuleItemYaml = `mixed-port: 7890
complex-rule: &r "AND,((DOMAIN-SUFFIX,a.com),(DST-PORT,443)),DIRECT"
rules:
  - *r
  - MATCH,DIRECT
`;
  assert.throws(() => mutateRules(aliasRuleItemYaml, ["MATCH,DIRECT"]), /YAML 别名或非文本节点/);

  // R3-H5: empty, scalar, and sequence YAML roots fail parseConfigSummary
  assert.throws(() => parseConfigSummary(""), /必须是 YAML 映射/);
  assert.throws(() => parseConfigSummary("just-a-string\n"), /必须是 YAML 映射/);
  assert.throws(() => parseConfigSummary("- item1\n- item2\n"), /必须是 YAML 映射/);

  // R3-M1: subscription-only group edit preserves absent timeout/tolerance/lazy, static proxies comments, and allows use: [] when static proxies exist
  const groupYaml = `mixed-port: 7890
proxy-providers:
  p1:
    type: http
    url: https://example.org/p1
  p2:
    type: http
    url: https://example.org/p2
proxy-groups:
  - name: AUTO-HOP
    type: url-test
    use:
      - p1
    proxies:
      - DIRECT # keep static member comment
    url: https://www.gstatic.com/generate_204
    interval: 300
rules:
  - MATCH,AUTO-HOP
`;
  const updatedGroup = mutateUpsertGroup(groupYaml, {
    originalName: "AUTO-HOP",
    name: "AUTO-HOP",
    type: "url-test",
    use: ["p1", "p2"],
    filter: "US",
  });
  assert.ok(updatedGroup.includes("# keep static member comment"));
  assert.ok(!updatedGroup.includes("timeout:"));
  assert.ok(!updatedGroup.includes("tolerance:"));
  assert.ok(!updatedGroup.includes("lazy:"));
  assert.deepEqual(parseConfigSummary(updatedGroup).groups[0].use, ["p1", "p2"]);

  // Removing all subscriptions while keeping existing static proxies succeeds and preserves comment
  const clearedUse = mutateUpsertGroup(updatedGroup, {
    originalName: "AUTO-HOP",
    name: "AUTO-HOP",
    type: "url-test",
    use: [],
  });
  assert.ok(clearedUse.includes("# keep static member comment"));
  assert.deepEqual(parseConfigSummary(clearedUse).groups[0].use, []);
  assert.deepEqual(parseConfigSummary(clearedUse).groups[0].proxies, ["DIRECT"]);
});

test("R2-M4: revision is bound to resolved configPath identity", () => {
  const revA = computeRevision(SAMPLE_CONFIG, "/etc/mihomo-a/config.yaml");
  const revB = computeRevision(SAMPLE_CONFIG, "/etc/mihomo-b/config.yaml");
  assert.notEqual(revA, revB);
});

test("H6 & M4: unsupported proxy types and complex logical rules are marked non-editable and guarded server-side", () => {
  const summary = parseConfigSummary(SAMPLE_CONFIG);
  const socksNode = summary.proxies.find((p) => p.name === "RES-STATIC");
  const vlessNode = summary.proxies.find((p) => p.name === "VLESS-NODE");
  assert.equal(socksNode?.editable, true);
  assert.equal(vlessNode?.editable, false);

  assert.throws(
    () =>
      mutateUpsertProxy(SAMPLE_CONFIG, {
        originalName: "VLESS-NODE",
        name: "VLESS-NODE",
        type: "socks5",
        server: "198.51.100.55",
        port: 443,
      }),
    /不支持结构化修改/,
  );

  const complexRule = summary.rules.find((r) => r.type === "AND");
  assert.equal(complexRule?.editable, false);

  const srcRule = summary.rules.find((r) => r.type === "IP-CIDR");
  assert.equal(srcRule?.noResolve, true);
  assert.deepEqual(srcRule?.extraParams, ["src"]);
  assert.equal(
    formatRuleString({
      type: srcRule!.type,
      payload: srcRule!.payload,
      target: srcRule!.target,
      noResolve: srcRule!.noResolve,
      extraParams: srcRule!.extraParams,
    }),
    "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve,src",
  );
});

test("H5 & M3: listener edit preserves rule when omitted, cascades IN-NAME on rename, and guards IN-NAME delete", () => {
  const portEdited = mutateUpsertListener(SAMPLE_CONFIG, {
    originalName: "app-dedicated",
    name: "app-renamed",
    type: "mixed",
    listen: "127.0.0.1",
    port: 7899,
    proxy: "RES-STATIC",
  });
  const summary = parseConfigSummary(portEdited);
  assert.equal(summary.listeners[0].name, "app-renamed");
  assert.equal(summary.listeners[0].rule, "sub-rule-alpha");
  assert.equal(summary.rules[0].raw, "IN-NAME,app-renamed,RES-STATIC");
  assert.ok(portEdited.includes("# keep listener rule comment"));

  assert.throws(() => mutateDeleteListener(portEdited, "app-renamed"), /IN-NAME/);
});

test("H7: alias-backed sections refuse structured mutation instead of replacing shared anchors", () => {
  const aliasedYaml = `mixed-port: 7890
pool: &pool
  - name: A
    type: socks5
    server: 198.51.100.1
    port: 1080
proxies: *pool
rules:
  - MATCH,DIRECT
`;
  const summary = parseConfigSummary(aliasedYaml);
  assert.equal(summary.proxies.length, 1);

  assert.throws(
    () =>
      mutateUpsertProxy(aliasedYaml, {
        name: "B",
        type: "socks5",
        server: "198.51.100.2",
        port: 1080,
      }),
    /YAML 别名引用/,
  );
});

test("M5: mutateRules preserves per-rule inline comments across reorder and insertion", () => {
  const reordered = mutateRules(SAMPLE_CONFIG, [
    "DOMAIN-SUFFIX,example.org,DIRECT",
    "DOMAIN-SUFFIX,added.example,PROXY",
    "IN-NAME,app-dedicated,RES-STATIC",
    "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve,src",
    "AND,((DOMAIN-SUFFIX,foo.com),(DST-PORT,443)),PROXY",
    "MATCH,PROXY",
  ]);
  assert.ok(reordered.includes("# keep direct comment"));
  assert.ok(reordered.includes("# keep listener rule comment"));
});

test("M11: non-ASCII provider names generate unique non-colliding cache paths", () => {
  const withUs = mutateUpsertProvider(SAMPLE_CONFIG, {
    name: "美国",
    url: "https://us.example.com/sub",
  });
  const withJp = mutateUpsertProvider(withUs, {
    name: "日本",
    url: "https://jp.example.com/sub",
  });
  const summary = parseConfigSummary(withJp);
  const usPath = summary.providers.find((p) => p.name === "美国")?.path;
  const jpPath = summary.providers.find((p) => p.name === "日本")?.path;
  assert.ok(usPath && jpPath);
  assert.notEqual(usPath, jpPath);
});

test("M2: renaming a rule-provider cascades RULE-SET references", () => {
  const withRp = mutateUpsertRuleProvider(SAMPLE_CONFIG, {
    name: "apple",
    type: "http",
    behavior: "domain",
    format: "yaml",
    url: "https://rules.example.com/apple.yaml",
    interval: 86400,
  });
  const withRule = mutateRules(withRp, [
    "RULE-SET,apple,DIRECT",
    "AND,((DOMAIN-SUFFIX,foo.com),(DST-PORT,443)),PROXY",
    "MATCH,PROXY",
  ]);
  const renamed = mutateUpsertRuleProvider(withRule, {
    originalName: "apple",
    name: "apple-cn",
    type: "http",
    behavior: "domain",
    format: "yaml",
  });
  const summary = parseConfigSummary(renamed);
  assert.equal(summary.rules[0].raw, "RULE-SET,apple-cn,DIRECT");
});

test("buildChainSummaries traces configured fixed exit and listener protocol", () => {
  const summary = parseConfigSummary(SAMPLE_CONFIG);
  const chains = buildChainSummaries(summary, {
    "RES-STATIC": { type: "Socks5", alive: true, "dialer-proxy": "FIRST-HOP-AUTO" },
    "FIRST-HOP-AUTO": { type: "URLTest", alive: true, now: "US-CMIN-01" },
  });
  assert.equal(chains.length, 1);
  assert.equal(chains[0].fixedExitConfigured, true);
  assert.equal(chains[0].listenerType, "mixed");
  assert.equal(chains[0].expectedIp, "198.51.100.42");
  assert.equal(chains[0].hops.length, 3);
  assert.equal(chains[0].hops[2].activeNode, "US-CMIN-01");
});

test("upsert proxy preserves password, unknown fields, and comments; delete guards stay active", () => {
  const updated = mutateUpsertProxy(SAMPLE_CONFIG, {
    originalName: "RES-STATIC",
    name: "RES-STATIC-V2",
    type: "socks5",
    server: "198.51.100.99",
    port: 2443,
    username: "resuser",
    password: "",
    dialerProxy: "FIRST-HOP-AUTO",
  });
  assert.ok(updated.includes("custom-vendor-flag: keep-me"));
  assert.equal(extractSecret(updated, "proxy", "RES-STATIC-V2").value, "res-secret-password");

  assert.throws(() => mutateDeleteProvider(updated, "sub-main"), /正被代理组引用/);
  assert.throws(() => mutateDeleteProxy(updated, "RES-STATIC-V2"), /仍被引用/);
  assert.throws(() => mutateDeleteGroup(updated, "FIRST-HOP-AUTO"), /仍被引用/);

  const modeChanged = mutateMode(updated, "global");
  assert.equal(parseConfigSummary(modeChanged).general.mode, "global");
  assert.notEqual(computeRevision(updated), computeRevision(modeChanged));

  const parsedSimple = parseRuleString("MATCH,PROXY", 0);
  assert.equal(parsedSimple.type, "MATCH");
  assert.equal(parsedSimple.target, "PROXY");
});
