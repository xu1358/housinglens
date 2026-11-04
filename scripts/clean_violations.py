import argparse
import csv
import gzip
import json
from collections import Counter
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from download_sample import ROOT, save_json
from inspect_anomalies import load_page
from clean_complaints import checksum, day, identifier, load_buildings, parse_date, text


FIELDS = [
    "violation_id", "building_id", "violation_class", "inspection_date",
    "nov_description", "current_status", "current_status_date", "violation_status",
]


def build(manifest, folder, review_folder, quarantine_folder):
    building_ids = load_buildings(manifest["run_id"])
    info = manifest["datasets"]["violations"]
    cutoff = datetime.fromisoformat(info["completed_at_utc"]).astimezone(
        ZoneInfo("America/New_York")
    ).date()
    stats = Counter()
    issues_total = Counter()
    classes = Counter()
    statuses = Counter()
    historical_years = Counter()
    open_c_buildings = set()
    temporary = folder / "violations.csv.tmp"
    output = folder / "violations.csv"
    review = review_folder / "violation_cleaning_actions.jsonl.gz"
    quarantine = quarantine_folder / "violations_unmatched.jsonl.gz"
    previous = 0

    with (
        temporary.open("w", newline="", encoding="utf-8") as target,
        gzip.open(review, "wt", encoding="utf-8") as audit,
        gzip.open(quarantine, "wt", encoding="utf-8") as excluded,
    ):
        writer = csv.DictWriter(target, fieldnames=FIELDS)
        writer.writeheader()
        for index, page in enumerate(info["pages"], 1):
            for raw in load_page(page):
                stats["source_rows"] += 1
                vid = identifier(raw.get("violationid"))
                bid = identifier(raw.get("buildingid"))
                if vid <= previous:
                    raise ValueError("Violation IDs are not unique and strictly increasing.")
                previous = vid
                severity = (text(raw.get("class")) or "").upper()
                status = (text(raw.get("violationstatus")) or "").title()
                if severity not in {"A", "B", "C", "I"}:
                    raise ValueError(f"Unexpected class for Violation {vid}.")
                if status not in {"Open", "Close"}:
                    raise ValueError(f"Unexpected violation status for Violation {vid}.")
                open_c = severity == "C" and status == "Open"
                stats["source_open_class_c"] += int(open_c)
                if bid not in building_ids:
                    stats["quarantined_rows"] += 1
                    stats["quarantined_open_class_c"] += int(open_c)
                    excluded.write(json.dumps({
                        "reason": "unmatched_building_id", "record": raw
                    }, ensure_ascii=False) + "\n")
                    continue

                issues = []
                inspection = parse_date(raw.get("inspectiondate"), "inspectiondate", cutoff, issues)
                current_date = parse_date(raw.get("currentstatusdate"), "currentstatusdate", cutoff, issues)
                historical = inspection is not None and 2023 <= inspection.year <= 2025
                if not historical and status != "Open":
                    raise ValueError(f"Closed Violation {vid} is outside the analysis period.")
                if inspection is not None and current_date is not None and current_date < inspection:
                    issues.append("currentstatusdate:before_inspection_retained")

                description = text(raw.get("novdescription"))
                if description is not None and description != raw.get("novdescription"):
                    issues.append("novdescription:whitespace_or_null_character_cleaned")
                writer.writerow({
                    "violation_id": vid,
                    "building_id": bid,
                    "violation_class": severity,
                    "inspection_date": day(inspection),
                    "nov_description": description,
                    "current_status": text(raw.get("currentstatus")),
                    "current_status_date": day(current_date),
                    "violation_status": status,
                })
                stats["rows_written"] += 1
                stats["inspection_date_null"] += int(inspection is None)
                stats["current_status_date_null"] += int(current_date is None)
                stats["nov_description_null"] += int(description is None)
                stats["open_class_c_kept"] += int(open_c)
                classes[severity] += 1
                statuses[status] += 1
                if historical:
                    historical_years[str(inspection.year)] += 1
                else:
                    stats["open_rows_outside_historical_period_or_unknown_date"] += 1
                if open_c:
                    open_c_buildings.add(bid)
                    stats["open_class_c_with_null_inspection_date"] += int(inspection is None)
                if issues:
                    issues_total.update(issues)
                    audit.write(json.dumps({"issues": issues, "record": raw}, ensure_ascii=False) + "\n")
            if index == 1 or index % 20 == 0 or index == len(info["pages"]):
                print(f"violations: cleaned {stats['source_rows']:,}/{info['downloaded_rows']:,} rows", flush=True)

    if stats["source_rows"] != info["downloaded_rows"]:
        raise ValueError("Source row count mismatch.")
    if stats["source_rows"] != stats["rows_written"] + stats["quarantined_rows"]:
        raise ValueError("Retained and quarantined row counts do not balance.")
    if stats["source_open_class_c"] != stats["open_class_c_kept"] + stats["quarantined_open_class_c"]:
        raise ValueError("Open Class C counts do not balance.")

    count = previous = open_c_count = 0
    with temporary.open(newline="", encoding="utf-8") as source:
        for row in csv.DictReader(source):
            vid = identifier(row["violation_id"])
            if vid <= previous:
                raise ValueError("Output violation IDs are not unique and sorted.")
            if identifier(row["building_id"]) not in building_ids:
                raise ValueError("Unmatched building in output.")
            previous = vid
            count += 1
            open_c_count += row["violation_class"] == "C" and row["violation_status"] == "Open"
    if count != stats["rows_written"] or open_c_count != stats["open_class_c_kept"]:
        raise ValueError("Output row or Open Class C count mismatch.")
    temporary.replace(output)
    return {
        "statistics": dict(stats),
        "class_counts": dict(classes),
        "violation_status_counts": dict(statuses),
        "historical_year_counts": dict(sorted(historical_years.items())),
        "buildings_with_open_class_c": len(open_c_buildings),
        "issue_counts": dict(issues_total),
        "output_file": output.relative_to(ROOT).as_posix(),
        "output_sha256": checksum(output),
        "review_file": review.relative_to(ROOT).as_posix(),
        "quarantine_file": quarantine.relative_to(ROOT).as_posix(),
        "validation": "passed",
        "rules": {
            "dates": "Invalid dates become NULL with original records saved for review; date-order anomalies are retained and flagged.",
            "open_status": "Retain matched Open violations even when inspection_date is NULL or outside 2023-2025.",
            "historical_metrics": "Filter valid inspection_date to 2023-2025; Open Class C screening has no inspection-date filter.",
            "description": "Trim outer whitespace and remove null characters; preserve wording and do not truncate.",
            "null_encoding": "Empty CSV fields represent SQL NULL.",
        },
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    manifest = json.loads((ROOT / args.manifest).read_text(encoding="utf-8"))
    if manifest.get("mode") != "full" or manifest.get("status") != "completed":
        raise ValueError("A completed full download report is required.")
    run_id = manifest["run_id"]
    folders = [ROOT / "data" / kind / run_id for kind in ["cleaned", "review", "quarantine"]]
    for folder in folders:
        folder.mkdir(parents=True, exist_ok=True)
    report_file = ROOT / "reports" / f"clean_violations_{run_id}.json"
    report = {"run_id": run_id, "status": "running"}
    save_json(report_file, report)
    try:
        report.update(build(manifest, *folders))
        report["status"] = "completed"
    except (Exception, KeyboardInterrupt) as exc:
        report["status"] = "failed"
        report["error"] = str(exc) or "Interrupted by user."
        raise
    finally:
        save_json(report_file, report)
    print("Violation cleaning completed.")
    print(f"Report: {report_file.relative_to(ROOT).as_posix()}")


if __name__ == "__main__":
    main()