import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  access,
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { LocalIsolationStatus } from "../shared/contracts.ts";
import type { ParsedConfigSummary } from "./yaml-config.ts";

const execFileAsync = promisify(execFile);

export const LOCAL_ACCESS_SERVICE_NAME = "mihomo-local-access.service";
export const LOCAL_ACCESS_HELPER_NAME = "mihomo-local-access";
export const LOCAL_ACCESS_DIR_NAME = "local-access";
export const ISOLATION_BACKEND_LISTEN = "127.0.0.2";
export const ISOLATION_CLIENT_LISTEN = "127.0.0.1";

export const CERT_FILENAMES = ["server.pem", "server.key", "client.pem", "client.key"] as const;

/**
 * Bundled Python 3 per-UID TCP-to-mTLS access gate script.
 * Uses Linux NETLINK_INET_DIAG exact 4-tuple lookup (non-dump, fail-closed) to allow only
 * the owning Linux UID on 127.0.0.1:<port>, then forwards over TLS 1.2+ mTLS to 127.0.0.2:<port>.
 */
export const MIHOMO_LOCAL_ACCESS_SCRIPT = `#!/usr/bin/env python3
"""Local per-UID TCP-to-mTLS access gate for Mihomo listeners.

Accepts plaintext local proxy connections on 127.0.0.1:<port>, verifies the
connecting socket's Linux kernel UID via exact-tuple NETLINK_INET_DIAG, and
forwards authorized traffic over mutual TLS to Mihomo on 127.0.0.2:<port>.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import pathlib
import signal
import socket
import ssl
import struct
import sys
import time
from typing import Optional

NETLINK_INET_DIAG = 4
SOCK_DIAG_BY_FAMILY = 20
NLM_F_REQUEST = 1
NLMSG_ERROR = 2


class NetlinkUidChecker:
    """Exact 4-tuple TCP socket UID resolver via Linux NETLINK_INET_DIAG."""

    def __init__(self) -> None:
        self._sock: Optional[socket.socket] = None
        self._seq: int = 1
        self._open()

    def _open(self) -> None:
        self.close()
        sock = socket.socket(socket.AF_NETLINK, socket.SOCK_DGRAM, NETLINK_INET_DIAG)
        sock.settimeout(0.5)
        self._sock = sock

    def close(self) -> None:
        if self._sock is not None:
            try:
                self._sock.close()
            except OSError:
                pass
            self._sock = None

    def query_tcp_v4_uid(
        self,
        client_ip: str,
        client_port: int,
        server_ip: str,
        server_port: int,
    ) -> Optional[int]:
        try:
            src_bytes = socket.inet_pton(socket.AF_INET, client_ip)
            dst_bytes = socket.inet_pton(socket.AF_INET, server_ip)
        except OSError:
            return None

        sockid = (
            struct.pack("!HH", client_port, server_port)
            + src_bytes
            + b"\\x00" * 12
            + dst_bytes
            + b"\\x00" * 12
            + struct.pack("=III", 0, 0xFFFFFFFF, 0xFFFFFFFF)
        )
        req = struct.pack("=BBBBI", socket.AF_INET, socket.IPPROTO_TCP, 0, 0, 0xFFFFFFFF) + sockid

        for attempt in range(2):
            try:
                if self._sock is None:
                    self._open()
                assert self._sock is not None
                seq = self._seq
                self._seq = (self._seq + 1) & 0x7FFFFFFF or 1
                nlmsg = struct.pack("=IHHII", 16 + len(req), SOCK_DIAG_BY_FAMILY, NLM_F_REQUEST, seq, 0) + req
                self._sock.sendto(nlmsg, (0, 0))
                data = self._sock.recv(4096)
                if len(data) < 16:
                    return None
                nl_len, nl_type, _nl_flags, nl_seq, _nl_pid = struct.unpack_from("=IHHII", data, 0)
                if nl_seq != seq:
                    self._open()
                    continue
                if nl_type == NLMSG_ERROR:
                    return None
                if nl_type != SOCK_DIAG_BY_FAMILY or nl_len < 16 + 72 or len(data) < 16 + 72:
                    return None
                r_sport, r_dport = struct.unpack_from("!HH", data, 20)
                r_src = data[24:28]
                r_dst = data[40:44]
                if (
                    r_sport != client_port
                    or r_dport != server_port
                    or r_src != src_bytes
                    or r_dst != dst_bytes
                ):
                    return None
                uid, _inode = struct.unpack_from("=II", data, 16 + 64)
                return uid
            except OSError:
                if attempt == 0:
                    self._open()
                    continue
                return None
        return None


def parse_host_port(spec: str) -> tuple[str, int]:
    host, sep, port_s = spec.rpartition(":")
    if not sep or not host:
        raise argparse.ArgumentTypeError(f"Invalid host:port: {spec!r}")
    port = int(port_s)
    if not (1 <= port <= 65535):
        raise argparse.ArgumentTypeError(f"Port out of range: {port}")
    return host, port


def parse_route(spec: str) -> tuple[str, int, str, int]:
    lhs, sep, rhs = spec.partition("=")
    if not sep:
        raise argparse.ArgumentTypeError(f"Route must be listen_host:port=backend_host:port, got {spec!r}")
    l_host, l_port = parse_host_port(lhs)
    b_host, b_port = parse_host_port(rhs)
    return l_host, l_port, b_host, b_port


def build_mtls_context(cert_dir: pathlib.Path) -> ssl.SSLContext:
    server_cert = cert_dir / "server.pem"
    client_cert = cert_dir / "client.pem"
    client_key = cert_dir / "client.key"
    for p in (server_cert, client_cert, client_key):
        if not p.is_file():
            raise FileNotFoundError(f"Missing mTLS file: {p}")

    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_verify_locations(cafile=str(server_cert))
    ctx.load_cert_chain(certfile=str(client_cert), keyfile=str(client_key))
    ctx.verify_mode = ssl.CERT_REQUIRED
    ctx.check_hostname = True
    return ctx


def abort_writer(writer: asyncio.StreamWriter) -> None:
    sock = writer.get_extra_info("socket")
    if sock is not None:
        try:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
        except OSError:
            pass
    try:
        writer.close()
    except Exception:
        pass


def enable_nodelay(writer: asyncio.StreamWriter) -> None:
    sock = writer.get_extra_info("socket")
    if sock is not None:
        try:
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass


async def pipe_stream(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    try:
        while True:
            chunk = await reader.read(65536)
            if not chunk:
                break
            writer.write(chunk)
            await writer.drain()
        if writer.can_write_eof():
            try:
                writer.write_eof()
            except OSError:
                pass
    except (OSError, asyncio.CancelledError):
        pass


def has_own_process_with_env_needle(uid: int, needle: bytes) -> bool:
    my_pid = os.getpid()
    proc = pathlib.Path("/proc")
    for entry in proc.iterdir():
        name = entry.name
        if not name.isdigit():
            continue
        pid = int(name)
        if pid == my_pid:
            continue
        try:
            if entry.stat().st_uid != uid:
                continue
            env_bytes = (entry / "environ").read_bytes()
            if needle in env_bytes:
                return True
        except OSError:
            continue
    return False


class AccessGateServer:
    def __init__(
        self,
        routes: list[tuple[str, int, str, int]],
        ssl_ctx: ssl.SSLContext,
        allowed_uid: int,
        connect_timeout: float = 10.0,
    ) -> None:
        self.routes = routes
        self.ssl_ctx = ssl_ctx
        self.allowed_uid = allowed_uid
        self.connect_timeout = connect_timeout
        self.checker = NetlinkUidChecker()
        self._servers: list[asyncio.AbstractServer] = []
        self._active_conns: int = 0
        self._last_deny_log: float = 0.0

    async def start(self) -> None:
        for l_host, l_port, b_host, b_port in self.routes:
            if l_host != "127.0.0.1":
                raise ValueError(f"Refusing non-loopback listen host: {l_host}")

            async def _handler(
                reader: asyncio.StreamReader,
                writer: asyncio.StreamWriter,
                listen_host: str = l_host,
                listen_port: int = l_port,
                backend_host: str = b_host,
                backend_port: int = b_port,
            ) -> None:
                await self._handle_client(
                    reader, writer, listen_host, listen_port, backend_host, backend_port
                )

            server = await asyncio.start_server(
                _handler,
                host=l_host,
                port=l_port,
                family=socket.AF_INET,
                reuse_address=True,
                backlog=256,
            )
            self._servers.append(server)
            print(
                f"[mihomo-local-access] listening on {l_host}:{l_port} -> tls://{b_host}:{b_port} (uid={self.allowed_uid})",
                flush=True,
            )

    async def close(self) -> None:
        for server in self._servers:
            server.close()
        for server in self._servers:
            try:
                await server.wait_closed()
            except Exception:
                pass
        self._servers.clear()
        self.checker.close()

    async def _handle_client(
        self,
        c_reader: asyncio.StreamReader,
        c_writer: asyncio.StreamWriter,
        listen_host: str,
        listen_port: int,
        backend_host: str,
        backend_port: int,
    ) -> None:
        peer = c_writer.get_extra_info("peername")
        if not peer or not isinstance(peer, tuple) or len(peer) < 2:
            abort_writer(c_writer)
            return
        client_ip, client_port = str(peer[0]), int(peer[1])
        if client_ip != "127.0.0.1":
            abort_writer(c_writer)
            return

        uid = self.checker.query_tcp_v4_uid(client_ip, client_port, listen_host, listen_port)
        if uid != self.allowed_uid:
            now = time.monotonic()
            if now - self._last_deny_log >= 2.0:
                self._last_deny_log = now
                print(
                    f"[mihomo-local-access] denied {client_ip}:{client_port} -> {listen_host}:{listen_port} (uid={uid}, expected={self.allowed_uid})",
                    file=sys.stderr,
                    flush=True,
                )
            abort_writer(c_writer)
            return

        enable_nodelay(c_writer)
        b_writer: Optional[asyncio.StreamWriter] = None
        self._active_conns += 1
        try:
            b_reader, b_writer = await asyncio.wait_for(
                asyncio.open_connection(
                    host=backend_host,
                    port=backend_port,
                    ssl=self.ssl_ctx,
                    server_hostname=backend_host,
                ),
                timeout=self.connect_timeout,
            )
            enable_nodelay(b_writer)
            t1 = asyncio.create_task(pipe_stream(c_reader, b_writer))
            t2 = asyncio.create_task(pipe_stream(b_reader, c_writer))
            await asyncio.gather(t1, t2, return_exceptions=True)
        except (OSError, ssl.SSLError, asyncio.TimeoutError) as err:
            if isinstance(err, ssl.SSLError):
                print(
                    f"[mihomo-local-access] backend TLS error ({backend_host}:{backend_port}): {err}",
                    file=sys.stderr,
                    flush=True,
                )
        except asyncio.CancelledError:
            pass
        finally:
            self._active_conns -= 1
            for w in (b_writer, c_writer):
                if w is not None:
                    try:
                        w.close()
                    except Exception:
                        pass


async def run_main(args: argparse.Namespace) -> int:
    routes = [parse_route(r) for r in args.route]
    ssl_ctx = build_mtls_context(pathlib.Path(args.cert_dir))
    allowed_uid = os.getuid() if args.allow_uid is None else args.allow_uid
    gate = AccessGateServer(routes=routes, ssl_ctx=ssl_ctx, allowed_uid=allowed_uid)
    await gate.start()

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            pass

    drain_task: Optional[asyncio.Task[None]] = None
    if args.drain_env:
        needle = args.drain_env.encode("utf-8")

        async def _watch_drain() -> None:
            idle_strikes = 0
            while not stop_event.is_set():
                try:
                    await asyncio.wait_for(stop_event.wait(), timeout=args.drain_interval)
                    break
                except asyncio.TimeoutError:
                    pass
                if gate._active_conns == 0 and not has_own_process_with_env_needle(os.getuid(), needle):
                    idle_strikes += 1
                    if idle_strikes >= 2:
                        print(
                            f"[mihomo-local-access] drain complete (no own processes with env {args.drain_env!r}); exiting.",
                            flush=True,
                        )
                        stop_event.set()
                        break
                else:
                    idle_strikes = 0

        drain_task = asyncio.create_task(_watch_drain())

    await stop_event.wait()
    if drain_task is not None:
        drain_task.cancel()
        try:
            await drain_task
        except asyncio.CancelledError:
            pass
    await gate.close()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Per-UID local TCP-to-mTLS access gate for Mihomo.")
    parser.add_argument("--cert-dir", required=True, help="Directory with server.pem, client.pem, client.key")
    parser.add_argument(
        "--route",
        action="append",
        required=True,
        help="Mapping 127.0.0.1:<listen_port>=127.0.0.2:<backend_port> (repeatable)",
    )
    parser.add_argument(
        "--allow-uid",
        type=int,
        default=None,
        help="Allowed Linux UID (defaults to current process UID)",
    )
    parser.add_argument(
        "--drain-env",
        default="",
        help="Optional env substring; exit automatically once no own process references it and active conns == 0",
    )
    parser.add_argument(
        "--drain-interval",
        type=float,
        default=15.0,
        help="Seconds between drain checks when --drain-env is set",
    )
    args = parser.parse_args()
    return asyncio.run(run_main(args))


if __name__ == "__main__":
    sys.exit(main())
`;

export interface IsolatedRoute {
  name: string;
  clientListen: string;
  backendListen: string;
  port: number;
  routeSpec: string;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface LocalIsolationDeps {
  platform: NodeJS.Platform;
  homeDir: string;
  uid: number | null;
  pythonBin: string;
  opensslBin: string;
  systemctlBin: string;
  execCmd: (cmd: string, args: string[], timeoutMs?: number) => Promise<ExecResult>;
  verifyPortOpen: (host: string, port: number, timeoutMs?: number) => Promise<boolean>;
}

async function defaultExecCmd(
  cmd: string,
  args: string[],
  timeoutMs = 15000,
): Promise<ExecResult> {
  try {
    const res = await execFileAsync(cmd, args, {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      encoding: "utf8",
    });
    return { stdout: res.stdout ?? "", stderr: res.stderr ?? "", exitCode: 0 };
  } catch (err) {
    const e = err as {
      stdout?: string;
      stderr?: string;
      code?: number | string;
      message?: string;
    };
    return {
      stdout: typeof e.stdout === "string" ? e.stdout : "",
      stderr: typeof e.stderr === "string" ? e.stderr : e.message ?? "",
      exitCode: typeof e.code === "number" ? e.code : 1,
    };
  }
}

async function defaultVerifyPortOpen(
  host: string,
  port: number,
  timeoutMs = 3000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const sock = net.createConnection({ host, port });
      const timer = setTimeout(() => {
        sock.destroy();
        resolve(false);
      }, 350);
      sock.once("connect", () => {
        clearTimeout(timer);
        sock.end();
        resolve(true);
      });
      sock.once("error", () => {
        clearTimeout(timer);
        sock.destroy();
        resolve(false);
      });
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

export function createDefaultIsolationDeps(
  overrides?: Partial<LocalIsolationDeps>,
): LocalIsolationDeps {
  return {
    platform: overrides?.platform ?? process.platform,
    homeDir: overrides?.homeDir ?? os.homedir(),
    uid:
      overrides?.uid !== undefined
        ? overrides.uid
        : typeof process.getuid === "function"
          ? process.getuid()
          : null,
    pythonBin: overrides?.pythonBin ?? "/usr/bin/python3",
    opensslBin: overrides?.opensslBin ?? "openssl",
    systemctlBin: overrides?.systemctlBin ?? "systemctl",
    execCmd: overrides?.execCmd ?? defaultExecCmd,
    verifyPortOpen: overrides?.verifyPortOpen ?? defaultVerifyPortOpen,
  };
}

function isLoopbackIpv4(addr: string): boolean {
  const parts = addr.split(".");
  if (parts.length !== 4 || parts[0] !== "127") return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

export function deriveIsolatedRoutes(summary: ParsedConfigSummary | null): IsolatedRoute[] {
  if (!summary) return [];
  const routes: IsolatedRoute[] = [];
  const seenPorts = new Set<number>();
  for (const listener of summary.rawTopology.listeners) {
    if (!listener.tlsClientAuth) continue;
    const clientListen = listener.clientListen.trim();
    const backendListen = listener.listen.trim();
    if (
      clientListen !== ISOLATION_CLIENT_LISTEN ||
      !isLoopbackIpv4(backendListen) ||
      backendListen === clientListen ||
      !Number.isInteger(listener.port) ||
      listener.port < 1 ||
      listener.port > 65535 ||
      seenPorts.has(listener.port)
    ) {
      continue;
    }
    seenPorts.add(listener.port);
    routes.push({
      name: listener.displayName,
      clientListen,
      backendListen,
      port: listener.port,
      routeSpec: `${clientListen}:${listener.port}=${backendListen}:${listener.port}`,
    });
  }
  return routes.sort((a, b) => a.port - b.port);
}

export function getLocalAccessPaths(configDir: string, deps: LocalIsolationDeps) {
  return {
    certDir: path.join(configDir, LOCAL_ACCESS_DIR_NAME),
    helperPath: path.join(deps.homeDir, ".local", "bin", LOCAL_ACCESS_HELPER_NAME),
    unitDir: path.join(deps.homeDir, ".config", "systemd", "user"),
    unitPath: path.join(deps.homeDir, ".config", "systemd", "user", LOCAL_ACCESS_SERVICE_NAME),
  };
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function writeFileAtomic(filePath: string, content: string, mode: number): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  await writeFile(tmpPath, content, { encoding: "utf8", mode });
  await chmod(tmpPath, mode);
  await rename(tmpPath, filePath);
}

function escapeSystemdArg(arg: string): string {
  if (/^[a-zA-Z0-9_./:=+-]+$/.test(arg)) return arg;
  return `"${arg.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function renderSystemdUnit(opts: {
  pythonBin: string;
  helperPath: string;
  certDir: string;
  routes: ReadonlyArray<IsolatedRoute>;
}): string {
  const execParts = [
    escapeSystemdArg(opts.pythonBin),
    escapeSystemdArg(opts.helperPath),
    "--cert-dir",
    escapeSystemdArg(opts.certDir),
  ];
  for (const route of opts.routes) {
    execParts.push("--route", escapeSystemdArg(route.routeSpec));
  }
  return `[Unit]
Description=Per-UID local TCP-to-mTLS access gate for Mihomo
After=network-online.target paseo-antigravity-proxy.service
Wants=paseo-antigravity-proxy.service

[Service]
Type=simple
ExecStart=${execParts.join(" ")}
Restart=always
RestartSec=1
LimitNOFILE=65536
UMask=0077

[Install]
WantedBy=default.target
`;
}

export function parseUnitRoutes(unitText: string): string[] {
  const execLine = unitText
    .split(/\r?\n/)
    .find((line) => line.trim().startsWith("ExecStart="));
  if (!execLine) return [];
  const matches = [...execLine.matchAll(/--route\s+"?([0-9.:=]+)"?/g)];
  return matches.map((m) => m[1]).sort();
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

export async function inspectMtlsCertificates(
  configDir: string,
  deps: LocalIsolationDeps,
): Promise<{ ready: boolean; expiresAt: string | null }> {
  const { certDir } = getLocalAccessPaths(configDir, deps);
  for (const name of CERT_FILENAMES) {
    if (!(await fileExists(path.join(certDir, name)))) {
      return { ready: false, expiresAt: null };
    }
  }
  let expiresAt: string | null = null;
  const res = await deps.execCmd(deps.opensslBin, [
    "x509",
    "-enddate",
    "-noout",
    "-in",
    path.join(certDir, "server.pem"),
  ]);
  if (res.exitCode === 0) {
    const m = /notAfter=(.+)/.exec(res.stdout);
    if (m) {
      const parsed = Date.parse(m[1].trim());
      expiresAt = Number.isFinite(parsed) ? new Date(parsed).toISOString() : m[1].trim();
    }
  }
  return { ready: true, expiresAt };
}

async function generateCertPairInDir(
  targetDir: string,
  deps: LocalIsolationDeps,
  backendIp = ISOLATION_BACKEND_LISTEN,
): Promise<void> {
  if (!isLoopbackIpv4(backendIp)) {
    throw new Error(`非法 mTLS 后端地址：${backendIp}`);
  }
  await mkdir(targetDir, { recursive: true, mode: 0o700 });
  await chmod(targetDir, 0o700);
  for (const [name, eku] of [
    ["server", "serverAuth"],
    ["client", "clientAuth"],
  ] as const) {
    const keyPath = path.join(targetDir, `${name}.key`);
    const certPath = path.join(targetDir, `${name}.pem`);
    const res = await deps.execCmd(deps.opensslBin, [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "3650",
      "-subj",
      `/CN=mihomo-local-${name}`,
      "-addext",
      `subjectAltName=IP:${backendIp}`,
      "-addext",
      "basicConstraints=critical,CA:FALSE",
      "-addext",
      `extendedKeyUsage=${eku}`,
    ]);
    if (res.exitCode !== 0) {
      throw new Error(`生成 mTLS ${name} 证书失败（openssl exit ${res.exitCode}）。`);
    }
    await chmod(keyPath, 0o600);
    await chmod(certPath, 0o600);
  }
}

export async function ensureMtlsCertificates(
  configDir: string,
  deps: LocalIsolationDeps,
): Promise<{ created: boolean; certDir: string }> {
  const { certDir } = getLocalAccessPaths(configDir, deps);
  const status = await inspectMtlsCertificates(configDir, deps);
  if (status.ready) {
    await chmod(certDir, 0o700);
    for (const name of CERT_FILENAMES) {
      await chmod(path.join(certDir, name), 0o600);
    }
    return { created: false, certDir };
  }
  await generateCertPairInDir(certDir, deps);
  return { created: true, certDir };
}

export async function rotateMtlsCertificates(
  configDir: string,
  deps: LocalIsolationDeps,
): Promise<{ certDir: string }> {
  const { certDir } = getLocalAccessPaths(configDir, deps);
  await mkdir(certDir, { recursive: true, mode: 0o700 });
  await chmod(certDir, 0o700);
  const stageDir = path.join(certDir, `.rotate-${process.pid}-${randomBytes(4).toString("hex")}`);
  try {
    await generateCertPairInDir(stageDir, deps);
    for (const name of CERT_FILENAMES) {
      await rename(path.join(stageDir, name), path.join(certDir, name));
      await chmod(path.join(certDir, name), 0o600);
    }
    return { certDir };
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }
}

export async function ensureHelperScript(
  configDir: string,
  deps: LocalIsolationDeps,
): Promise<{ updated: boolean; helperPath: string }> {
  const { helperPath } = getLocalAccessPaths(configDir, deps);
  const expectedHash = sha256(MIHOMO_LOCAL_ACCESS_SCRIPT);
  let currentHash = "";
  let currentMode = 0;
  try {
    const existing = await readFile(helperPath, "utf8");
    currentHash = sha256(existing);
    currentMode = (await stat(helperPath)).mode & 0o777;
  } catch {
    // Missing helper script
  }
  if (currentHash === expectedHash) {
    if (currentMode !== 0o700) {
      await chmod(helperPath, 0o700);
    }
    return { updated: false, helperPath };
  }
  await writeFileAtomic(helperPath, MIHOMO_LOCAL_ACCESS_SCRIPT, 0o700);
  return { updated: true, helperPath };
}

export async function inspectLocalIsolationStatus(
  configDir: string,
  summary: ParsedConfigSummary | null,
  deps: LocalIsolationDeps,
): Promise<LocalIsolationStatus> {
  const expectedRoutes = deriveIsolatedRoutes(summary);
  const unisolatedListenerCount = summary
    ? summary.rawTopology.listeners.filter((l) => !l.tlsClientAuth).length
    : 0;
  const hasGlobalMixedPort = Boolean(summary?.general.mixedPort);
  const controllerSecretConfigured = Boolean(summary?.secret);

  if (deps.platform !== "linux") {
    return {
      supported: false,
      unsupportedReason: "本机按用户 UID 隔离依赖 Linux NETLINK_INET_DIAG，仅 Linux 主机可用。",
      platform: deps.platform,
      uid: deps.uid,
      systemdAvailable: false,
      serviceActive: false,
      serviceEnabled: false,
      helperInstalled: false,
      certsReady: false,
      certExpiresAt: null,
      controllerSecretConfigured,
      expectedRoutes: expectedRoutes.map(({ name, clientListen, backendListen, port }) => ({
        name,
        clientListen,
        backendListen,
        port,
      })),
      configuredRoutes: [],
      inSync: false,
      unisolatedListenerCount,
      hasGlobalMixedPort,
    };
  }

  const paths = getLocalAccessPaths(configDir, deps);
  const [helperInstalled, certInfo, unitText, activeRes, enabledRes, pyRes, sslRes] =
    await Promise.all([
      fileExists(paths.helperPath),
      inspectMtlsCertificates(configDir, deps),
      readFile(paths.unitPath, "utf8").catch(() => ""),
      deps.execCmd(deps.systemctlBin, ["--user", "is-active", LOCAL_ACCESS_SERVICE_NAME], 5000),
      deps.execCmd(deps.systemctlBin, ["--user", "is-enabled", LOCAL_ACCESS_SERVICE_NAME], 5000),
      deps.execCmd(deps.pythonBin, ["--version"], 5000),
      deps.execCmd(deps.opensslBin, ["version"], 5000),
    ]);

  const pythonOk = pyRes.exitCode === 0;
  const opensslOk = sslRes.exitCode === 0;
  const systemctlStderr = `${activeRes.stderr} ${enabledRes.stderr}`.toLowerCase();
  const systemdAvailable =
    !systemctlStderr.includes("command not found") &&
    !systemctlStderr.includes("enoent") &&
    !systemctlStderr.includes("failed to connect to bus") &&
    !systemctlStderr.includes("system has not been booted");

  const serviceActive = activeRes.exitCode === 0 && activeRes.stdout.trim() === "active";
  const serviceEnabled = enabledRes.exitCode === 0 && enabledRes.stdout.trim() === "enabled";
  const configuredRoutes = parseUnitRoutes(unitText);
  const expectedSpecs = expectedRoutes.map((r) => r.routeSpec).sort();
  const routesMatch =
    configuredRoutes.length === expectedSpecs.length &&
    configuredRoutes.every((spec, idx) => spec === expectedSpecs[idx]);

  const supported = pythonOk && opensslOk && systemdAvailable;
  let unsupportedReason: string | null = null;
  if (!pythonOk) unsupportedReason = "未检测到可用的 Python 3（/usr/bin/python3）。";
  else if (!opensslOk) unsupportedReason = "未检测到 openssl，无法自动签发 mTLS 证书。";
  else if (!systemdAvailable) unsupportedReason = "当前环境未启用 systemd --user，无法托管门禁服务。";

  const inSync =
    expectedRoutes.length === 0
      ? !serviceActive
      : supported && helperInstalled && certInfo.ready && serviceActive && routesMatch;

  return {
    supported,
    unsupportedReason,
    platform: deps.platform,
    uid: deps.uid,
    systemdAvailable,
    serviceActive,
    serviceEnabled,
    helperInstalled,
    certsReady: certInfo.ready,
    certExpiresAt: certInfo.expiresAt,
    controllerSecretConfigured,
    expectedRoutes: expectedRoutes.map(({ name, clientListen, backendListen, port }) => ({
      name,
      clientListen,
      backendListen,
      port,
    })),
    configuredRoutes,
    inSync,
    unisolatedListenerCount,
    hasGlobalMixedPort,
  };
}

export async function syncLocalAccessService(
  configDir: string,
  routes: ReadonlyArray<IsolatedRoute>,
  deps: LocalIsolationDeps,
  opts: { forceRestart?: boolean } = {},
): Promise<{ active: boolean; routeCount: number }> {
  if (deps.platform !== "linux") {
    throw new Error("本机 UID 隔离仅支持 Linux 主机。");
  }
  const paths = getLocalAccessPaths(configDir, deps);

  if (routes.length === 0) {
    await deps.execCmd(deps.systemctlBin, ["--user", "stop", LOCAL_ACCESS_SERVICE_NAME], 10000);
    await deps.execCmd(deps.systemctlBin, ["--user", "disable", LOCAL_ACCESS_SERVICE_NAME], 10000);
    return { active: false, routeCount: 0 };
  }

  const pyRes = await deps.execCmd(deps.pythonBin, ["--version"], 5000);
  if (pyRes.exitCode !== 0) {
    throw new Error("未找到可用的 Python 3，无法启动本机 UID 门禁。");
  }

  await ensureMtlsCertificates(configDir, deps);
  const { updated: helperUpdated } = await ensureHelperScript(configDir, deps);

  const unitContent = renderSystemdUnit({
    pythonBin: deps.pythonBin,
    helperPath: paths.helperPath,
    certDir: paths.certDir,
    routes,
  });

  const existingUnit = await readFile(paths.unitPath, "utf8").catch(() => "");
  const unitChanged = existingUnit !== unitContent;
  if (unitChanged) {
    await writeFileAtomic(paths.unitPath, unitContent, 0o600);
  }

  const activeBefore = await deps.execCmd(
    deps.systemctlBin,
    ["--user", "is-active", LOCAL_ACCESS_SERVICE_NAME],
    5000,
  );
  const wasActive = activeBefore.exitCode === 0 && activeBefore.stdout.trim() === "active";

  if (unitChanged || !wasActive || opts.forceRestart) {
    const reloadRes = await deps.execCmd(deps.systemctlBin, ["--user", "daemon-reload"], 10000);
    if (reloadRes.exitCode !== 0) {
      throw new Error(`systemd --user daemon-reload 失败：${reloadRes.stderr || reloadRes.stdout}`);
    }
    const enableRes = await deps.execCmd(
      deps.systemctlBin,
      ["--user", "enable", LOCAL_ACCESS_SERVICE_NAME],
      10000,
    );
    if (enableRes.exitCode !== 0) {
      throw new Error(`启用 ${LOCAL_ACCESS_SERVICE_NAME} 失败：${enableRes.stderr || enableRes.stdout}`);
    }
  }

  if (unitChanged || helperUpdated || !wasActive || opts.forceRestart) {
    const restartRes = await deps.execCmd(
      deps.systemctlBin,
      ["--user", "restart", LOCAL_ACCESS_SERVICE_NAME],
      15000,
    );
    if (restartRes.exitCode !== 0) {
      throw new Error(`重启 ${LOCAL_ACCESS_SERVICE_NAME} 失败：${restartRes.stderr || restartRes.stdout}`);
    }
  }

  for (const route of routes) {
    const reachable = await deps.verifyPortOpen(route.clientListen, route.port, 3000);
    if (!reachable) {
      throw new Error(
        `本机 UID 门禁启动后未监听 ${route.clientListen}:${route.port}，请检查 systemctl --user status ${LOCAL_ACCESS_SERVICE_NAME}。`,
      );
    }
  }

  return { active: true, routeCount: routes.length };
}

export async function stopLocalAccessService(deps: LocalIsolationDeps): Promise<void> {
  if (deps.platform !== "linux") return;
  await deps.execCmd(deps.systemctlBin, ["--user", "stop", LOCAL_ACCESS_SERVICE_NAME], 10000);
}
