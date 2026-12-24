import io
import sys
import zipfile
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import diagnostics as d, fetch_live as live


def test_diagnostic_actuals_use_only_the_exact_operational_interval():
    start = datetime(2026, 12, 23, tzinfo=d.AEST)
    day = {"observations": {}}
    rows = [{"REGIONID": "VIC1", "INTERVAL_DATETIME": f"2026/12/23 {time}:00",
             "OPERATIONAL_DEMAND": value} for time, value in [("08:30","6252"), ("08:35","5810")]]
    d.add_observations(day, start, "operational", rows, {})
    actual = day["observations"]["demand"]["VIC1"]["actual"]
    assert actual[16] == 6252
    assert sum(v is not None for v in actual) == 1


def test_recover_label_header_target_and_night_zero():
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w") as z:
        z.writestr("snapshot.CSV", """C,NEMP.WORLD,FORECAST,AEMO,PUBLIC,2026/12/05,23:32:22
I,OPERATIONAL_DEMAND,FORECAST,1,REGIONID,INTERVAL_DATETIME,OPERATIONAL_DEMAND_POE50
D,OPERATIONAL_DEMAND,FORECAST,1,NSW1,2026/12/06 01:30:00,7318
D,OPERATIONAL_DEMAND,FORECAST,1,NSW1,2026/12/07 00:00:00,0
D,OPERATIONAL_DEMAND,FORECAST,1,NSW1,2026/12/07 00:30:00,2321
""")
    start = datetime(2026, 12, 6, tzinfo=d.AEST)
    day = {"runs": []}
    d.add_file(day, start, "demand", "PUBLIC_FORECAST_202612060000_20261205233222.zip", content.getvalue(), {})
    run, = day["runs"]
    assert run["runAt"] == start.isoformat()
    assert run["generatedAt"] == "2026-12-05T23:32:22+10:00"
    assert run["series"]["demand"]["NSW1"][2] == 7318
    assert run["series"]["demand"]["NSW1"][-1] == 0
    assert d.coverage(day)["demand"]["NSW1"] == {"runs": 1, "intervals": 2}
    assert d.slot(start+timedelta(minutes=25), start) is None


def test_extended_pasa_and_cancellation():
    now = datetime(2026, 12, 23, 8, tzinfo=d.AEST)
    row = {"REGIONID":"VIC1", "RUNTYPE":"LOR", "RUN_DATETIME":"2026/12/23 08:00:00",
           "INTERVAL_DATETIME":"2026/12/26 04:00:00", "CALCULATEDLOR1LEVEL":"500",
           "CALCULATEDLOR2LEVEL":"250", "MAXSPARECAPACITY":"300", "LORCONDITION":"1"}
    report = live.parse_reserve_context({"STPASA_REGIONSOLUTION":[row, {**row, "RUNTYPE":"RELIABILITY"}]},
                                        now, "STPASA", 168)
    point, = report["regions"]["VIC1"]["intervals"]
    assert point["lor1Mw"] == 500 and point["lor2Mw"] == 250
    notice = live.parse_notice("""Creation Date :     23/12/2026     13:14:10
Notice ID               :         147545
Notice Type ID          :         RECLASSIFY CONTINGENCY
External Reference      :         Cancellation
Refer AEMO Electricity Market Notice 147543""")
    assert notice["id"] == "147545" and notice["references"] == ["147543"]


def test_monthly_recovery_keeps_time_proxy_and_suppresses_duplicate_versions(tmp_path):
    source = tmp_path / "ROOFTOP_PV_FORECAST-202506.zip"
    with zipfile.ZipFile(source, "w") as z:
        z.writestr("data.csv", """C,SETP.WORLD
I,ROOFTOP,FORECAST,1,VERSION_DATETIME,REGIONID,INTERVAL_DATETIME,POWERPOE50,LASTCHANGED
D,ROOFTOP,FORECAST,1,2025/06/01 17:00:00,NSW1,2025/06/02 00:30:00,0,2025/06/01 16:55:00
D,ROOFTOP,FORECAST,1,2025/06/01 17:30:00,NSW1,2025/06/02 00:30:00,1,2025/06/01 17:31:00
""")
    date = datetime(2025, 6, 2).date()
    _, name, data = next(d.monthly_files(d.Reports(tmp_path), "rooftopPv", date, date, {}))
    day = {"runs": [], "files": []}
    d.merge_monthly(day, name, data)
    d.merge_monthly(day, name, data)
    assert len(day["runs"]) == 2
    first, second = day["runs"]
    assert first["timing"] == "monthly-proxy"
    assert first["generatedAt"] == first["runAt"]
    assert second["generatedAt"] == "2025-06-01T17:31:00+10:00"


def test_end_of_interval_alignment_uses_different_scada_and_dispatch_files(tmp_path):
    start = datetime(2026, 12, 24, tzinfo=d.AEST)
    assets = {"A": {"fueltech": "wind", "region": "NSW1"}}
    day = {"observations": {}}
    reports = d.Reports(tmp_path)
    items = []
    for minute in (0, 5, 30, 35):
        name = f"PUBLIC_DISPATCHSCADA_2026122409{minute:02}_0000000555765146.zip"
        (tmp_path / name).write_bytes(b"")
        items.append({"ts": live._parse_nemweb_ts(name), "filename": name})
        row = {"SETTLEMENTDATE": f"2026/12/24 09:{minute:02}:00", "DUID": "A",
               "SCADAVALUE": str(minute), "INTERVENTION": "0", "REGIONID": "NSW1",
               "SS_WIND_CLEAREDMW": str(100+minute)}
        for source in ("scada", "dispatch"):
            d.add_observations(day, start, source, [row], assets)
    reports.listing = lambda source, directory: items if directory == "CURRENT" else []
    for source, expected in [("scada", [5, 35]), ("dispatch", [0, 30])]:
        files = reports.files(source, start, set())
        assert [live._parse_nemweb_ts(name).minute for name, _ in files] == expected
    region = day["observations"]["wind"]["NSW1"]
    assert region["target"][17:19] == [100, 130]
    assert region["unitsAtEnd"]["A"][17:19] == [5, 35]


def test_rooftop_report_label_is_later_than_measurement():
    start = datetime(2026, 12, 24, tzinfo=d.AEST)
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w") as z:
        z.writestr("actual.CSV", """C,NEMP.WORLD,ROOFTOP_PV_ACTUAL_MEASUREMENT,AEMO,PUBLIC,2026/12/24,09:30:05
I,ROOFTOP,ACTUAL,2,INTERVAL_DATETIME,REGIONID,POWER,QI,TYPE,LASTCHANGED
D,ROOFTOP,ACTUAL,2,2026/12/24 09:00:00,VIC1,1386.594,1,MEASUREMENT,2026/12/24 09:19:05
D,ROOFTOP,ACTUAL,2,2026/12/24 09:00:00,VIC1,1300,1,SATELLITE,2026/12/24 09:19:05
""")
    day = {"observations": {}}
    d.add_file(day, start, "rooftopActual", "PUBLIC_ROOFTOP_PV_ACTUAL_MEASUREMENT_20261224093000_0000000555768885.zip", content.getvalue(), {})
    assert day["observations"]["rooftopPv"]["VIC1"]["actual"][17:19] == [1386.59, None]


def test_monthly_end_samples_span_midnight_and_do_not_reuse_legacy_plants(tmp_path):
    date = datetime(2025, 6, 30).date()
    assets = {"A": {"fueltech": "solar_utility", "region": "VIC1"}}
    for month, stamp, mw in [("06", "06/30 23:35", 7), ("07", "07/01 00:05", 0)]:
        with zipfile.ZipFile(tmp_path / f"DISPATCH_UNIT_SCADA-2025{month}.zip", "w") as z:
            z.writestr("data.csv", f"""I,DISPATCH,UNIT_SCADA,1,SETTLEMENTDATE,DUID,SCADAVALUE
D,DISPATCH,UNIT_SCADA,1,2025/{stamp}:00,A,{mw}
D,DISPATCH,UNIT_SCADA,1,2025/07/01 00:00:00,A,99
""")
    day = {"observations": {"solar": {"VIC1": {"plants": {"A": [99]*48}}}}, "runs": [], "files": []}
    for trade, filename, data in d.monthly_files(d.Reports(tmp_path), "scada", date, date, assets):
        assert trade == date
        d.merge_monthly(day, filename, data)
    assert day["observations"]["solar"]["VIC1"]["unitsAtEnd"]["A"][-3:] == [None, 7, 0]
