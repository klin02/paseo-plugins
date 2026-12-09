"""Read quota through the official CLI's /usage panel without sending a prompt."""
import datetime
import errno
import fcntl
import json
import os
import pty
import re
import select
import signal
import struct
import sys
import tempfile
import termios
import time

ANSI = re.compile(r"\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[=>])")
GROUP = re.compile(r"(?m)^\s*(GEMINI MODELS|CLAUDE AND GPT MODELS|GEMINI 4 ARGON)\s*$")
WINDOW = re.compile(r"(?m)^\s*((?:Gemini 4 Argon )?Weekly Limit(?: Remaining)?|Five Hour Limit Remaining)\s*$")
GROUPS = {
    "GEMINI MODELS": ("gemini", "Gemini", "Gem"),
    "CLAUDE AND GPT MODELS": ("claude_gpt", "Claude / GPT", "C/G"),
    "GEMINI 4 ARGON": ("argon", "Gemini 4 Argon", "Argon"),
}


class QuotaError(Exception):
    pass


def reset_at(text, observed):
    match = re.search(r"Refreshes in ([^\n]+)", text)
    if not match:
        return None
    duration = match.group(1).strip()
    if not re.fullmatch(r"(?:\d+(?:\.\d+)?[wdhms]\s*)+", duration):
        return None
    units = {"w": 604800, "d": 86400, "h": 3600, "m": 60, "s": 1}
    seconds = sum(float(n) * units[u] for n, u in re.findall(r"(\d+(?:\.\d+)?)([wdhms])", duration))
    return (observed + datetime.timedelta(seconds=seconds)).isoformat().replace("+00:00", "Z")


def parse_quota(raw, observed=None):
    text = ANSI.sub("", raw).replace("\r", "\n")
    observed = observed or datetime.datetime.now(datetime.timezone.utc)
    account = re.search(r"Account:\s*([^\s]+@[^\s]+)", text)
    if not account:
        raise QuotaError("Antigravity did not report the signed-in account")
    plan = re.search(r"\((Google AI (?:Pro|Ultra|Plus)|Antigravity Starter Quota)\)", text)
    windows = []
    groups = list(GROUP.finditer(text))
    for i, group in enumerate(groups):
        group_id, label, short = GROUPS[group.group(1)]
        block = text[group.end():groups[i + 1].start() if i + 1 < len(groups) else len(text)]
        limits = list(WINDOW.finditer(block))
        expected = (1,) if group_id == "argon" else (1, 2)
        if len(limits) not in expected or not any("Weekly" in limit.group(1) for limit in limits):
            raise QuotaError("Antigravity reported an incomplete quota group")
        for j, limit in enumerate(limits):
            body = block[limit.end():limits[j + 1].start() if j + 1 < len(limits) else len(block)]
            value = re.search(r"(?<![\d.])(-?\d+(?:\.\d+)?)%", body)
            if not value or not 0 <= float(value.group(1)) <= 100:
                raise QuotaError("Antigravity reported an incomplete or invalid quota percentage")
            weekly = "Weekly" in limit.group(1)
            suffix = "weekly" if weekly else "five_hour"
            windows.append({
                "id": f"{group_id}_{suffix}",
                "label": f"{label} · {'Weekly' if weekly else '5 hours'}",
                "shortLabel": f"{short} {'wk' if weekly else '5h'}",
                "remainingPct": float(value.group(1)),
                "resetsAt": reset_at(body, observed),
                "summary": True,
            })
    ids = [window["id"] for window in windows]
    required = {"gemini_weekly"}
    if (not required.issubset(ids) or len(ids) != len(set(ids)) or
            text.rfind("Scroll") < groups[-1].end()):
        raise QuotaError("Antigravity quota panel is incomplete or its format has changed")
    return {"account": account.group(1), "plan": plan.group(1) if plan else None, "windows": windows}


def read_quota(command, timeout=15):
    # A fresh private directory prevents reading project instructions. Trust is session-only.
    with tempfile.TemporaryDirectory(prefix="paseo-antigravity-quota-") as cwd:
        pid, master = pty.fork()
        if pid == 0:
            try:
                os.chdir(cwd)
                # A quota refresh must not initiate a CLI self-update.
                env = {**os.environ, "TERM": "xterm-256color", "NO_COLOR": "1",
                       "AGY_CLI_DISABLE_AUTO_UPDATE": "true"}
                args = command + ["--mode", "plan", "--log-file", os.devnull,
                                  "--settings", json.dumps({"trustedWorkspaces": [cwd]})]
                os.execvpe(args[0], args, env)
            except Exception:
                os._exit(127)
        raw = b""
        sent = False
        parse_error = None
        deadline = time.monotonic() + timeout
        previous = {}

        def cancelled(_signum, _frame):
            raise QuotaError("Antigravity quota read cancelled")

        for sig in (signal.SIGTERM, signal.SIGINT):
            previous[sig] = signal.signal(sig, cancelled)
        try:
            fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 100, 240, 0, 0))
            while time.monotonic() < deadline:
                if not select.select([master], [], [], min(0.2, max(0, deadline - time.monotonic())))[0]:
                    continue
                try:
                    chunk = os.read(master, 65536)
                except OSError as exc:
                    if exc.errno == errno.EIO:
                        raise QuotaError("Antigravity exited before reporting quota") from None
                    raise
                if not chunk:
                    raise QuotaError("Antigravity closed before reporting quota")
                raw += chunk
                if len(raw) > 1024 * 1024:
                    raise QuotaError("Antigravity quota output exceeded the read limit")
                text = ANSI.sub("", raw.decode("utf-8", errors="replace"))
                if "Select login method:" in text or "authorization code..." in text:
                    raise QuotaError("Sign in with `agy` on this host before reading Antigravity quota")
                failure = re.search(r"Eligibility check failed: ([^\r\n]+)", text)
                if failure:
                    reason = failure.group(1).lower()
                    if any(word in reason for word in ["eof", "timeout", "timed out", "connection", "dial tcp"]):
                        raise QuotaError("Cannot reach Antigravity; check proxy connectivity and refresh")
                    if "verify your account" in reason:
                        raise QuotaError("Complete Google account verification in `agy` before reading quota")
                    raise QuotaError("Antigravity account eligibility check failed; open `agy` for details")
                if not sent and "? for shortcuts" in text:
                    os.write(master, b"/usage\r")
                    sent = True
                if sent and "GEMINI MODELS" in text and text.rfind("Scroll") > text.rfind("GEMINI MODELS"):
                    try:
                        return parse_quota(raw.decode("utf-8", errors="replace"))
                    except QuotaError as exc:
                        # The loading panel and a partially drawn frame are not complete snapshots.
                        parse_error = exc
                        continue
            if parse_error is not None:
                raise QuotaError(f"Cannot parse Antigravity quota panel: {parse_error}")
            raise QuotaError("Antigravity quota read timed out; check CLI sign-in, proxy connectivity, and CLI output compatibility")
        finally:
            for sig, handler in previous.items():
                signal.signal(sig, handler)
            # The CLI owns a new process group; clean up only this probe, including descendants.
            try:
                os.killpg(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            end = time.monotonic() + 0.3
            reaped = False
            while time.monotonic() < end:
                if not reaped:
                    reaped = os.waitpid(pid, os.WNOHANG)[0] == pid
                time.sleep(0.02)
            try:
                os.killpg(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            if not reaped:
                os.waitpid(pid, 0)
            os.close(master)


if __name__ == "__main__":
    try:
        print(json.dumps(read_quota(sys.argv[1:] or ["agy"])))
    except (QuotaError, OSError) as exc:
        print(json.dumps({"error": str(exc)}))
        sys.exit(1)
