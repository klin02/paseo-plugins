import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

export interface EgressProbeResult {
  ok: boolean;
  proxyAddress: string;
  protocol: "http" | "socks5";
  latencyMs: number;
  ip: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  postal: string | null;
  asn: string | null;
  org: string | null;
  source: string | null;
  matchesExpected: boolean | null;
  error: string | null;
}

function httpsGetOverSocket(
  rawSocket: net.Socket,
  targetHost: string,
  targetPath: string,
  timeoutMs: number,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let activeRes: http.IncomingMessage | null = null;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const tlsSocket = tls.connect({
      socket: rawSocket,
      servername: targetHost,
      rejectUnauthorized: true,
    });

    const httpsReq = https.request(
      {
        hostname: targetHost,
        port: 443,
        path: targetPath,
        method: "GET",
        createConnection: () => tlsSocket,
        headers: {
          Host: targetHost,
          "User-Agent": "curl/8.5.0",
          Accept: "application/json",
          Connection: "close",
        },
      },
      (httpsRes) => {
        activeRes = httpsRes;
        const chunks: Buffer[] = [];
        httpsRes.on("data", (chunk: Buffer) => chunks.push(chunk));
        httpsRes.on("aborted", () => {
          finish(() => reject(new Error(`代理隧道读取 ${targetHost} 响应中断`)));
        });
        httpsRes.on("error", (err) => {
          finish(() => reject(new Error(`代理隧道响应异常：${err.message}`)));
        });
        httpsRes.on("end", () => {
          finish(() =>
            resolve({
              status: httpsRes.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        });
        httpsRes.on("close", () => {
          if (!httpsRes.complete) {
            finish(() => reject(new Error(`代理隧道读取 ${targetHost} 未完成即关闭`)));
          }
        });
      },
    );

    const timer = setTimeout(() => {
      httpsReq.destroy();
      activeRes?.destroy();
      tlsSocket.destroy();
      rawSocket.destroy();
      finish(() => reject(new Error(`通过代理请求 ${targetHost} 超时 (${timeoutMs}ms)`)));
    }, timeoutMs);

    httpsReq.on("error", (err) => {
      tlsSocket.destroy();
      finish(() => reject(new Error(`代理隧道请求 ${targetHost} 失败：${err.message}`)));
    });
    httpsReq.end();
  });
}

function openHttpConnectTunnel(
  proxyHost: string,
  proxyPort: number,
  targetHost: string,
  timeoutMs: number,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const connectReq = http.request({
      host: proxyHost,
      port: proxyPort,
      method: "CONNECT",
      path: `${targetHost}:443`,
      headers: { Host: `${targetHost}:443` },
    });

    const timer = setTimeout(() => {
      connectReq.destroy();
      finish(() => reject(new Error(`连接 HTTP 代理 ${proxyHost}:${proxyPort} 超时 (${timeoutMs}ms)`)));
    }, timeoutMs);

    connectReq.on("error", (err) => {
      finish(() => reject(new Error(`无法连接本地 HTTP 代理 ${proxyHost}:${proxyPort}：${err.message}`)));
    });

    connectReq.on("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        finish(() =>
          reject(new Error(`代理 ${proxyHost}:${proxyPort} 拒绝 CONNECT（HTTP ${res.statusCode}）`)),
        );
        return;
      }
      finish(() => resolve(socket));
    });

    connectReq.end();
  });
}

function openSocks5Tunnel(
  proxyHost: string,
  proxyPort: number,
  targetHost: string,
  timeoutMs: number,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stage: "greeting" | "connect" = "greeting";
    let buffer = Buffer.alloc(0);

    const socket = net.connect({ host: proxyHost, port: proxyPort });
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener("data", onData);
      socket.removeListener("error", onError);
      socket.removeListener("close", onClose);
      fn();
    };

    const fail = (msg: string) => {
      socket.destroy();
      finish(() => reject(new Error(msg)));
    };

    const timer = setTimeout(() => {
      fail(`连接 SOCKS5 代理 ${proxyHost}:${proxyPort} 超时 (${timeoutMs}ms)`);
    }, timeoutMs);

    const onError = (err: Error) => {
      fail(`无法连接本地 SOCKS5 代理 ${proxyHost}:${proxyPort}：${err.message}`);
    };

    const onClose = () => {
      fail(`SOCKS5 代理 ${proxyHost}:${proxyPort} 在握手完成前关闭`);
    };

    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === "greeting") {
        if (buffer.length < 2) return;
        const ver = buffer[0];
        const method = buffer[1];
        buffer = buffer.subarray(2);
        if (ver !== 0x05 || method !== 0x00) {
          fail(`SOCKS5 握手被拒绝（ver=${ver}, method=${method}）`);
          return;
        }
        stage = "connect";
        const hostBytes = Buffer.from(targetHost, "utf8");
        if (hostBytes.length > 255) {
          fail("目标主机名过长");
          return;
        }
        const req = Buffer.alloc(7 + hostBytes.length);
        req[0] = 0x05;
        req[1] = 0x01; // CONNECT
        req[2] = 0x00;
        req[3] = 0x03; // DOMAINNAME
        req[4] = hostBytes.length;
        hostBytes.copy(req, 5);
        req.writeUInt16BE(443, 5 + hostBytes.length);
        socket.write(req);
        if (buffer.length === 0) return;
      }

      if (stage === "connect") {
        if (buffer.length < 4) return;
        const ver = buffer[0];
        const rep = buffer[1];
        const atyp = buffer[3];
        if (ver !== 0x05) {
          fail(`SOCKS5 响应版本异常（${ver}）`);
          return;
        }
        if (rep !== 0x00) {
          fail(`SOCKS5 CONNECT 失败（错误码 0x${rep.toString(16)}）`);
          return;
        }
        let needed = 0;
        if (atyp === 0x01) needed = 4 + 4 + 2;
        else if (atyp === 0x04) needed = 4 + 16 + 2;
        else if (atyp === 0x03) {
          if (buffer.length < 5) return;
          needed = 4 + 1 + buffer[4] + 2;
        } else {
          fail(`SOCKS5 返回未知地址类型（${atyp}）`);
          return;
        }
        if (buffer.length < needed) return;
        const leftover = buffer.subarray(needed);
        if (leftover.length > 0) socket.unshift(leftover);
        finish(() => resolve(socket));
      }
    };

    socket.on("error", onError);
    socket.on("close", onClose);
    socket.on("data", onData);
    socket.on("connect", () => {
      // SOCKS5 greeting: version 5, 1 method, no-auth (0x00)
      socket.write(Buffer.from([0x05, 0x01, 0x00]));
    });
  });
}

async function httpsGetViaLocalProxy(
  protocol: "http" | "socks5",
  proxyHost: string,
  proxyPort: number,
  targetHost: string,
  targetPath: string,
  deadlineAt: number,
): Promise<{ status: number; body: string }> {
  const remainingForTunnel = deadlineAt - Date.now();
  if (remainingForTunnel <= 0) {
    throw new Error("出口探测已超过总超时预算");
  }
  const tunnelSocket =
    protocol === "socks5"
      ? await openSocks5Tunnel(proxyHost, proxyPort, targetHost, remainingForTunnel)
      : await openHttpConnectTunnel(proxyHost, proxyPort, targetHost, remainingForTunnel);
  const remainingForHttps = deadlineAt - Date.now();
  if (remainingForHttps <= 0) {
    tunnelSocket.destroy();
    throw new Error("出口探测在隧道建立后超过总超时预算");
  }
  return httpsGetOverSocket(tunnelSocket, targetHost, targetPath, remainingForHttps);
}

function normalizeGeoPayload(
  source: string,
  payload: Record<string, unknown>,
): Omit<
  EgressProbeResult,
  "ok" | "proxyAddress" | "protocol" | "latencyMs" | "matchesExpected" | "error"
> | null {
  const ip = typeof payload["ip"] === "string" ? payload["ip"].trim() : "";
  if (!ip) return null;

  const str = (key: string) =>
    typeof payload[key] === "string" && payload[key] ? String(payload[key]) : null;
  const asnVal = payload["asn"];
  const asn =
    typeof asnVal === "string"
      ? asnVal
      : typeof asnVal === "number"
        ? `AS${asnVal}`
        : null;

  return {
    ip,
    country: str("country") ?? str("country_name") ?? str("country_code"),
    region: str("region"),
    city: str("city"),
    postal: str("postal"),
    asn,
    org: str("org") ?? str("organization") ?? str("asn_organization") ?? str("isp"),
    source,
  };
}

const PROBE_ENDPOINTS: Array<{ host: string; path: string; label: string }> = [
  { host: "ipdata.co", path: "/", label: "ipdata.co" },
  { host: "api.ip.sb", path: "/geoip", label: "api.ip.sb" },
];

export async function checkProxyEgress(input: {
  port: number;
  host?: string;
  protocol?: "http" | "socks5";
  expectedIp?: string;
  timeoutMs?: number;
}): Promise<EgressProbeResult> {
  const protocol = input.protocol ?? "http";
  const rawHost = input.host?.trim() || "127.0.0.1";
  const proxyHost = rawHost === "0.0.0.0" || rawHost === "::" ? "127.0.0.1" : rawHost;
  const proxyAddress = `${proxyHost}:${input.port}`;
  const timeoutMs = input.timeoutMs ?? 12000;
  const started = Date.now();
  const deadlineAt = started + timeoutMs;
  const errors: string[] = [];

  for (const endpoint of PROBE_ENDPOINTS) {
    if (Date.now() >= deadlineAt) {
      errors.push(`总探测超时 (${timeoutMs}ms)`);
      break;
    }
    try {
      const res = await httpsGetViaLocalProxy(
        protocol,
        proxyHost,
        input.port,
        endpoint.host,
        endpoint.path,
        deadlineAt,
      );
      if (res.status < 200 || res.status >= 300) {
        errors.push(`${endpoint.label}: HTTP ${res.status}`);
        continue;
      }
      const parsed = JSON.parse(res.body) as Record<string, unknown>;
      const normalized = normalizeGeoPayload(endpoint.label, parsed);
      if (!normalized) {
        errors.push(`${endpoint.label}: 响应中缺少 IP 字段`);
        continue;
      }
      const expected = input.expectedIp?.trim() || "";
      return {
        ok: true,
        proxyAddress,
        protocol,
        latencyMs: Date.now() - started,
        ...normalized,
        matchesExpected: expected ? normalized.ip === expected : null,
        error: null,
      };
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    ok: false,
    proxyAddress,
    protocol,
    latencyMs: Date.now() - started,
    ip: null,
    country: null,
    region: null,
    city: null,
    postal: null,
    asn: null,
    org: null,
    source: null,
    matchesExpected: null,
    error: errors.join("；") || "代理探测失败。",
  };
}
