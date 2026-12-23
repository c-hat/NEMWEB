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
