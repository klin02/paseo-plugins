import contextlib
import argparse
import functools
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
from agy_token_stats import CACHE_VERSION, NANOSECONDS, parse_reset, summarize

HOUR = 3600 * NANOSECONDS


def varint(value):
    result = bytearray()
    while value >= 128:
        result.append((value & 127) | 128)
        value >>= 7
    result.append(value)
    return bytes(result)


def int_field(number, value):
    return varint(number << 3) + varint(value)


def bytes_field(number, value):
    if isinstance(value, str):
        value = value.encode()
    return varint((number << 3) | 2) + varint(len(value)) + value


def timestamp_field(field, timestamp):
    whole, fraction = divmod(timestamp, NANOSECONDS)
    return bytes_field(field, int_field(1, whole) + int_field(2, fraction))


def add_step(db, index, message_id, model, created, completed, provider, enum_id, *, tokens=(100, 20, 5, 40), display=None):
    gen_meta = int_field(3, enum_id)
    if model:
        gen_meta += bytes_field(19, model)
    if display:
        gen_meta += bytes_field(21, display)
    db.execute(
        "INSERT INTO gen_metadata VALUES (?, ?)",
        (index, bytes_field(1, gen_meta) + int_field(2, index)),
    )
    usage = b"".join(
        int_field(key, value)
        for key, value in enumerate((enum_id, *tokens, provider), 1)
        if value is not None
    )
    if tokens[1] == 20:
        # The aggregate output already includes thinking (field 9) and response (field 10).
        usage += int_field(9, 13) + int_field(10, 7)
    if message_id:
        usage += bytes_field(7, message_id)
    metadata = timestamp_field(1, created) + bytes_field(9, usage)
    if completed is not None:
        metadata += timestamp_field(8, completed)
    db.execute("INSERT INTO steps VALUES (?, ?)", (index, metadata))
    db.commit()


def open_conversation(path):
    db = sqlite3.connect(path)
    db.execute("PRAGMA journal_mode = WAL")
    db.execute("CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB)")
    db.execute("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)")
    return contextlib.closing(db)


class AgyTokenStatsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.cache = self.root / "cache.json"
        self.start = parse_reset("2026-12-08T16:00:00Z")
        self.now = self.start + HOUR
        self.weekly = self.start + 160 * HOUR
        self.add = functools.partial(add_step, provider=24, enum_id=100)

    def summarize(self):
        return summarize(self.root, self.cache, self.weekly, now_ns=self.now)

    def test_pricing_hint_is_unambiguous_and_preserves_response_id(self):
        with open_conversation(self.root / 'first.db') as db:
            self.add(db, 1, 'a', 'gemini-4-helium', self.now, None, display='Gemini Helium (XHigh)')
            self.add(db, 2, 'b', 'gemini-4-neon-r', self.now, None, display='Gemini 4 Neon (High)')
        result = self.summarize()
        self.assertEqual({r['model']: r['displayModel'] for r in result['models']},
                         {'gemini-4-helium': 'Gemini Helium', 'gemini-4-neon-r': 'Gemini 4 Neon'})
        self.assertEqual(self.summarize(), result)
        with open_conversation(self.root / 'other.db') as db:
            self.add(db, 1, 'c', 'gemini-4-neon-r', self.now, None, display='Gemini 4 Carbon')
        rows = {r['model']: r for r in self.summarize()['models']}
        self.assertNotIn('displayModel', rows['gemini-4-neon-r'])
        self.assertEqual(rows['gemini-4-neon-r']['daily']['calls'], 2)

    def test_reconciles_models_and_deduplicates_between_databases(self):
        before_daily = self.start - 1
        with open_conversation(self.root / "first.db") as db:
            self.add(db, 1, "copied-step", "gemini-4-neon", before_daily, self.start)
            self.add(db, 2, "weekly-step", "gemini-4-neon", before_daily, before_daily)
            self.add(db, 3, "non-gemini-step", "claude-sonnet", self.start, self.start, provider=26, enum_id=200)
            self.add(db, 4, "unknown-step", "", self.start, self.start, provider=1, enum_id=0)
            before_weekly = self.start - 8 * HOUR - 1
            self.add(db, 5, "historical-step", "gemini-4-neon", before_weekly, before_weekly)
            self.add(db, 6, "historical-unknown", "", before_weekly, before_weekly, provider=1, enum_id=0)
            self.add(db, 7, "unknown-gemini-step", "", self.start, self.start, provider=24, enum_id=0)
        with open_conversation(self.root / "second.db") as db:
            self.add(db, 1, "copied-step", "", before_daily, self.start)
            self.add(db, 2, "carbon-step", "gemini-4-carbon", self.now, None, enum_id=300)
            self.add(db, 3, "future-step", "gemini-4-carbon", self.now, self.now + 1, enum_id=300)
        (self.root / "broken.db").write_bytes(b"not a database")

        result = self.summarize()
        self.assertEqual(result["daily"], {
            "calls": 2, "tokens": 330, "inputTokens": 200, "outputTokens": 40,
            "cacheReadTokens": 80, "cacheWriteTokens": 10,
        })
        self.assertEqual(result["weekly"], {
            "calls": 3, "tokens": 495, "inputTokens": 300, "outputTokens": 60,
            "cacheReadTokens": 120, "cacheWriteTokens": 15,
        })
        self.assertEqual(result["skippedDbs"], 1)
        self.assertEqual(result["unclassifiedCalls"], 2)
        self.assertEqual(set(row["model"] for row in result["models"]), {"gemini-4-neon", "gemini-4-carbon"})
        cache_text = self.cache.read_text()
        self.assertNotIn("copied-step", cache_text)
        self.assertNotIn("first.db", cache_text)
        self.assertEqual(json.loads(cache_text)["version"], CACHE_VERSION)
        self.assertEqual(self.summarize(), result)

    def test_distinguishes_cache_only_calls_and_rebuilds_totals_only_cache(self):
        with open_conversation(self.root / "active.db") as db:
            self.add(db, 1, "hit", "gemini-4-neon", self.start, self.start, tokens=(None, None, None, 13))
            self.add(db, 2, "store", "gemini-4-neon", self.start, self.start, tokens=(None, None, 29, None))
            self.add(db, 3, "empty", "gemini-4-neon", self.start, self.start, tokens=(None, None, None, None))
        expected = {
            "calls": 2, "tokens": 42, "inputTokens": 0, "outputTokens": 0,
            "cacheReadTokens": 13, "cacheWriteTokens": 29,
        }
        result = self.summarize()
        self.assertEqual(result["daily"], expected)
        self.assertEqual(result["models"], [{"model": "gemini-4-neon", "daily": expected, "weekly": expected}])

        old_cache = json.loads(self.cache.read_text())
        old_cache["version"] = 2
        for _, records, _ in old_cache["dbs"].values():
            for record in records:
                record[4] = sum(record[4])
        self.cache.write_text(json.dumps(old_cache))
        self.assertEqual(self.summarize(), result)
        self.assertEqual(json.loads(self.cache.read_text())["version"], CACHE_VERSION)

    def test_invalidates_cache_when_live_database_wal_changes(self):
        with open_conversation(self.root / "active.db") as db:
            self.add(db, 1, "one", "gemini-4-neon", self.start, self.start)
            self.assertEqual(self.summarize()["weekly"]["calls"], 1)
            self.add(db, 2, "two", "gemini-4-neon", self.start, self.start)
            self.assertEqual(self.summarize()["weekly"]["calls"], 2)

    def test_weekly_reset_instant_expires_old_window_and_starts_next(self):
        with open_conversation(self.root / "active.db") as db:
            self.add(db, 1, "before", "gemini-4-neon", self.weekly - 1, self.weekly - 1)
            self.add(db, 2, "after", "gemini-4-neon", self.weekly, self.weekly)
        previous = summarize(self.root, self.cache, self.weekly, now_ns=self.weekly - 1)
        expired = summarize(self.root, self.cache, self.weekly, now_ns=self.weekly)
        rollover = summarize(self.root, self.cache, self.weekly + 168 * HOUR, now_ns=self.weekly)
        self.assertEqual(previous["weekly"]["calls"], 1)
        self.assertIsNone(expired["weekly"])
        self.assertEqual(rollover["weekly"]["calls"], 1)

    def test_future_weekly_boundary_is_unavailable_while_daily_is_zero(self):
        result = summarize(self.root, self.cache, weekly_reset=self.now + 168 * HOUR + 1, now_ns=self.now)
        self.assertEqual(result["daily"]["calls"], 0)
        self.assertIsNone(result["weekly"])
        self.assertEqual(result["models"], [])

    def test_beijing_midnight_rollover_does_not_require_weekly_reset(self):
        with open_conversation(self.root / "active.db") as db:
            self.add(db, 1, "previous", "gemini-4-neon", self.start - 1, self.start - 1, tokens=(31, 0, 0, 0))
            self.add(db, 2, "midnight", "gemini-4-neon", self.start - 1, self.start, tokens=(43, 0, 0, 0))
            self.add(db, 3, "after", "gemini-4-neon", self.start + 1, self.start + 1, tokens=(59, 0, 0, 0))
        previous = summarize(self.root, self.cache, now_ns=self.start - 1)
        current = summarize(self.root, self.cache, now_ns=self.start)
        after = summarize(self.root, self.cache, now_ns=self.start + 1)
        self.assertEqual(previous["daily"]["tokens"], 31)
        self.assertEqual(previous["dailyReset"], "2026-12-08T16:00:00Z")
        self.assertEqual(current["daily"]["tokens"], 43)
        self.assertEqual(current["dailyReset"], "2026-12-09T16:00:00Z")
        self.assertEqual(after["daily"]["tokens"], 102)
        for result in (previous, current, after):
            self.assertIsNone(result["weekly"])
            self.assertIsNone(result["models"][0]["weekly"])

    def test_rejects_non_utc_and_invalid_reset_times(self):
        for value in ("2026-12-09T08:00:00+08:00", "2026-12-09", "2026-02-29T00:00:00Z"):
            with self.assertRaises(argparse.ArgumentTypeError):
                parse_reset(value)

    def test_missing_source_is_not_a_zero_usage_snapshot(self):
        with self.assertRaises(FileNotFoundError):
            summarize(self.root / "missing", self.cache, now_ns=self.now)


if __name__ == "__main__":
    unittest.main()
