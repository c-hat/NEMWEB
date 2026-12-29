"""Dated external benchmarks, independent of the tracker archive.

AEMO half-hour operational demand and distributed PV in MW. Sources are
Quarterly Energy Dynamics (QED), the Summer Outlook and NEMWeb measurements.
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class Benchmark:
    region: str
    metric: str
    rule: str
    value: float
    date: str
    report: str
    page: int = 0

    def entry(self):
        if self.report == "outlook":
            source = ("https://www.aemo.com.au/-/media/files/electricity/nem/system-operations/"
                      f"summer-operations/2026-27-aemo-summer-outlook.pdf#page={self.page}")
        elif self.report == "archive":
            return dict(value=self.value, date=self.date, source=pv_source(self.date),
                        archiveSince="2018-03")
        else:
            year, quarter = self.report.split("Q")
            source = (f"https://www.aemo.com.au/-/media/files/major-publications/qed/{year}/"
                      f"qed-q{quarter}-{year}.pdf#page={self.page}")
        return dict(value=self.value, date=self.date, source=source)


def pv_source(day):
    year, month, _ = day.split("-")
    if day.startswith("2026-12"):
        # Weekly and current reports roll off. Replace with the December
        # MMSDM file when AEMO publishes it the following month.
        root = "https://nemweb.com.au/Reports/"
        name = "/ROOFTOP_PV/ACTUAL/PUBLIC_ROOFTOP_PV_ACTUAL_MEASUREMENT_"
        recent = {"2026-12-18": "20261218133000_0000000554708114",
                  "2026-12-20": "20261220130000_0000000555060271"}
        if day in recent:
            return root + "CURRENT" + name + recent[day] + ".zip"
        week = "20261210" if day >= "2026-12-10" else "20261203"
        return root + "ARCHIVE" + name + week + ".zip"
    return (f"https://nemweb.com.au/Data_Archive/Wholesale_Electricity/MMSDM/{year}/"
            f"MMSDM_{year}_{month}/MMSDM_Historical_Data_SQLLoader/DATA/"
            f"PUBLIC_ARCHIVE%23ROOFTOP_PV_ACTUAL%23FILE01%23{year}{month}010000.zip")


BENCHMARKS = [
    Benchmark("NEM", "demand", "high", 35796, "2009-01-29", "outlook", 16),
    Benchmark("NSW1", "demand", "high", 14744, "2011-02-01", "outlook", 16),
    # Revised from 11,144 in Q1 2025. Also confirmed in AEMO's
    # 2025 Transition Plan for System Security, p. 72.
    Benchmark("QLD1", "demand", "high", 11170, "2025-01-22", "outlook", 16),
    Benchmark("SA1", "demand", "high", 3399, "2011-01-31", "outlook", 16),
    Benchmark("TAS1", "demand", "high", 1790, "2008-07-21", "outlook", 16),
    # Q1 2026 pp. 9–10 confirms the standing high and its successor.
    Benchmark("VIC1", "demand", "high", 10576, "2009-01-29", "2026Q1", 10),
    Benchmark("VIC1", "demand", "high", 10736, "2026-01-27", "2026Q1", 9),
    Benchmark("VIC1", "demand", "low", 1504, "2025-01-01", "2025Q1", 13),
    Benchmark("VIC1", "demand", "low", 1287, "2025-12-27", "2025Q4", 11),
    Benchmark("NEM", "demand", "low", 10073, "2024-10-26", "2024Q4", 13),
    Benchmark("NEM", "demand", "low", 9666, "2025-10-04", "2025Q4", 11),
    Benchmark("NEM", "demand", "low", 9422, "2026-09-20", "2026Q3", 11),
    Benchmark("NSW1", "demand", "low", 2718, "2025-02-16", "2025Q1", 13),
    Benchmark("QLD1", "demand", "low", 3091, "2024-10-05", "2024Q4", 13),
    Benchmark("QLD1", "demand", "low", 2790, "2025-08-31", "2025Q3", 10),
    Benchmark("QLD1", "demand", "low", 2741, "2026-09-20", "2026Q3", 11),
    Benchmark("SA1", "demand", "low", -205, "2024-10-19", "2024Q4", 13),
    Benchmark("SA1", "demand", "low", -263, "2025-12-25", "outlook", 16),
    Benchmark("TAS1", "demand", "low", 728, "2024-12-25", "2024Q4", 13),
    Benchmark("TAS1", "demand", "low", 678, "2025-11-02", "2025Q4", 12),
    # Highest measured half-hour before 12 May 2025, then daily record
    # changes. The two QED confirmations retain the measured precision.
    Benchmark("NSW1", "rooftopPv", "high", 5494.452, "2024-12-24", "archive"),
    Benchmark("NSW1", "rooftopPv", "high", 5500.115, "2025-10-11", "archive"),
    Benchmark("NSW1", "rooftopPv", "high", 5549.65, "2025-10-14", "archive"),
    Benchmark("NSW1", "rooftopPv", "high", 5819.098, "2025-11-05", "archive"),
    Benchmark("NSW1", "rooftopPv", "high", 5837.032, "2025-11-12", "archive"),
    Benchmark("NSW1", "rooftopPv", "high", 5864.443, "2025-11-27", "archive"),
    Benchmark("NSW1", "rooftopPv", "high", 5959.042, "2026-09-18", "archive"),
    Benchmark("NSW1", "rooftopPv", "high", 6105.643, "2026-09-30", "archive"),
    Benchmark("NSW1", "rooftopPv", "high", 6346.252, "2026-10-09", "archive"),
    Benchmark("NSW1", "rooftopPv", "high", 6511.71, "2026-10-29", "archive"),
    Benchmark("NSW1", "rooftopPv", "high", 6640.518, "2026-12-10", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 4604.08, "2024-10-25", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 4607.4, "2025-08-30", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 4833.951, "2025-09-11", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 4951.308, "2025-10-03", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 4966.458, "2025-10-17", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 4989.373, "2025-10-20", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 5052.915, "2025-10-21", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 5063.862, "2025-10-22", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 5113.463, "2025-12-02", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 5215.569, "2026-09-15", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 5327.264, "2026-09-19", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 5380.135, "2026-09-20", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 5463.677, "2026-09-21", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 5480.845, "2026-11-05", "archive"),
    Benchmark("QLD1", "rooftopPv", "high", 5507.019, "2026-12-07", "archive"),
    Benchmark("SA1", "rooftopPv", "high", 1885.893, "2024-12-11", "archive"),
    Benchmark("SA1", "rooftopPv", "high", 1910.258, "2025-10-24", "archive"),
    Benchmark("SA1", "rooftopPv", "high", 1943.264, "2025-10-28", "archive"),
    Benchmark("SA1", "rooftopPv", "high", 1953.417, "2025-12-02", "archive"),
    Benchmark("SA1", "rooftopPv", "high", 1959.823, "2025-12-09", "archive"),
    Benchmark("SA1", "rooftopPv", "high", 1964.619, "2026-09-17", "archive"),
    Benchmark("SA1", "rooftopPv", "high", 1969.858, "2026-09-22", "archive"),
    Benchmark("SA1", "rooftopPv", "high", 2069.732, "2026-10-07", "archive"),
    Benchmark("SA1", "rooftopPv", "high", 2086.9, "2026-12-03", "archive"),
    Benchmark("SA1", "rooftopPv", "high", 2127.447, "2026-12-08", "archive"),
    Benchmark("TAS1", "rooftopPv", "high", 252.452, "2024-12-04", "archive"),
    Benchmark("TAS1", "rooftopPv", "high", 273.46, "2025-10-28", "archive"),
    Benchmark("TAS1", "rooftopPv", "high", 281.409, "2025-10-30", "archive"),
    Benchmark("TAS1", "rooftopPv", "high", 282.591, "2025-12-20", "archive"),
    Benchmark("TAS1", "rooftopPv", "high", 284.541, "2026-01-26", "archive"),
    Benchmark("TAS1", "rooftopPv", "high", 301.062, "2026-10-15", "archive"),
    Benchmark("TAS1", "rooftopPv", "high", 301.893, "2026-10-18", "archive"),
    Benchmark("TAS1", "rooftopPv", "high", 303.385, "2026-10-19", "archive"),
    Benchmark("TAS1", "rooftopPv", "high", 307.705, "2026-12-18", "archive"),
    Benchmark("TAS1", "rooftopPv", "high", 313.972, "2026-12-20", "archive"),
    Benchmark("VIC1", "rooftopPv", "high", 3670.717, "2025-01-02", "archive"),
    Benchmark("VIC1", "rooftopPv", "high", 3818.713, "2025-10-15", "archive"),
    Benchmark("VIC1", "rooftopPv", "high", 3980.037, "2025-10-28", "archive"),
    Benchmark("VIC1", "rooftopPv", "high", 4001.616, "2025-12-03", "archive"),
    Benchmark("VIC1", "rooftopPv", "high", 4021.226, "2025-12-11", "archive"),
    Benchmark("VIC1", "rooftopPv", "high", 4035.533, "2026-01-05", "archive"),
    Benchmark("VIC1", "rooftopPv", "high", 4190.823, "2026-10-07", "archive"),
    Benchmark("VIC1", "rooftopPv", "high", 4308.683, "2026-11-09", "archive"),
    Benchmark("VIC1", "rooftopPv", "high", 4358.509, "2026-12-03", "archive"),
    Benchmark("NEM", "rooftopPv", "high", 14980.471, "2024-12-12", "archive"),
    Benchmark("NEM", "rooftopPv", "high", 15099.95, "2025-10-04", "archive"),
    Benchmark("NEM", "rooftopPv", "high", 15597.061, "2025-10-15", "archive"),
    Benchmark("NEM", "rooftopPv", "high", 15617.418, "2025-11-25", "archive"),
    Benchmark("NEM", "rooftopPv", "high", 16318.964, "2025-12-03", "2025Q4", 33),
    Benchmark("NEM", "rooftopPv", "high", 16631.101, "2026-09-18", "archive"),
    Benchmark("NEM", "rooftopPv", "high", 16837.267, "2026-09-19", "archive"),
    Benchmark("NEM", "rooftopPv", "high", 16993.314, "2026-09-20", "2026Q3", 41),
    Benchmark("NEM", "rooftopPv", "high", 17487.853, "2026-10-11", "archive"),
    Benchmark("NEM", "rooftopPv", "high", 17591.873, "2026-12-03", "archive"),
    Benchmark("NEM", "rooftopPv", "high", 18073.831, "2026-12-05", "archive"),
]

# The two readings on 11 Nov contradict QED Q4 2025 pp. 11–12 (1,287 MW
# all-time low). Quarantine only the disputed slots for analysis, including
# NEM sums. Stop excluding them if the archive is corrected.
DISPUTED = {("VIC1", "2025-11-11", 16): 312, ("VIC1", "2025-11-11", 17): 321}
