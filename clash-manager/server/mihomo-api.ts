import http from "node:http";
import https from "node:https";

export interface MihomoApiOptions {
  controllerUrl: string;
  secret?: string;
}

interface HttpResponse {
  status: number;
  body: string;
}

function requestRaw(
  options: MihomoApiOptions,
  method: string,
  pathWithQuery: string,
  body?: unknown,
  timeoutMs = 8000,
): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let activeRes: http.IncomingMessage | null = null;
    const url = new URL(pathWithQuery, options.controllerUrl);
    const transport = url.protocol === "https:" ? https : http;
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers: Record<string, string> = {};
    if (options.secret) {
      headers["Authorization"] = `Bearer ${options.secret}`;
    }
    if (payload !== undefined) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(Buffer.byteLength(payload, "utf8"));
    }

    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      fn();
    };

    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        headers,
      },
      (res) => {
        activeRes = res;
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("aborted", () => {
          done(() => reject(new Error(`Mihomo 控制器响应提前中断（${method} ${pathWithQuery}）`)));
        });
        res.on("error", (err) => {
          done(() => reject(err));
        });
        res.on("end", () => {
          done(() =>
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        });
        res.on("close", () => {
          if (!res.complete) {
            done(() =>
              reject(new Error(`Mihomo 控制器连接在响应完成前关闭（${method} ${pathWithQuery}）`)),
            );
          }
        });
      },
    );

    const deadline = setTimeout(() => {
      req.destroy();
      activeRes?.destroy();
      done(() => reject(new Error(`连接 Mihomo 控制器超时 (${timeoutMs}ms)`)));
    }, timeoutMs);

    req.on("error", (err) => {
      done(() => reject(err));
    });
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function requestJson<T>(
  options: MihomoApiOptions,
  method: string,
  pathWithQuery: string,
  body?: unknown,
  timeoutMs = 8000,
): Promise<T> {
  const res = await requestRaw(options, method, pathWithQuery, body, timeoutMs);
  if (res.status < 200 || res.status >= 300) {
    let detail = res.body.trim();
    try {
      const parsed = JSON.parse(detail) as { message?: string };
      if (parsed?.message) detail = parsed.message;
    } catch {
      // keep raw body
    }
    throw new Error(
      `Mihomo API ${method} ${pathWithQuery} 返回 HTTP ${res.status}${detail ? `：${detail}` : ""}`,
    );
  }
  if (!res.body.trim()) return undefined as T;
  return JSON.parse(res.body) as T;
}

export interface LiveVersion {
  version: string;
  meta?: boolean;
}

export interface LiveConfigs {
  mode?: string;
  "mixed-port"?: number;
  "allow-lan"?: boolean;
  "log-level"?: string;
}

export interface LiveProxyEntry {
  name?: string;
  type?: string;
  now?: string;
  all?: string[];
  alive?: boolean;
  "dialer-proxy"?: string;
  history?: Array<{ time?: string; delay?: number }>;
}

export interface LiveProviderEntry {
  name?: string;
  vehicleType?: string;
  updatedAt?: string;
  subscriptionInfo?: {
    Upload?: number;
    Download?: number;
    Total?: number;
    Expire?: number;
  };
  proxies?: LiveProxyEntry[];
}

export interface LiveRuleProviderEntry {
  name?: string;
  vehicleType?: string;
  behavior?: string;
  ruleCount?: number;
  updatedAt?: string;
}

export interface LiveRuleEntry {
  index?: number;
  type?: string;
  payload?: string;
  proxy?: string;
  extra?: {
    disabled?: boolean;
    hitCount?: number;
    hitAt?: string;
  };
}

export interface LiveConnectionsPayload {
  downloadTotal?: number;
  uploadTotal?: number;
  connections?: Array<{
    id?: string;
    upload?: number;
    download?: number;
    start?: string;
    chains?: string[];
    rule?: string;
    rulePayload?: string;
    metadata?: {
      network?: string;
      host?: string;
      destinationIP?: string;
      destinationPort?: string;
      inboundName?: string;
      inboundPort?: string;
    };
  }>;
}

export function createMihomoApi(options: MihomoApiOptions) {
  return {
    getVersion: () => requestJson<LiveVersion>(options, "GET", "/version", undefined, 4000),
    getConfigs: () => requestJson<LiveConfigs>(options, "GET", "/configs", undefined, 4000),
    patchMode: (mode: "rule" | "global" | "direct") =>
      requestJson<void>(options, "PATCH", "/configs", { mode }, 5000),
    reloadConfig: (configPath: string) =>
      requestJson<void>(options, "PUT", "/configs?force=true", { path: configPath }, 15000),
    getProxies: () =>
      requestJson<{ proxies?: Record<string, LiveProxyEntry> }>(
        options,
        "GET",
        "/proxies",
        undefined,
        6000,
      ),
    selectProxy: (group: string, proxy: string) =>
      requestJson<void>(
        options,
        "PUT",
        `/proxies/${encodeURIComponent(group)}`,
        { name: proxy },
        6000,
      ),
    testProxyDelay: (name: string, url: string, timeout: number) =>
      requestJson<{ delay?: number }>(
        options,
        "GET",
        `/proxies/${encodeURIComponent(name)}/delay?timeout=${timeout}&url=${encodeURIComponent(url)}`,
        undefined,
        timeout + 4000,
      ),
    testGroupDelay: (name: string, url: string, timeout: number) =>
      requestJson<Record<string, number>>(
        options,
        "GET",
        `/group/${encodeURIComponent(name)}/delay?timeout=${timeout}&url=${encodeURIComponent(url)}`,
        undefined,
        timeout + 8000,
      ),
    getProxyProviders: () =>
      requestJson<{ providers?: Record<string, LiveProviderEntry> }>(
        options,
        "GET",
        "/providers/proxies",
        undefined,
        6000,
      ),
    updateProxyProvider: (name: string) =>
      requestJson<void>(
        options,
        "PUT",
        `/providers/proxies/${encodeURIComponent(name)}`,
        undefined,
        25000,
      ),
    healthcheckProxyProvider: (name: string) =>
      requestJson<void>(
        options,
        "GET",
        `/providers/proxies/${encodeURIComponent(name)}/healthcheck`,
        undefined,
        25000,
      ),
    getRuleProviders: () =>
      requestJson<{ providers?: Record<string, LiveRuleProviderEntry> }>(
        options,
        "GET",
        "/providers/rules",
        undefined,
        6000,
      ),
    updateRuleProvider: (name: string) =>
      requestJson<void>(
        options,
        "PUT",
        `/providers/rules/${encodeURIComponent(name)}`,
        undefined,
        25000,
      ),
    getRules: () =>
      requestJson<{ rules?: LiveRuleEntry[] }>(options, "GET", "/rules", undefined, 6000),
    getConnections: () =>
      requestJson<LiveConnectionsPayload>(options, "GET", "/connections", undefined, 5000),
    closeConnection: (id: string) =>
      requestJson<void>(
        options,
        "DELETE",
        `/connections/${encodeURIComponent(id)}`,
        undefined,
        5000,
      ),
    closeAllConnections: () =>
      requestJson<void>(options, "DELETE", "/connections", undefined, 5000),
  };
}
