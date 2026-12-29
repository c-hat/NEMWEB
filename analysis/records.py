"""Build optional as-of reference summaries, never raw chart series."""
from __future__ import annotations

import argparse
import json
import math
import os
from bisect import bisect_left
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from .benchmarks import BENCHMARKS, DISPUTED
from .registry import ANALYSIS_DEFINITIONS, REGIONS, normalized_day_from_compat

DEFINITION = ANALYSIS_DEFINITIONS["forecast-records"]
MIN_DAYS = DEFINITION.parameters["minDays"]
# Low, high, rooftop high, minimum demand margin in MW. See docs/DATA_CONTRACTS.md.
LEVELS = {
    "NEM": (10000, 33000, 18000, 150), "NSW1": (3000, 13000, 6500, 50),
    "VIC1": (1500, 10000, 4300, 50), "QLD1": (3000, 10000, 5500, 50),
    "SA1": (0, 3000, 2100, 25), "TAS1": (700, 1600, 310, 15),
}
AEST = timezone(timedelta(hours=10))
DAY = timedelta(days=1)


def season(d: date) -> str:
    return ("Summer", "Autumn", "Winter", "Spring")[(d.month % 12) // 3]


def year_start(d: date) -> date:
    return d.replace(year=d.year - 1, day=28 if (d.month, d.day) == (2, 29) else d.day)


def extremes(values):
    """Ramp magnitudes use contiguous native observations, including endpoints."""
    valid = [x for x in values if x is not None]
    if not valid:
        return {}
    result = {"low": min(valid), "high": max(valid)}
    for hours in (1, 3):
        n = hours * 2
        changes = [v - values[i - n] for i, v in enumerate(values)
                   if i >= n and None not in values[i - n:i + 1]]
        if changes:
            result[f"up{hours}"] = round(max(0, max(changes)), 4)
            result[f"down{hours}"] = round(max(0, -min(changes)), 4)
    return result


def longest(values, mw, below):
    best = run = 0
    for v in values:
        run = run + 1 if v is not None and (v < mw if below else v > mw) else 0
        best = max(best, run)
    return best


def observations(day, metric):
    """Validate each region's grid before constructing coincident NEM intervals."""
    start = datetime.fromisoformat(day["tradingDate"]).replace(tzinfo=AEST)
    grid = [start + timedelta(minutes=30 * i) for i in range(1, 49)]
    # The compatibility adapter expects both measures for each region.
    # A missing region must only suppress itself and coincident NEM values.
    blank = dict(intervals=[t.isoformat() for t in grid], actual=[None] * 48,
                 poe10=[], poe50=[], poe90=[])
    regions = {r: {m: day["regions"].get(r, {}).get(m) or blank
                   for m in ("demand", "rooftopPv")} for r in REGIONS}
    series = normalized_day_from_compat({**day, "regions": regions}).datasets[metric + "Actual"].values
    result = {}
    for region in REGIONS:
        block = regions[region][metric]
        values = series[region]["actual"]
        if len(values) != 48 or [datetime.fromisoformat(t) for t in block["intervals"]] != grid:
            raise ValueError(f"Unexpected half-hour grid for {region} on {start.date()}")
        result[region] = [
            round(v, 4) if v is not None and math.isfinite(v) and not (
                metric == "demand" and DISPUTED.get((region, day["tradingDate"], i)) == v
            ) else None for i, v in enumerate(values)
        ]
    result["NEM"] = [None if None in vs else round(sum(vs), 4) for vs in zip(*result.values())]
    return result


class History:
    """One measure in one region. Read the reference *before* observing the day."""

    def __init__(self, region, metric):
        self.metric = metric
        self.levels = LEVELS[region]
        self.history = defaultdict(list)
        self.tracker = defaultdict(list)
        self.external = defaultdict(list)
        for b in BENCHMARKS:
            if (b.region, b.metric) == (region, metric):
                self.external[b.rule].append(b.entry())
        self.rows = []
        self.dates = []
        self.since = None
        self.seasons = defaultdict(list)
        self.sorted_values = []
        self.left = 0
        self.cutoffs = {}

    @staticmethod
    def advance(chain, rule, entry):
        # Keep the observation's precision when the same event is imported
        # again at the report's coarser publication precision.
        if chain and chain[-1]["date"] == entry["date"] and chain[-1].get("source"):
            return
        if not chain or (entry["value"] < chain[-1]["value"] if rule == "low"
                         else entry["value"] > chain[-1]["value"]):
            chain.append(entry)

    def import_benchmarks(self, d):
        for rule, queue in self.external.items():
            while queue and queue[0]["date"] < d.isoformat():
                self.advance(self.history[rule], rule, queue.pop(0))

    def add(self, d, values):
        stats = extremes(values)
        if not stats:
            return
        if self.metric == "rooftopPv":
            del stats["low"]
        self.since = self.since or d.isoformat()
        for key, value in stats.items():
            entry = dict(date=d.isoformat(), value=value)
            # Keep a separate progression even when a pre-archive benchmark
            # is stronger. A tracker record is never an AEMO citation.
            self.advance(self.tracker[key], key, entry)
            for b in self.external.get(key, []):
                if b["date"] != entry["date"]:
                    continue
                if value == b["value"] or (isinstance(b["value"], int) and round(value) == b["value"]):
                    entry = {**b, "value": value}
                    break
            self.advance(self.history[key], key, entry)
        if None not in values:
            self.rows.append((values, stats))
            self.dates.append(d)
            self.seasons[season(d)].append((d, stats))
            self.sorted_values.extend(values)

    def threshold(self, mw, below, stat, start):
        runs, last = [], None
        key = ("below" if below else "above") + str(mw)
        self.cutoffs[key] = (mw, below)
        # Early rejection prevents scanning 48 slots on ordinary days.
        for i in range(start, len(self.rows)):
            values, stats = self.rows[i]
            if (stats["low"] >= mw if below else stats["high"] <= mw):
                continue
            run = longest(values, mw, below)
            runs.append(run)
            last = self.dates[i].isoformat()
        return dict(key=key, mw=mw, below=below, stat=stat, days=len(runs),
                    last=last, top=sorted(runs, reverse=True)[:6], counts=dict(Counter(runs)))

    def duration_records(self):
        """Recheck each historical cutoff, even when the percentile has moved."""
        records = {}
        for key, (mw, below) in self.cutoffs.items():
            for d, (values, stats) in zip(self.dates, self.rows):
                if (stats["low"] >= mw if below else stats["high"] <= mw):
                    continue
                run = longest(values, mw, below)
                if run > records.get(key, {}).get("slots", 0):
                    records[key] = dict(slots=run, date=d.isoformat())
        return records

    def reference(self, d, excluded=()):
        self.import_benchmarks(d)
        cutoff = year_start(d)
        left = bisect_left(self.dates, cutoff)
        if left != self.left:
            self.sorted_values = [v for values, _ in self.rows[left:] for v in values]
            self.left = left
        annual = self.rows[left:]
        enough = len(annual) >= MIN_DAYS and self.dates[0] <= cutoff
        same = self.seasons[season(d)]
        # Need an earlier season, not just the start of this one.
        prior_season = sum(1 for dt, _ in same if (d - dt).days > 180) >= 80
        rules = {}
        for key, chain in self.history.items():
            best = min if key == "low" else max
            if not chain:
                continue
            rule = {}
            if any(b.get("source") for b in chain) or len(self.rows) >= MIN_DAYS:
                rule["record"] = chain[-1]
            tracker = self.tracker.get(key)
            if tracker and tracker[-1]["value"] != rule.get("record", {}).get("value"):
                rule["tracker"] = tracker[-1]
                if len(self.rows) < MIN_DAYS:
                    rule["breakOnly"] = True
            if enough:
                rule["top"] = sorted((x[key] for _, x in annual), reverse=key != "low")[:5]
                fifth = rule["top"][-1]
                rule["fifthCount"] = sum(x[key] == fifth for _, x in annual)
            if prior_season:
                rule["season"] = best(x[key] for _, x in same)
            if rule:
                rules[key] = rule
        low, high, pv, allowance = self.levels
        thresholds = []
        if enough:
            self.sorted_values.sort()
            v = self.sorted_values
            k = math.ceil(len(v) / 100)
            levels = [(pv, False, False)] if self.metric == "rooftopPv" else [
                (low, True, False), (high, False, False), (v[k-1], True, True)]
            if self.metric == "demand" and low != 0:
                levels.append((0, True, False))
            levels.append((v[-k], False, True))
            used = set()
            for mw, below, stat in levels:
                if (mw, below) not in used:
                    thresholds.append(self.threshold(mw, below, stat, left))
                    used.add((mw, below))
        return dict(since=self.since, days=len(self.rows), yearDays=len(annual),
                    season=season(d), excluded=list(excluded), allowance=allowance,
                    rules=rules, thresholds=thresholds)


def summaries(data_dir: Path):
    states = {(r, m): History(r, m) for r in LEVELS for m in ("demand", "rooftopPv")}
    files = sorted(data_dir.glob("????-??-??.json"))
    if not files:
        return
    through = date.fromisoformat(files[-1].stem)
    for path in [*files, None]:
        d = date.fromisoformat(path.stem) if path else through + DAY
        day = json.loads(path.read_text()) if path else None
        if day and day["tradingDate"] != d.isoformat():
            raise ValueError(f"Mismatched trading date in {path}")
        regions = {r: {} for r in LEVELS}
        for m in ("demand", "rooftopPv"):
            grid = observations(day, m) if day else {}
            for r in LEVELS:
                state = states[r, m]
                values = grid.get(r, [])
                missing = [i for i, v in enumerate(values) if v is None]
                regions[r][m] = state.reference(d, missing)
                if values:
                    state.add(d, values)
        yield d.isoformat(), dict(tradingDate=d.isoformat(), regions=regions)
    current = {r: {} for r in LEVELS}
    for (r, m), state in states.items():
        current[r][m] = dict(changes=state.history, trackerChanges=state.tracker,
                             durations=state.duration_records())
    yield "current", dict(through=through.isoformat(), regions=current)


def generate(data_dir: Path, out: Path):
    out.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).isoformat()
    for key, data in summaries(data_dir):
        target = out / f"{key}.json"
        payload = dict(id=DEFINITION.id, version=DEFINITION.version, type=DEFINITION.type,
                       inputs=DEFINITION.inputs, parameters=DEFINITION.parameters,
                       generatedAt=stamp, data=data)
        temp = target.with_suffix(".tmp")
        temp.write_text(json.dumps(payload, separators=(",", ":"), allow_nan=False))
        temp.replace(target)
        yield key, target


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path, default=Path("public/data"))
    args = parser.parse_args()
    if os.getenv("NEXT_PUBLIC_DATA_SOURCE") != "api" and os.getenv("NEXT_PUBLIC_RECORDS") != "off":
        count = sum(1 for _ in generate(args.data, args.data / "forecast-records"))
        print(f"Generated {count} record summaries")
