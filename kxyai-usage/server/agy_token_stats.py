#!/usr/bin/env python3
"""Summarize persisted agy step usage using the uploaded agy_token_stats.py accounting."""

import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile
import time

NON_GEMINI_APIS = {26, 31, 32}
CACHE_VERSION = 4
NANOSECONDS = 1_000_000_000
HOUR_NS = 3600 * NANOSECONDS
DAY_NS = 24 * HOUR_NS
BEIJING_OFFSET_NS = 8 * HOUR_NS
TOKEN_FIELDS = {
    2: "inputTokens",
    3: "outputTokens",
    4: "cacheWriteTokens",
    5: "cacheReadTokens",
}


# The SQLite rows store protobuf messages. These are the usage fields observed by the
# original script in steps.metadata and gen_metadata.data.
def read_varint(data, offset):
    result = 0
    for shift in range(0, 70, 7):
        if offset >= len(data):
            break
        byte = data[offset]
        offset += 1
        result |= (byte & 127) << shift
        if byte < 128:
            return result, offset
    raise ValueError("invalid protobuf varint")


def fields(blob):
    data = memoryview(blob)
    offset = 0
    while offset < len(data):
        tag, offset = read_varint(data, offset)
        number, wire_type = divmod(tag, 8)
        if number == 0:
            raise ValueError("invalid protobuf field")
        if wire_type == 0:
            value, offset = read_varint(data, offset)
        else:
            if wire_type == 2:
                size, offset = read_varint(data, offset)
            elif wire_type == 1:
                size = 8
            elif wire_type == 5:
                size = 4
            else:
                raise ValueError("unknown protobuf wire type")
            end = offset + size
            if end > len(data):
                raise ValueError("truncated protobuf field")
            value = data[offset:end]
            offset = end
        yield number, wire_type, value


def packed_ints(data):
    offset = 0
    while offset < len(data):
        value, offset = read_varint(data, offset)
        yield value


def decode_text(value):
    return bytes(value).decode("utf-8", "replace")


def timestamp(blob):
    values = {field: value for field, wire, value in fields(blob) if wire == 0}
    seconds, nanos = values.get(1, 0), values.get(2, 0)
    return seconds * NANOSECONDS + nanos


def model_metadata(blob):
    steps = []
    enum_id = 0
    display = response = ""
    non_gemini = False
    for field, wire, value in fields(blob):
        if (field, wire) == (2, 0):
            steps.append(value)
        elif (field, wire) == (2, 2):
            steps.extend(packed_ints(value))
        elif (field, wire) == (1, 2):
            for key, kind, data in fields(value):
                if (key, kind) == (3, 0):
                    enum_id = data
                elif (key, kind) == (21, 2):
                    display = decode_text(data).strip()
                elif (key, kind) == (19, 2):
                    response = decode_text(data).strip()
                elif (key, kind) == (20, 2):
                    pair = {f: decode_text(v) for f, w, v in fields(data) if f in (1, 2) and w == 2}
                    non_gemini |= pair.get(1) == "used_non_gemini_model" and pair.get(2) == "true"
    display_model = re.sub(r"\s+\([^)]*\)$", "", display).strip() if re.match(r"gemini\s", display, re.I) else None
    if non_gemini or re.search(r"(?:^|[/ :])(?:claude|gpt|o[134])(?:[- ]|$)", response or display, re.I):
        model = ""
    else:
        gemini_id = re.search(r"(?:^|[/ :])(gemini-[a-z0-9][a-z0-9.-]*)(?:$|[/ :])", response, re.I)
        model = gemini_id.group(1).lower() if gemini_id else display_model
    return steps, enum_id, model, display_model


def step_usage(blob):
    times = {}
    usage = {}
    ids = {}
    generation_model = 0
    for field, wire, value in fields(blob):
        if field in (1, 6, 7, 8) and wire == 2:
            times[field] = timestamp(value)
        elif (field, wire) == (11, 0):
            generation_model = value
        elif (field, wire) == (9, 2):
            for key, kind, data in fields(value):
                if key in (1, 2, 3, 4, 5, 6) and kind == 0:
                    usage[key] = data
                elif key in (7, 11) and kind == 2 and data:
                    ids[key] = data
    tokens = tuple(usage.get(key, 0) for key in TOKEN_FIELDS)
    if not any(tokens):
        return None
    message_id = ids.get(7) or ids.get(11)
    return (
        hashlib.sha256(message_id).hexdigest() if message_id else "",
        times.get(8) or times.get(7) or times.get(6) or times.get(1),
        usage.get(1) or generation_model,
        usage.get(6, 0),
        tokens,
    )


def scan_db(path):
    step_models = {}
    enum_models = defaultdict(set)
    records = []
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.25)) as db:
        db.execute("BEGIN")
        for (blob,) in db.execute("SELECT data FROM gen_metadata ORDER BY idx"):
            if not blob:
                continue
            steps, enum_id, model, display = model_metadata(blob)
            for step in steps:
                step_models[step] = (enum_id, model, display)
            if enum_id and model is not None:
                enum_models[enum_id].add(model)

        for step, blob in db.execute("SELECT idx, metadata FROM steps ORDER BY idx"):
            if not blob:
                continue
            usage = step_usage(blob)
            if usage is None:
                continue
            message_id, timestamp_ns, enum_id, provider, tokens = usage
            metadata_enum, model, display = step_models.get(step, (0, None, None))
            # A usage record can name a different model from the enclosing generation.
            if enum_id and metadata_enum and enum_id != metadata_enum:
                model = display = None
            records.append((message_id, timestamp_ns, enum_id or metadata_enum, provider, tokens, model, display))

    return records, {key: sorted(models) for key, models in enum_models.items()}


def fingerprint(path):
    parts = []
    for entry in (path, path.with_name(path.name + "-wal")):
        try:
            stat = entry.stat()
        except FileNotFoundError:
            parts.append(None)
        else:
            # A read-only SQLite connection can create an empty WAL for coordination.
            if entry != path and stat.st_size == 0:
                parts.append(None)
            else:
                parts.append([stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns])
    return parts


def scan_or_restore(path, cache):
    key = hashlib.sha256(path.name.encode()).hexdigest()
    try:
        before = fingerprint(path)
        cached = cache.get(key)
        if isinstance(cached, list) and len(cached) == 3 and cached[0] == before:
            return key, cached, cached

        usage, models = scan_db(path)
        entry = [before, usage, models]
        return key, entry, entry if before == fingerprint(path) else None
    except (OSError, TypeError, ValueError, sqlite3.Error):
        return key, None, None


def load_cache(path, directory):
    if path is None:
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if data["version"] == CACHE_VERSION and data["source"] == str(directory):
            if isinstance(data["dbs"], dict):
                return data["dbs"]
    except (OSError, ValueError, TypeError, KeyError):
        pass
    return {}


def save_cache(path, directory, entries):
    if path is None:
        return
    temp_path = None
    try:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, encoding="utf-8", delete=False) as handle:
            temp_path = Path(handle.name)
            json.dump(
                {"version": CACHE_VERSION, "source": str(directory), "dbs": entries},
                handle,
                ensure_ascii=False,
                separators=(",", ":"),
            )
        temp_path.replace(path)
        temp_path = None
    except OSError:
        pass
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)


def tally():
    return {"calls": 0, "tokens": 0, **dict.fromkeys(TOKEN_FIELDS.values(), 0)}


def count(summary, tokens):
    summary["calls"] += 1
    summary["tokens"] += sum(tokens)
    for field, value in zip(TOKEN_FIELDS.values(), tokens):
        summary[field] += value


def parse_reset(value):
    match = re.fullmatch(
        r"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(?:Z|\+00:00)",
        value,
    )
    if match:
        whole, fraction = match.groups()
        try:
            seconds = int(datetime.fromisoformat(whole).replace(tzinfo=timezone.utc).timestamp())
            return seconds * NANOSECONDS + int((fraction or "").ljust(9, "0"))
        except ValueError:
            pass
    raise argparse.ArgumentTypeError("expected an ISO 8601 UTC reset time")


def active_week_start(reset_ns, now_ns):
    if reset_ns is None:
        return None
    start = reset_ns - 7 * DAY_NS
    return start if start <= now_ns < reset_ns else None


def summarize(directory, cache_path, weekly_reset=None, *, now_ns=None):
    now_ns = time.time_ns() if now_ns is None else now_ns
    daily_start = ((now_ns + BEIJING_OFFSET_NS) // DAY_NS) * DAY_NS - BEIJING_OFFSET_NS
    next_midnight = (daily_start + DAY_NS) // NANOSECONDS
    weekly_start = active_week_start(weekly_reset, now_ns)
    active_windows = {"daily": daily_start}
    if weekly_start is not None:
        active_windows["weekly"] = weekly_start

    def empty_totals():
        return {"daily": tally(), "weekly": tally() if weekly_start is not None else None}

    result = {
        **empty_totals(),
        "dailyReset": datetime.fromtimestamp(next_midnight, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "models": [],
        "skippedDbs": 0,
        "unclassifiedCalls": 0,
    }
    directory = directory.resolve()
    paths = sorted(path for path in directory.iterdir() if path.suffix == ".db")
    cache = load_cache(cache_path, directory)
    entries = {}
    enum_models = defaultdict(set)
    records = []

    # Overlap filesystem metadata lookups on network-mounted home directories.
    with ThreadPoolExecutor(max_workers=8) as executor:
        for key, scanned, cacheable in executor.map(lambda path: scan_or_restore(path, cache), paths):
            if scanned is None:
                result["skippedDbs"] += 1
                continue
            if cacheable is not None:
                entries[key] = cacheable
            _, usage, models = scanned
            for enum_id, aliases in models.items():
                enum_models[int(enum_id)].update(aliases)
            records.extend(usage)

    if entries != cache:
        save_cache(cache_path, directory, entries)

    models = {}
    display_names = defaultdict(set)
    seen = set()
    # When a copied step has missing model information, prefer the annotated copy.
    records.sort(key=lambda row: (not row[1], row[5] is None))
    for message_id, timestamp_ns, enum_id, provider, tokens, model, display in records:
        if message_id and message_id in seen:
            continue
        if message_id:
            seen.add(message_id)
        if timestamp_ns is None or timestamp_ns > now_ns:
            continue
        periods = [period for period, start in active_windows.items() if start <= timestamp_ns]
        if not periods:
            continue
        aliases = enum_models.get(enum_id)
        if model is None and aliases and len(aliases) == 1:
            model = next(iter(aliases))
        if model == "" or provider in NON_GEMINI_APIS:
            continue
        if model is None:
            result["unclassifiedCalls"] += 1
            continue

        if model not in models:
            models[model] = {"model": model, **empty_totals()}
        if display:
            display_names[model].add(display)
        for period in periods:
            count(models[model][period], tokens)
            count(result[period], tokens)

    for model, names in display_names.items():
        if len(names) == 1:
            models[model]["displayModel"] = next(iter(names))
    result["models"] = sorted(
        models.values(),
        key=lambda row: (-row["daily"]["tokens"], -(row["weekly"] or tally())["tokens"], row["model"]),
    )
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path)
    parser.add_argument("--conversations", type=Path, default=Path.home() / ".gemini/antigravity-cli/conversations")
    parser.add_argument("--weekly-reset", type=parse_reset)
    arguments = parser.parse_args()
    try:
        stats = summarize(
            arguments.conversations,
            arguments.cache,
            weekly_reset=arguments.weekly_reset,
        )
    except OSError as error:
        parser.exit(1, f"agy conversation directory is unavailable ({error.strerror})\n")
    print(json.dumps(stats, ensure_ascii=False))


if __name__ == "__main__":
    main()
