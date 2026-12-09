import datetime
import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("reader", ROOT / "server/read_quota.py")
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)
FIXTURE = (ROOT / "tests/fixtures/quota.txt").read_text()
NOW = datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc)


class ParserTest(unittest.TestCase):
    def test_shared_groups_and_separate_argon(self):
        data = reader.parse_quota(FIXTURE, NOW)
        self.assertEqual(data["account"], "account@example.invalid")
        self.assertEqual(data["plan"], "Google AI Pro")
        windows = {w["id"]: w for w in data["windows"]}
        self.assertEqual(len(windows), 5)
        self.assertEqual(windows["gemini_five_hour"]["remainingPct"], 98.97)
        self.assertEqual(windows["gemini_weekly"]["resetsAt"], "2026-01-07T23:52:00Z")
        self.assertEqual(windows["gemini_five_hour"]["resetsAt"], "2026-01-01T04:52:00Z")
        self.assertIsNone(windows["argon_weekly"]["resetsAt"])
        self.assertNotIn("argon_five_hour", windows)

    def test_real_cli_153_terminal_capture(self):
        data = json.loads((ROOT / "tests/fixtures/cli-1.5.3.json").read_text())
        self.assertEqual(data["version"], "1.5.3")
        result = reader.parse_quota(data["terminal"], NOW)
        self.assertEqual(result["account"], "account@example.invalid")
        self.assertEqual(len(result["windows"]), 5)

    def test_real_cli_156_weekly_only_terminal_capture(self):
        data = json.loads((ROOT / "tests/fixtures/cli-1.5.6.json").read_text())
        self.assertEqual(data["version"], "1.5.6")
        result = reader.parse_quota(data["terminal"], NOW)
        self.assertEqual(result["plan"], "Antigravity Starter Quota")
        self.assertEqual([w["id"] for w in result["windows"]], ["gemini_weekly", "claude_gpt_weekly"])
        self.assertTrue(all(w["remainingPct"] == 100 for w in result["windows"]))
        self.assertTrue(all(w["resetsAt"] is None for w in result["windows"]))

    def test_five_hour_only_group_is_rejected(self):
        text = FIXTURE.replace("Weekly Limit Remaining", "Five Hour Limit Remaining")
        with self.assertRaises(reader.QuotaError):
            reader.parse_quota(text, NOW)

    def test_terminal_sequences_do_not_change_values(self):
        ansi = "\x1b]11;?\x07\x1b[?25l\x1b[H\x1b[2J" + FIXTURE.replace("99.67%", "\x1b[2m99.67%\x1b[m")
        self.assertEqual(reader.parse_quota(ansi, NOW), reader.parse_quota(FIXTURE, NOW))

    def test_argon_is_optional(self):
        text = FIXTURE.split("GEMINI 4 ARGON")[0] + "\nScroll Close\n"
        self.assertEqual(len(reader.parse_quota(text, NOW)["windows"]), 4)

    def test_unavailable_claude_group_is_not_invented(self):
        text = FIXTURE.split("CLAUDE AND GPT MODELS")[0] + "\nScroll Close\n"
        self.assertEqual(len(reader.parse_quota(text, NOW)["windows"]), 2)

    def test_bad_or_incomplete_percentages_are_rejected(self):
        for value in ["101%", "-1%", "NaN%", "loading"]:
            with self.subTest(value=value), self.assertRaises(reader.QuotaError):
                reader.parse_quota(FIXTURE.replace("99.67%", value), NOW)

    def test_incomplete_and_duplicate_groups_are_rejected(self):
        for text in [FIXTURE.split("CLAUDE AND GPT MODELS")[0], FIXTURE + FIXTURE, "Loading quota summary"]:
            with self.subTest(text=text[:30]), self.assertRaises(reader.QuotaError):
                reader.parse_quota(text, NOW)

    def test_no_reset_is_invented(self):
        data = reader.parse_quota(FIXTURE.replace("Refreshes in 4h 52m", "Refreshes soon"), NOW)
        self.assertIsNone(next(w for w in data["windows"] if w["id"] == "gemini_five_hour")["resetsAt"])


class ProcessTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.pidfile = self.root / "pid"

    def tearDown(self):
        self.directory.cleanup()

    def cli(self, body):
        p = self.root / "fake_cli.py"
        p.write_text("import os,sys,time,json,signal\nfrom pathlib import Path\n" +
                     f"Path({str(self.pidfile)!r}).write_text(str(os.getpid()))\n" + body)
        return [sys.executable, str(p)]

    def assert_stopped(self):
        pid = int(self.pidfile.read_text())
        with self.assertRaises(ProcessLookupError):
            os.kill(pid, 0)

    def test_loading_panel_is_not_returned_and_only_usage_is_sent(self):
        command = self.cli(
            "settings=json.loads(sys.argv[sys.argv.index('--settings')+1])\n"
            "assert settings['trustedWorkspaces']==[os.getcwd()]\n"
            "assert os.environ['AGY_CLI_DISABLE_AUTO_UPDATE']=='true'\n"
            "print('? for shortcuts',flush=True)\n"
            "assert input()=='/usage'\n"
            "print('Models & Quota\\nAccount: account@example.invalid\\nLoading quota summary\\nScroll Close',flush=True)\n"
            "time.sleep(0.05)\n" + f"print({FIXTURE!r},flush=True)\n" + "time.sleep(60)\n"
        )
        data = reader.read_quota(command, timeout=3)
        self.assertEqual(len(data["windows"]), 5)
        self.assert_stopped()

    def test_weekly_only_cli_returns_quota_instead_of_timing_out(self):
        capture = json.loads((ROOT / "tests/fixtures/cli-1.5.6.json").read_text())["terminal"]
        command = self.cli(
            "print('? for shortcuts',flush=True)\n"
            "assert input()=='/usage'\n" + f"print({capture!r},flush=True)\n" + "time.sleep(60)\n"
        )
        data = reader.read_quota(command, timeout=3)
        self.assertEqual(len(data["windows"]), 2)
        self.assertEqual(data["plan"], "Antigravity Starter Quota")
        self.assert_stopped()

    def test_incompatible_panel_reports_parsing_failure(self):
        command = self.cli(
            "print('? for shortcuts',flush=True)\n"
            "assert input()=='/usage'\n" + f"print({FIXTURE.replace('99.67%', 'invalid')!r},flush=True)\n" + "time.sleep(60)\n"
        )
        with self.assertRaisesRegex(reader.QuotaError, "Cannot parse Antigravity quota panel"):
            reader.read_quota(command, timeout=3)
        self.assert_stopped()

    def test_auth_failure_does_not_start_login(self):
        with self.assertRaisesRegex(reader.QuotaError, "Sign in"):
            reader.read_quota(self.cli("print('Select login method:',flush=True)\ntime.sleep(60)\n"), timeout=2)
        self.assert_stopped()

    def test_network_eligibility_error_is_not_reported_as_account_verification(self):
        with self.assertRaisesRegex(reader.QuotaError, "proxy connectivity"):
            reader.read_quota(self.cli("print('Eligibility check failed: Post https://example.invalid: EOF',flush=True)\ntime.sleep(60)\n"), timeout=2)
        self.assert_stopped()

    def test_timeout_kills_a_cli_ignoring_term(self):
        command = self.cli("signal.signal(signal.SIGTERM,signal.SIG_IGN)\ntime.sleep(60)\n")
        with self.assertRaisesRegex(reader.QuotaError, "timed out"):
            reader.read_quota(command, timeout=0.15)
        self.assert_stopped()

    def test_cancelling_the_reader_cleans_up_its_cli(self):
        command = self.cli("time.sleep(60)\n")
        proc = subprocess.Popen([sys.executable, str(ROOT / 'server/read_quota.py'), *command], stdout=subprocess.PIPE, text=True)
        try:
            end = time.monotonic() + 3
            while not self.pidfile.exists() and time.monotonic() < end:
                time.sleep(0.02)
            self.assertTrue(self.pidfile.exists())
            proc.send_signal(signal.SIGTERM)
            output, _ = proc.communicate(timeout=3)
            self.assertIn('cancelled', json.loads(output)['error'])
            self.assert_stopped()
        finally:
            if proc.poll() is None:
                proc.kill(); proc.wait()


if __name__ == "__main__":
    unittest.main()
