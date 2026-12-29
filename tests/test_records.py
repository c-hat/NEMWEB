import json
import sqlite3
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from analysis.records import (AEST, DAY, REGIONS, History, extremes, generate, longest,
                              observations, season, year_start)
from scripts.publish_cloudflare import record_plan


def day_for(d):
    start = datetime.combine(d, datetime.min.time(), AEST)
    intervals = [(start + timedelta(minutes=i * 30)).isoformat() for i in range(1, 49)]
    return dict(tradingDate=d.isoformat(), forecastIssuedAt=None, regions={
        r: {m: dict(intervals=intervals.copy(), actual=[2000] * 48, poe10=[], poe50=[], poe90=[])
            for m in ("demand", "rooftopPv")} for r in REGIONS})


def test_verified_peak_backfill_and_publication(tmp_path):
    d = date(2026, 1, 27)
    day = day_for(d)
    day["regions"]["VIC1"]["demand"]["actual"][35] = 10736
    archive = tmp_path / "2026-01-27.json"
    archive.write_text(json.dumps(day))
    paths = dict(generate(tmp_path, tmp_path / "static"))
    first = json.loads(paths[str(d)].read_text())["data"]
    benchmark = first["regions"]["VIC1"]["demand"]["rules"]["high"]["record"]
    assert benchmark["value"] == 10576 and benchmark["date"] == "2009-01-29"
    assert "qed-q1-2026.pdf" in benchmark["source"]
    after = json.loads(paths[str(d + DAY)].read_text())["data"]
    assert after["regions"]["VIC1"]["demand"]["rules"]["high"]["record"]["value"] == 10736
    pv = after["regions"]["NSW1"]["rooftopPv"]["rules"]["high"]
    assert pv["record"]["value"] == 5864.443
    assert pv["record"]["archiveSince"] == "2018-03"
    assert "ROOFTOP_PV_ACTUAL" in pv["record"]["source"]

    uploads, sql = record_plan(tmp_path, tmp_path, {})
    assert len(uploads) == 2
    index = json.loads(uploads[-1].source.read_text())
    assert index["months"]["2026-01"] == uploads[0].key
    assert json.loads(uploads[0].source.read_text())[str(d)] == first
    assert index["data"] == json.loads(paths["current"].read_text())["data"]
    db = sqlite3.connect(":memory:")
    db.executescript((ROOT / "worker/migrations/0001_storage_catalog.sql").read_text())
    db.executescript(sql)
    db.executescript(sql)
    assert db.execute("SELECT count(*) FROM analysis_availability").fetchone() == (2,)
    assert len(record_plan(tmp_path, tmp_path, index)[0]) == 1
    day["regions"]["NSW1"]["demand"]["actual"][1] = None
    archive.write_text(json.dumps(day))
    assert len(record_plan(tmp_path, tmp_path, index)[0]) == 2
    with pytest.raises(ValueError, match="older archive"):
        record_plan(tmp_path, tmp_path, {"data": {"through": "2026-01-28"}})


def test_early_tracker_high_and_published_peak_have_independent_standings(tmp_path):
    for d, peak in [(date(2025, 7, 1), 33100), (date(2026, 1, 7), 33645)]:
        payload = day_for(d)
        for r in REGIONS:
            payload["regions"][r]["demand"]["actual"][36] = peak // 5
        (tmp_path / f"{d}.json").write_text(json.dumps(payload))
    paths = dict(generate(tmp_path, tmp_path / "analysis"))
    def high(day):
        return json.loads(paths[day].read_text())["data"]["regions"]["NEM"]["demand"]
    assert "tracker" not in high("2025-07-01")["rules"]["high"]
    rule = high("2026-01-07")["rules"]["high"]
    assert rule["record"]["value"] == 35796
    assert rule["tracker"] == dict(date="2025-07-01", value=33100)
    assert rule["breakOnly"] is True
    assert high("2026-01-08")["rules"]["high"]["tracker"]["value"] == 33645
    current = high("current")
    assert current["changes"]["high"][-1]["date"] == "2009-01-29"
    assert current["trackerChanges"]["high"][-1]["date"] == "2026-01-07"


def test_demand_and_measured_pv_benchmarks_cover_all_views():
    for region, peak, pv in [
        ("NEM", 35796, 18073.831), ("NSW1", 14744, 6640.518), ("VIC1", 10736, 4358.509),
        ("QLD1", 11170, 5507.019), ("SA1", 3399, 2127.447), ("TAS1", 1790, 313.972),
    ]:
        for metric, expected in [("demand", peak), ("rooftopPv", pv)]:
            h = History(region, metric)
            a = h.reference(date(2025, 5, 12))["rules"]["high"]["record"]
            assert a["date"] < "2025-05-12" and a["source"]
            b = h.reference(date(2026, 12, 29))["rules"]["high"]["record"]
            assert b["value"] == expected and b["source"]
            if metric == "rooftopPv":
                assert b["archiveSince"] == "2018-03"


def test_early_near_record_restriction_expires_after_full_coverage():
    h = History("NEM", "demand")
    d = date(2025, 5, 12)
    for i in range(330):
        h.add(d + i * DAY, [30000] * 48)
    rule = h.reference(d + 330 * DAY)["rules"]["high"]
    assert "breakOnly" not in rule
    assert rule["tracker"]["value"] == 30000 and rule["record"]["value"] == 35796


def test_nem_coincidence_disputed_slots_and_grid():
    day = day_for(date(2025, 11, 11))
    vic = day["regions"]["VIC1"]["demand"]
    vic["actual"][16:18] = [312, 321]
    vic["actual"][0] = 5000
    day["regions"]["QLD1"]["demand"]["actual"][:2] = [None, 4000]
    result = observations(day, "demand")
    assert result["NEM"][:2] == [None, 12000]
    assert result["NEM"][16:18] == [None, None]
    assert result["VIC1"][0] == 5000
    vic["actual"][16] = 2312
    assert observations(day, "demand")["NEM"][16] == 10312
    del day["regions"]["TAS1"]
    assert observations(day, "demand")["NEM"] == [None] * 48
    assert observations(day, "demand")["VIC1"][16] == 2312
    vic["intervals"][2] = vic["intervals"][1]
    with pytest.raises(ValueError, match="grid"):
        observations(day, "demand")


def test_ramps_runs_and_calendar():
    stats = extremes([10, 80, 100, 90, 40, 20, 0])
    assert stats["up1"] == 90 and stats["down1"] == 70 and stats["down3"] == 10
    assert "up3" not in extremes([10, 80, 100, None, 40, 20, 0])
    assert "up1" not in extremes([10, None, 100])
    assert longest([-1, -1, None, -3, -4, -5, -6, 0], 0, True) == 4
    assert year_start(date(2024, 2, 29)) == date(2023, 2, 28)
    assert season(date(2025, 12, 31)) == season(date(2026, 1, 1)) == "Summer"


def test_complete_days_ranks_ties_and_seasonal_history():
    history = History("SA1", "demand")
    start = date(2024, 12, 1)
    assert not history.reference(start)["thresholds"]
    for i in range(365):
        vals = [1500] * 48
        vals[0] = i + 2000
        if i < 10:
            vals[1:3] = [-10, -1]
        if i == 45:
            vals[4] = None
        history.add(start + DAY * i, vals)
    result = history.reference(date(2025, 12, 1))
    assert result["yearDays"] == 364
    assert result["rules"]["high"]["top"] == [2364, 2363, 2362, 2361, 2360]
    assert result["rules"]["high"]["season"] == 2089
    threshold = next(t for t in result["thresholds"] if t["mw"] == 0)
    assert threshold["counts"] == {2: 10}
    assert threshold["days"] == 10
    assert sum(t["stat"] for t in result["thresholds"]) == 2
    history.add(date(2025, 12, 1), [-1] * 4 + [1500] * 44)
    assert history.duration_records()[threshold["key"]]["slots"] == 4
