import argparse
import csv
import hashlib
import json
import math
import re
from collections import Counter
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from download_sample import ROOT, save_json


SCHEMAS = {
    "buildings": {
        "building_id": "id", "house_number": 20, "street_name": 100,
        "boro": 50, "zip": 10, "legal_class_a": "int", "legal_class_b": "int",
        "record_status": 20, "lifecycle": 30, "latitude": "float", "longitude": "float",
    },
    "complaints": {
        "complaint_id": "id", "building_id": "id", "received_date": "date",
        "complaint_status": 50, "complaint_status_date": "date",
    },
    "problems": {
        "problem_id": "id", "complaint_id": "id", "problem_status_date": "date",
        "status_description": "text", "problem_status": 50,
        "major_category": 100, "minor_category": 100, "problem_duplicate_flag": 1,
    },
    "violations": {
        "violation_id": "id", "building_id": "id", "violation_class": 10,
        "inspection_date": "date", "nov_description": "text", "current_status": 50,
        "current_status_date": "date", "violation_status": 10,
    },
}
ENUMS = {
    "boro": {"MANHATTAN", "BRONX", "BROOKLYN", "QUEENS", "STATEN ISLAND"},
    "record_status": {"Active", "Inactive", "Pending"},
    "lifecycle": {"Building", "Demolished", "Land", "Planned", "Undetermined", "UnderConstruction"},
    "complaint_status": {"OPEN", "CLOSE"},
    "problem_status": {"OPEN", "CLOSE"},
    "problem_duplicate_flag": {"Y", "N"},
    "violation_class": {"A", "B", "C", "I"},
    "violation_status": {"Open", "Close"},
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_report(path, run_id):
    report = json.loads(path.read_text(encoding="utf-8"))
    require(report.get("status") == "completed", f"Incomplete report: {path.name}")
    require(report.get("run_id") == run_id, f"Run ID mismatch: {path.name}")
    return report


def validate_values(row, schema, cutoff):
    parsed = {}
    for field, kind in schema.items():
        value = row[field]
        if value == "":
            require(kind != "id" and field not in ENUMS and field != "received_date",
                    f"Required field is empty: {field}")
            parsed[field] = None
            continue
        require("\x00" not in value and value == value.strip(), f"Unclean text: {field}")
        if kind in ("id", "int"):
            require(re.fullmatch(r"[0-9]+", value), f"Invalid integer: {field}")
            number = int(value)
            low, high = (1, 9223372036854775807) if kind == "id" else (0, 2147483647)
            require(low <= number <= high, f"Integer outside range: {field}")
            parsed[field] = number
        elif kind == "date":
            require(re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value), f"Invalid DATE format: {field}")
            parsed[field] = date.fromisoformat(value)
            require(date(1900, 1, 1) <= parsed[field] <= cutoff, f"Date outside range: {field}")
        elif kind == "float":
            parsed[field] = float(value)
            require(math.isfinite(parsed[field]), f"Non-finite coordinate: {field}")
        else:
            if isinstance(kind, int):
                require(len(value) <= kind, f"Text exceeds VARCHAR({kind}): {field}")
            parsed[field] = value
        if field in ENUMS:
            require(value in ENUMS[field], f"Unexpected category: {field}={value}")
    return parsed


def validate(manifest):
    run_id = manifest["run_id"]
    reports = {
        name: read_report(ROOT / "reports" / f"clean_{name}_{run_id}.json", run_id)
        for name in ["buildings", "complaints", "violations"]
    }
    b, c, v = (reports[name] for name in ["buildings", "complaints", "violations"])
    files = {
        "buildings": {"file": b["output_file"], "sha256": b["output_sha256"], "rows": b["rows_written"]},
        "complaints": c["outputs"]["complaints"],
        "problems": c["outputs"]["problems"],
        "violations": {"file": v["output_file"], "sha256": v["output_sha256"], "rows": v["statistics"]["rows_written"]},
    }
    buildings = set()
    complaints = {}
    eligible_complaints = set()
    open_c_buildings = set()
    tables = {}
    totals = Counter()

    for name, schema in SCHEMAS.items():
        metadata = files[name]
        path = ROOT / metadata["file"]
        print(f"Validating {name}...", flush=True)
        with path.open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        require(digest == metadata["sha256"], f"File changed after cleaning: {path.name}")
        source_name = "complaints" if name == "problems" else name
        cutoff = datetime.fromisoformat(
            manifest["datasets"][source_name]["completed_at_utc"]
        ).astimezone(ZoneInfo("America/New_York")).date()
        missing = Counter()
        max_lengths = Counter()
        count = previous = 0
        key = next(iter(schema))
        with path.open(newline="", encoding="utf-8") as source:
            reader = csv.DictReader(source)
            require(reader.fieldnames == list(schema), f"Unexpected columns: {name}")
            for row in reader:
                count += 1
                require(None not in row and all(x is not None for x in row.values()), f"Malformed CSV row: {name}:{count}")
                try:
                    item = validate_values(row, schema, cutoff)
                except ValueError as exc:
                    raise ValueError(f"{name}, row {count}, ID {row.get(key)}: {exc}") from exc
                require(item[key] > previous, f"Duplicate or unsorted primary key: {name}:{item[key]}")
                previous = item[key]
                for field, value in row.items():
                    missing[field] += value == ""
                    max_lengths[field] = max(max_lengths[field], len(value))

                if name == "buildings":
                    buildings.add(item[key])
                    postal = item["zip"]
                    require(postal is None or re.fullmatch(r"[0-9]{5}", postal), "Invalid ZIP format.")
                    lat, lon = item["latitude"], item["longitude"]
                    require((lat is None) == (lon is None), "Incomplete coordinate pair.")
                    if lat is not None:
                        require(40.45 <= lat <= 40.95 and -74.30 <= lon <= -73.65, "Coordinate outside screening box.")
                        totals["buildings_with_coordinates"] += 1
                    totals["valid_apartment_denominator"] += (item["legal_class_a"] or 0) > 0
                elif name == "complaints":
                    require(item["building_id"] in buildings, "Complaint references missing Building.")
                    require(2023 <= item["received_date"].year <= 2025, "Complaint outside analysis period.")
                    complaints[item[key]] = False
                elif name == "problems":
                    cid = item["complaint_id"]
                    require(cid in complaints, "Problem references missing Complaint.")
                    complaints[cid] = True
                    flag = item["problem_duplicate_flag"]
                    totals[f"problem_flag_{flag}"] += 1
                    if flag == "N":
                        eligible_complaints.add(cid)
                else:
                    require(item["building_id"] in buildings, "Violation references missing Building.")
                    inspection = item["inspection_date"]
                    historical = inspection is not None and 2023 <= inspection.year <= 2025
                    require(historical or item["violation_status"] == "Open", "Violation outside retained scope.")
                    if historical:
                        totals[f"violations_{inspection.year}"] += 1
                    if item["violation_class"] == "C" and item["violation_status"] == "Open":
                        totals["open_class_c"] += 1
                        totals["open_class_c_with_null_inspection"] += inspection is None
                        open_c_buildings.add(item["building_id"])
                if count % 250000 == 0:
                    print(f"{name}: validated {count:,} rows", flush=True)
        require(count == metadata["rows"], f"Row count mismatch: {name}")
        tables[name] = {
            "rows": count, "file": metadata["file"], "sha256": digest,
            "null_counts": dict(missing), "max_text_lengths": dict(max_lengths),
        }

    require(all(complaints.values()), "A Complaint has no associated Problem.")
    checks = [
        (len(buildings), manifest["datasets"]["buildings"]["downloaded_rows"]),
        (tables["problems"]["rows"] + c["statistics"].get("quarantined_problem_rows", 0), manifest["datasets"]["complaints"]["downloaded_rows"]),
        (tables["violations"]["rows"] + v["statistics"].get("quarantined_rows", 0), manifest["datasets"]["violations"]["downloaded_rows"]),
        (totals["buildings_with_coordinates"], b["statistics"]["coordinates_assigned"]),
        (totals["valid_apartment_denominator"], b["statistics"]["valid_apartment_denominator"]),
        (len(eligible_complaints), c["statistics"]["complaints_with_nonduplicate_problem"]),
        (totals["problem_flag_Y"], c["statistics"].get("duplicate_flag_Y_kept", 0)),
        (totals["problem_flag_N"], c["statistics"].get("duplicate_flag_N_kept", 0)),
        (totals["open_class_c"], v["statistics"]["open_class_c_kept"]),
        (totals["open_class_c"] + v["statistics"].get("quarantined_open_class_c", 0), v["statistics"]["source_open_class_c"]),
        (len(open_c_buildings), v["buildings_with_open_class_c"]),
        (totals["open_class_c_with_null_inspection"], v["statistics"].get("open_class_c_with_null_inspection_date", 0)),
    ]
    for year in ["2023", "2024", "2025"]:
        checks.append((totals[f"violations_{year}"], v["historical_year_counts"].get(year, 0)))
    for index, (actual, expected) in enumerate(checks, 1):
        require(actual == expected, f"Reconciliation check {index} failed: {actual} != {expected}")
    return {
        "tables": tables, "metrics": dict(totals),
        "complaints_with_nonduplicate_problem": len(eligible_complaints),
        "buildings_with_open_class_c": len(open_c_buildings),
        "checks_passed": [
            "File hashes and column order", "Types, required fields, lengths and categories",
            "Primary keys and foreign keys", "Date scope and coordinate pairs",
            "Complaint-to-Problem coverage", "Source/output count reconciliation",
            "Duplicate flags and Open Class C retention",
        ],
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    manifest = json.loads((ROOT / args.manifest).read_text(encoding="utf-8"))
    require(manifest.get("mode") == "full" and manifest.get("status") == "completed", "A completed full download report is required.")
    output = ROOT / "reports" / f"final_validation_{manifest['run_id']}.json"
    report = {"run_id": manifest["run_id"], "status": "running"}
    save_json(output, report)
    try:
        report.update(validate(manifest))
        report["status"] = "completed"
    except (Exception, KeyboardInterrupt) as exc:
        report["status"] = "failed"
        report["error"] = str(exc) or "Interrupted by user."
        raise
    finally:
        save_json(output, report)
    print("Final validation completed.")
    print(f"Report: {output.relative_to(ROOT).as_posix()}")


if __name__ == "__main__":
    main()