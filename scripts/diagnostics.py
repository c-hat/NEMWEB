# /// script
# requires-python = ">=3.11"
# dependencies = ["requests>=2.32"]
# ///
"""Recover and retain NEMWEB forecast vintages by AEST trading day."""
from __future__ import annotations

import argparse
import csv
import io
import json
import re
import zipfile
from datetime import date, datetime, time, timedelta
from pathlib import Path

if __package__:
    from . import fetch_live as live, publish_cloudflare as cf
else:
    import fetch_live as live
    import publish_cloudflare as cf

AEST, REGIONS = live.AEST, live.REGIONS
HALF = timedelta(minutes=30)
DAY = timedelta(days=1)
DISPATCH_INTERVAL = timedelta(minutes=5)
# File labels relative to the observation. Rooftop rows have their own
# INTERVAL_DATETIME. SCADA is sampled at the start of a dispatch interval.
FILE_DELAY = {"scada": DISPATCH_INTERVAL, "rooftopActual": HALF}
SOURCES = {
    "demand": ("Operational_Demand/FORECAST_HH", "OPERATIONAL_DEMAND_FORECAST", {"demand": "OPERATIONAL_DEMAND_POE50"}),
    "rooftopPv": ("ROOFTOP_PV/FORECAST", "ROOFTOP_FORECAST", {"rooftopPv": "POWERPOE50"}),
    "pd": ("PDPASA", "PDPASA_REGIONSOLUTION", {"wind": "SS_WIND_UIGF", "solar": "SS_SOLAR_UIGF"}),
    "st": ("Short_Term_PASA_Reports", "STPASA_REGIONSOLUTION", {"wind": "SS_WIND_UIGF", "solar": "SS_SOLAR_UIGF"}),
    "operational": ("Operational_Demand/ACTUAL_HH", "OPERATIONAL_DEMAND_ACTUAL", {}),
    "rooftopActual": ("ROOFTOP_PV/ACTUAL", "ROOFTOP_ACTUAL", {}),
    "scada": ("Dispatch_SCADA", "DISPATCH_UNIT_SCADA", {}),
    "dispatch": ("DispatchIS_Reports", "DISPATCH_REGIONSUM", {}),
}
METRICS = ("demand", "rooftopPv", "wind", "solar")


def number(value):
    try:
        return round(float(value), 2)
    except (TypeError, ValueError):
        return None


def report(content, table):
    with zipfile.ZipFile(io.BytesIO(content)) as z:
        name = next(n for n in z.namelist() if n.lower().endswith(".csv"))
        data = z.read(name).decode("utf-8-sig", errors="replace")
    header = next(csv.reader(io.StringIO(data)))
    generated = live._parse_aest_ts(" ".join(header[5:7]))
    if not generated:
        raise ValueError(f"No generation time in {name}")
    # Dispatch reports also contain thousands of unrelated constraint rows.
    prefix = table.replace("_", ",", 1) if table.startswith("DISPATCH_") else None
    if prefix:
        data = "\n".join(line for line in data.splitlines() if line[2:].startswith(prefix + ","))
    return generated, live._parse_mms_csv(data).get(table, [])


def slot(target, start):
    if target and start < target <= start + DAY and (target - start) % HALF == timedelta(0):
        return (target - start) // HALF - 1
    return None


def add_file(day, start, source, filename, content, assets):
    stamp = live._parse_nemweb_ts(filename)
    _, table, columns = SOURCES[source]
    generated, rows = report(content, table)
    if not rows:
        raise ValueError(f"Missing {table} in {filename}")
    if not columns:
        add_observations(day, start, source, rows, assets)
        return
    run = {"source": source, "file": filename, "runAt": stamp.isoformat(),
           "generatedAt": generated.isoformat(), "firstSeenAt": datetime.now(AEST).isoformat(),
           "series": {}}
    dates = (start.date().isoformat(), (start+DAY).date().isoformat())
    for row in rows:
        if source in ("pd", "st") and row.get("RUNTYPE") != "LOR":
            continue
        region = row["REGIONID"]
        raw = row["INTERVAL_DATETIME"]
        if raw[:10].replace("/", "-") not in dates:
            continue
        target = live._parse_aest_ts(raw)
        index = slot(target, start)
        if region not in REGIONS or index is None or generated > target:
            continue
        for metric, column in columns.items():
            value = number(row.get(column))
            if value is not None:
                run["series"].setdefault(metric, {}).setdefault(region, [None]*48)[index] = value
    if run["series"]:
        day["runs"].append(run)


def add_observations(day, start, source, rows, assets):
    """Keep regional targets separate from output of identified stations."""
    for row in rows:
        regional = source in ("operational", "rooftopActual")
        timestamp = live._parse_aest_ts(row["INTERVAL_DATETIME" if regional else "SETTLEMENTDATE"])
        if timestamp and source == "scada":
            timestamp -= DISPATCH_INTERVAL
        index = slot(timestamp, start)
        if index is None:
            continue
        if regional:
            metric, column = "demand", "OPERATIONAL_DEMAND"
            if source == "rooftopActual":
                if row.get("TYPE") != "MEASUREMENT":
                    continue
                metric, column = "rooftopPv", "POWER"
            if row["REGIONID"] in REGIONS:
                region = day["observations"].setdefault(metric, {}).setdefault(row["REGIONID"], {})
                region.setdefault("actual", [None]*48)[index] = number(row.get(column))
        elif source == "dispatch":
            if row["INTERVENTION"] != "0" or row["REGIONID"] not in REGIONS:
                continue
            for metric in ("wind", "solar"):
                region = day["observations"].setdefault(metric, {}).setdefault(row["REGIONID"], {})
                region.setdefault("target", [None]*48)[index] = number(row.get(f"SS_{metric.upper()}_CLEAREDMW"))
        else:
            duid = row["DUID"]
            asset = assets.get(duid, {})
            metric = {"wind": "wind", "solar_utility": "solar"}.get(asset.get("fueltech"))
            value = number(row.get("SCADAVALUE"))
            if not metric or asset.get("region") not in REGIONS or value is None:
                continue
            region = day["observations"].setdefault(metric, {}).setdefault(asset["region"], {})
            region.setdefault("unitsAtEnd", {}).setdefault(duid, [None]*48)[index] = value


class Reports:
    def __init__(self, cache):
        self.session = live._nemweb_session()
        self.cache = cache
        self.listings = {}

    def listing(self, source, directory):
        path = f"Reports/{directory}/{SOURCES[source][0]}/"
        if path not in self.listings:
            self.listings[path] = live._list_nemweb_dir(self.session, path)
        return self.listings[path]

    def download(self, item):
        path = self.cache / item["filename"]
        if not path.exists():
            response = self.session.get(item["url"], timeout=120)
            response.raise_for_status()
            if not zipfile.is_zipfile(io.BytesIO(response.content)):
                raise ValueError(f"Invalid ZIP {path.name}")
            path.write_bytes(response.content)
        return path

    def files(self, source, start, known):
        # Tomorrow can already be inspected in the rolling 24-hour outlook
        # before the day-ahead cutoff. Keep those provisional runs too.
        lead = DAY if start.date() > datetime.now(AEST).date() else timedelta(hours=10)
        delay = FILE_DELAY.get(source, timedelta())
        low = start - lead if SOURCES[source][2] else start + HALF + delay
        high = start + DAY + delay

        def wanted(name):
            stamp = live._parse_nemweb_ts(name)
            if not stamp or not low <= stamp <= high or name in known:
                return False
            if source == "rooftopActual" and "_MEASUREMENT_" not in name.upper():
                return False
            return bool(SOURCES[source][2]) or slot(stamp - delay, start) is not None

        if low > datetime.now(AEST) + HALF:
            return
        current = self.listing(source, "CURRENT")
        stamps = [item["ts"] for item in current if item["ts"]]
        if low.date() < datetime.now(AEST).date() - 7*DAY or not stamps or min(stamps) > low:
            for item in self.listing(source, "ARCHIVE"):
                match = re.search(r"_(\d{8})\.zip$", item["filename"], re.I)
                if not match:
                    continue
                first = datetime.strptime(match[1], "%Y%m%d").date()
                length = 31 if source == "st" else 7 if SOURCES[source][2] else 1
                if first > high.date() or first + length*DAY <= low.date():
                    continue
                with zipfile.ZipFile(self.download(item)) as bundle:
                    for name in bundle.namelist():
                        filename = Path(name).name
                        if wanted(filename):
                            yield filename, bundle.read(name)
        for item in current:
            if wanted(item["filename"]):
                yield item["filename"], self.download(item).read_bytes()


MONTHLY = {"pd": "PDPASA_REGIONSOLUTION", "rooftopPv": "ROOFTOP_PV_FORECAST",
           "scada": "DISPATCH_UNIT_SCADA", "dispatch": "DISPATCHREGIONSUM"}


def monthly_files(reports, source, first, last, assets):
    """Stream older SQLLoader months once. Partition by target, including midnight."""
    if source not in MONTHLY:
        return
    table = MONTHLY[source]
    month = (first - DAY if SOURCES[source][2] else first).replace(day=1)
    # Midnight's SCADA sample belongs to the next month's 00:05 report.
    shift = DISPATCH_INTERVAL if source == "scada" else timedelta()
    endings = ("05:00", "35:00") if source == "scada" else ("00:00", "30:00")
    while month <= (last + DAY if source == "scada" else last):
        key = month.strftime("%Y%m")
        url = (f"{live.NEMWEB_BASE}/Data_Archive/Wholesale_Electricity/MMSDM/{month.year}/"
               f"MMSDM_{month:%Y_%m}/MMSDM_Historical_Data_SQLLoader/DATA/"
               f"PUBLIC_ARCHIVE%23{table}%23FILE01%23{key}010000.zip")
        path = reports.download({"filename": f"{table}-{key}.zip", "url": url})
        windows = {}
        seen = datetime.now(AEST).isoformat()
        with zipfile.ZipFile(path) as z:
            stream = io.TextIOWrapper(z.open(z.namelist()[0]), encoding="utf-8-sig", errors="replace")
            rows = csv.reader(stream)
            header = next(r for r in rows if r[0] == "I")
            index = header.index("INTERVAL_DATETIME" if SOURCES[source][2] else "SETTLEMENTDATE")
            low, high = [(datetime.combine(d, time()) + shift).strftime("%Y/%m/%d %H:%M:%S")
                         for d in (first, last + DAY)]
            for values in rows:
                if not values or values[0] != "D":
                    continue
                raw = values[index]
                if not low < raw <= high or raw[-5:] not in endings:
                    continue
                if source == "scada" and values[5] not in assets:
                    continue
                target = datetime.fromisoformat(raw.replace("/", "-")).replace(tzinfo=AEST)
                trade = (target-shift-HALF).date()
                start = datetime.combine(trade, time(), AEST)
                row = dict(zip(header[4:], values[4:]))
                data = windows.setdefault(trade, {"observations": {}, "runs": {}})
                if not SOURCES[source][2]:
                    add_observations(data, start, source, [row], assets)
                    continue
                if source == "pd" and row.get("RUNTYPE") != "LOR":
                    continue
                region = row["REGIONID"]
                stamp = live._parse_aest_ts(row.get("RUN_DATETIME") or row.get("VERSION_DATETIME"))
                changed = live._parse_aest_ts(row.get("LASTCHANGED"))
                if not stamp or not changed or stamp < start-timedelta(hours=10) or region not in REGIONS:
                    continue
                # Monthly files lack publication headers for individual runs.
                # Bound this proxy by both the run label and last source change.
                generated = max(stamp, changed)
                if generated > target:
                    continue
                run = data["runs"].setdefault(stamp, {"source": source, "file": path.name,
                    "runAt": stamp.isoformat(), "generatedAt": generated.isoformat(),
                    "timing": "monthly-proxy", "firstSeenAt": seen, "series": {}})
                run["generatedAt"] = max(run["generatedAt"], generated.isoformat())
                for metric, column in SOURCES[source][2].items():
                    series = run["series"].setdefault(metric, {}).setdefault(region, [None]*48)
                    series[slot(target, start)] = number(row.get(column))
        for trade, data in windows.items():
            yield trade, path.name, data
        month = (month.replace(day=28) + 4*DAY).replace(day=1)


def merge_monthly(day, filename, data):
    seen = {(r["source"], r["runAt"]) for r in day["runs"]}
    for run in data["runs"].values():
        if (run["source"], run["runAt"]) not in seen:
            day["runs"].append(run)
    for metric, regions in data["observations"].items():
        for code, obs in regions.items():
            existing = day["observations"].setdefault(metric, {}).setdefault(code, {})
            for field, series in obs.items():
                if field == "unitsAtEnd":
                    for duid, samples in series.items():
                        merged = existing.setdefault(field, {}).setdefault(duid, [None]*48)
                        for i, value in enumerate(samples):
                            if value is not None and merged[i] is None:
                                merged[i] = value
                else:
                    existing.setdefault(field, series)
    if filename not in day["files"]:
        day["files"].append(filename)


def coverage(day):
    result = {}
    for metric in METRICS:
        result[metric] = {}
        for region in REGIONS:
            series = [run["series"][metric][region] for run in day["runs"]
                      if region in run["series"].get(metric, {})]
            result[metric][region] = {"runs": len(series),
                "intervals": sum(any(v is not None for v in values) for values in zip(*series))}
    return result


def reference_errors(directory, trading_date):
    """Previous 60 calendar days. Never use the target day or a later actual."""
    result = {}
    for offset in range(1, 61):
        path = directory / f"{trading_date - offset*DAY}.json"
        if not path.exists():
            continue
        data = cf.read_json(path)
        for metric in ("demand", "rooftopPv"):
            for region in [*REGIONS, "NEM"]:
                parts = [data["regions"][r][metric] for r in (REGIONS if region == "NEM" else [region])]
                errors = result.setdefault(metric, {}).setdefault(region, [[] for _ in range(48)])
                for i in range(48):
                    if all(p[k][i] is not None for k in ("poe50", "actual") for p in parts):
                        errors[i].append(round(abs(sum(p["actual"][i]-p["poe50"][i] for p in parts)), 2))
    return result


def publish(path, day, bucket, database, dry):
    key = f"diagnostics/{day['tradingDate']}.json"
    wd = cf.DEFAULT_WORKER_DIR
    cli = cf.wrangler_command(wd)
    cf.upload_one(cli, wd, bucket, cf.Upload(path.resolve(), key), dry)
    if database:
        sql = cf.statement("INSERT OR IGNORE INTO datasets "
            "(id,label,metric,cadence,regions_json,units,schema_version,updated_at) VALUES "
            f"('forecast-runs','NEM forecast revisions','forecast','30m',{cf.sql_json(REGIONS)},'MW','1',datetime('now'))")
        # Report target coverage here. Missing intermediate runs are separately
        # visible in the series and the regional run counts.
        complete = all(item["intervals"] == 48 for regions in day["coverage"].values()
                       for item in regions.values())
        sql += cf.availability_statement("forecast-runs", day["tradingDate"], "available" if complete else "partial",
                                         key, None, day["coverage"])
        cf.publish_sql(cli, wd, database, sql, dry)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", type=date.fromisoformat)
    parser.add_argument("--end", type=date.fromisoformat)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--cache", type=Path)
    parser.add_argument("--days", type=Path, default=cf.ROOT / "public/data")
    parser.add_argument("--monthly", action="store_true", help="Older MMSDM vintages, up to 31 days per batch")
    parser.add_argument("--sources", nargs="+", choices=SOURCES)
    parser.add_argument("--context", type=Path, help="System context for plant tags")
    parser.add_argument("--api", help="Seed existing history from the Worker")
    parser.add_argument("--bucket", help="Publish only if explicitly supplied")
    parser.add_argument("--database")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    if not args.sources:
        args.sources = list(MONTHLY) if args.monthly else [s for s in SOURCES if s != "st"]
    now = datetime.now(AEST)
    # The first runs after midnight also close yesterday's final interval.
    first = args.start or (now.date() - DAY if now.hour < 6 else now.date())
    last = args.end or (first if args.start else now.date() + DAY)
    if first > last:
        parser.error("Invalid date range")
    args.out.mkdir(parents=True, exist_ok=True)
    cache = args.cache or args.out / "cache"
    if cache.resolve().is_relative_to(cf.ROOT / "public"):
        parser.error("Use --cache outside public/ so upstream ZIP files stay private")
    cache.mkdir(parents=True, exist_ok=True)
    reports = Reports(cache)
    assets = {}
    if args.context:
        assets = {a["duid"]: a for a in cf.read_json(args.context)["duidScada"]["assets"]}
    if "scada" in args.sources and not assets:
        parser.error("Provide --context with plant tags or omit scada from --sources")
    failed = False
    recovered = {}
    if args.monthly:
        if (last-first).days > 30 or set(args.sources) - set(MONTHLY):
            parser.error("Monthly batches support pd, rooftopPv, scada and dispatch for up to 31 days")
        for source in args.sources:
            try:
                for trade, filename, data in monthly_files(reports, source, first, last, assets):
                    recovered.setdefault(trade, []).append((filename, data))
            except Exception as exc:
                print(f"Monthly {source} incomplete: {exc}", flush=True)
                failed = True
    for offset in range((last-first).days+1):
        trading_date = first + offset*DAY
        start = datetime.combine(trading_date, time(), AEST)
        path = args.out / f"{trading_date}.json"
        day = {"tradingDate": str(trading_date), "runs": [], "observations": {}, "files": []}
        if args.api:
            response = reports.session.get(f"{args.api.rstrip('/')}/api/diagnostics/{trading_date}", timeout=30)
            if response.status_code != 404:
                response.raise_for_status()
                day = response.json()
            elif response.json().get("error", {}).get("message") != "No diagnostic history":
                raise RuntimeError("Deploy the diagnostics API before enabling publication")
        elif path.exists():
            day = cf.read_json(path)
        if day["tradingDate"] != str(trading_date):
            raise ValueError("Wrong archive date")
        previous_files = len(day["files"])
        for filename, data in recovered.get(trading_date, []):
            if filename not in day["files"] or filename.startswith("DISPATCH_UNIT_SCADA-"):
                merge_monthly(day, filename, data)
        known = set(day["files"])
        for source in ([] if args.monthly else args.sources):
            # Dated tracker files already supply operational demand for past days.
            if source in ("operational", "rooftopActual") and trading_date < now.date() - DAY:
                continue
            if not SOURCES[source][2] and start > now:
                continue
            try:
                for name, content in reports.files(source, start, known):
                    add_file(day, start, source, name, content, assets)
                    known.add(name)
            except Exception as exc:
                print(f"{trading_date} {source} incomplete: {exc}", flush=True)
                failed = True
        if args.api and not args.start and len(known) == previous_files:
            continue
        day["runs"].sort(key=lambda r: r["generatedAt"])
        day["coverage"] = coverage(day)
        day["referenceErrors"] = reference_errors(args.days, trading_date)
        day["files"] = sorted(known)
        day["updatedAt"] = datetime.now(AEST).isoformat()
        cf.write_json(path, day)
        print(trading_date, len(day["runs"]), "reports", {m: v["NSW1"] for m,v in day["coverage"].items()}, flush=True)
        if args.bucket and day["runs"]:
            publish(path, day, args.bucket, args.database, args.dry_run)
    if failed:
        raise SystemExit("Some sources failed. Partial records retained for retry.")


if __name__ == "__main__":
    main()
