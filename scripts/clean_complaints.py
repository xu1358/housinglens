import argparse
import csv
import gzip
import hashlib
import json
import re
from collections import Counter
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from download_sample import ROOT, save_json
from inspect_anomalies import load_page


COMPLAINT_FIELDS = [
    "complaint_id", "building_id", "received_date",
    "complaint_status", "complaint_status_date",
]
PROBLEM_FIELDS = [
    "problem_id", "complaint_id", "problem_status_date", "status_description",
    "problem_status", "major_category", "minor_category", "problem_duplicate_flag",
]


def text(value):
    if value is None:
        return None
    return str(value).replace("\x00", "").strip() or None


def identifier(value):
    value = text(value)
    if value is None or not re.fullmatch(r"[0-9]+", value):
        raise ValueError(f"Invalid ID: {value}")
    number = int(value)
    if not 0 < number <= 9223372036854775807:
        raise ValueError(f"ID outside BIGINT range: {value}")
    return number


def parse_date(value, field, cutoff, issues):
    value = text(value)
    if value is None:
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        issues.append(f"{field}:invalid_to_null")
        return None
    if parsed.tzinfo is not None:
        raise ValueError(f"Unexpected timezone in {field}: {value}")
    if parsed.year < 1900 or parsed.date() > cutoff:
        issues.append(f"{field}:outside_valid_range_to_null")
        return None
    return parsed


def day(value):
    return value.date().isoformat() if value else None


def checksum(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def load_buildings(run_id):
    report = json.loads(
        (ROOT / "reports" / f"clean_buildings_{run_id}.json").read_text(encoding="utf-8")
    )
    if report.get("status") != "completed" or report.get("run_id") != run_id:
        raise ValueError("A completed Building cleaning report for this run is required.")
    path = ROOT / report["output_file"]
    if checksum(path) != report["output_sha256"]:
        raise ValueError("The cleaned Building file has changed.")
    ids = set()
    with path.open(newline="", encoding="utf-8") as source:
        for row in csv.DictReader(source):
            bid = identifier(row["building_id"])
            if bid in ids:
                raise ValueError("Duplicate building_id in cleaned Building file.")
            ids.add(bid)
    if len(ids) != report["rows_written"]:
        raise ValueError("Building row count mismatch.")
    return ids


def build(manifest, folder, review_folder, quarantine_folder):
    building_ids = load_buildings(manifest["run_id"])
    info = manifest["datasets"]["complaints"]
    cutoff = datetime.fromisoformat(info["completed_at_utc"]).astimezone(
        ZoneInfo("America/New_York")
    ).date()
    complaints = {}
    conflict_ids = set()
    stats = Counter()
    issue_counts = Counter()
    last_problem = 0
    problem_tmp = folder / "problems.csv.tmp"
    complaint_tmp = folder / "complaints.csv.tmp"
    quarantine = quarantine_folder / "complaints_unmatched.jsonl.gz"
    review = review_folder / "complaint_cleaning_actions.jsonl.gz"

    with (
        problem_tmp.open("w", newline="", encoding="utf-8") as target,
        gzip.open(quarantine, "wt", encoding="utf-8") as excluded,
        gzip.open(review, "wt", encoding="utf-8") as audit,
    ):
        writer = csv.DictWriter(target, fieldnames=PROBLEM_FIELDS)
        writer.writeheader()
        for index, page in enumerate(info["pages"], 1):
            for raw in load_page(page):
                stats["source_problem_rows"] += 1
                pid = identifier(raw.get("problem_id"))
                cid = identifier(raw.get("complaint_id"))
                bid = identifier(raw.get("building_id"))
                if pid <= last_problem:
                    raise ValueError("Problem IDs are not unique and strictly increasing.")
                last_problem = pid
                if bid not in building_ids:
                    stats["quarantined_problem_rows"] += 1
                    excluded.write(json.dumps({
                        "reason": "unmatched_building_id", "record": raw
                    }, ensure_ascii=False) + "\n")
                    continue

                issues = []
                received = parse_date(raw.get("received_date"), "received_date", cutoff, issues)
                if received is None or not 2023 <= received.year <= 2025:
                    raise ValueError(f"Invalid or out-of-scope received_date for Problem {pid}.")
                cdate = parse_date(raw.get("complaint_status_date"), "complaint_status_date", cutoff, issues)
                pdate = parse_date(raw.get("problem_status_date"), "problem_status_date", cutoff, issues)
                cstatus = (text(raw.get("complaint_status")) or "").upper()
                pstatus = (text(raw.get("problem_status")) or "").upper()
                duplicate = (text(raw.get("problem_duplicate_flag")) or "").upper()
                if cstatus not in {"OPEN", "CLOSE"} or pstatus not in {"OPEN", "CLOSE"}:
                    raise ValueError(f"Unexpected status for Problem {pid}.")
                if duplicate not in {"Y", "N"}:
                    raise ValueError(f"Unexpected duplicate flag for Problem {pid}.")
                for field, value in [("complaint_status_date", cdate), ("problem_status_date", pdate)]:
                    if value is not None and value < received:
                        issues.append(f"{field}:before_received_retained")

                eligible = duplicate == "N"
                if cid in complaints:
                    old_bid, old_received, old_status, old_date, old_eligible = complaints[cid]
                    if (bid, received) != (old_bid, old_received):
                        raise ValueError(f"Conflicting building or received_date for Complaint {cid}.")
                    if (cstatus, cdate) != (old_status, old_date):
                        conflict_ids.add(cid)
                        if cdate == old_date and cstatus != old_status:
                            raise ValueError(f"Unresolved status tie for Complaint {cid}.")
                        audit.write(json.dumps({
                            "complaint_id": cid,
                            "action": "select_status_with_latest_valid_timestamp",
                            "previous_status": old_status,
                            "previous_timestamp": old_date.isoformat() if old_date else None,
                            "candidate_status": cstatus,
                            "candidate_timestamp": cdate.isoformat() if cdate else None,
                            "source_problem_id": pid,
                        }) + "\n")
                        if (old_date or datetime.min) > (cdate or datetime.min):
                            cstatus, cdate = old_status, old_date
                    eligible = eligible or old_eligible
                complaints[cid] = (bid, received, cstatus, cdate, eligible)

                writer.writerow({
                    "problem_id": pid,
                    "complaint_id": cid,
                    "problem_status_date": day(pdate),
                    "status_description": text(raw.get("status_description")),
                    "problem_status": pstatus,
                    "major_category": text(raw.get("major_category")),
                    "minor_category": text(raw.get("minor_category")),
                    "problem_duplicate_flag": duplicate,
                })
                stats["problems_written"] += 1
                stats["duplicate_flag_Y_kept" if duplicate == "Y" else "duplicate_flag_N_kept"] += 1
                if pdate is None:
                    stats["problem_status_date_null"] += 1
                if issues:
                    issue_counts.update(issues)
                    audit.write(json.dumps({"issues": issues, "record": raw}, ensure_ascii=False) + "\n")
            if index == 1 or index % 20 == 0 or index == len(info["pages"]):
                print(f"complaints: cleaned {stats['source_problem_rows']:,}/{info['downloaded_rows']:,} rows", flush=True)

    if stats["source_problem_rows"] != info["downloaded_rows"]:
        raise ValueError("Source row count mismatch.")
    if stats["source_problem_rows"] != stats["problems_written"] + stats["quarantined_problem_rows"]:
        raise ValueError("Retained and quarantined row counts do not balance.")

    with complaint_tmp.open("w", newline="", encoding="utf-8") as target:
        writer = csv.writer(target)
        writer.writerow(COMPLAINT_FIELDS)
        for cid in sorted(complaints):
            bid, received, status, status_date, eligible = complaints[cid]
            writer.writerow([cid, bid, day(received), status, day(status_date)])
            stats["complaints_written"] += 1
            stats["complaints_with_nonduplicate_problem"] += int(eligible)

    for path, key, expected in [
        (complaint_tmp, "complaint_id", stats["complaints_written"]),
        (problem_tmp, "problem_id", stats["problems_written"]),
    ]:
        count = previous = 0
        with path.open(newline="", encoding="utf-8") as source:
            for row in csv.DictReader(source):
                current = identifier(row[key])
                if current <= previous:
                    raise ValueError(f"Duplicate or unsorted key in {path.name}.")
                previous = current
                parent = int(row["building_id"] if key == "complaint_id" else row["complaint_id"])
                if parent not in (building_ids if key == "complaint_id" else complaints):
                    raise ValueError(f"Unmatched foreign key in {path.name}.")
                count += 1
        if count != expected:
            raise ValueError(f"Output row count mismatch: {path.name}")

    outputs = {}
    for name, temporary in [("complaints", complaint_tmp), ("problems", problem_tmp)]:
        destination = folder / f"{name}.csv"
        temporary.replace(destination)
        outputs[name] = {
            "file": destination.relative_to(ROOT).as_posix(),
            "rows": stats[f"{name}_written"],
            "sha256": checksum(destination),
        }
    return {
        "statistics": dict(stats),
        "resolved_status_conflict_complaints": len(conflict_ids),
        "resolved_status_examples": [
            {"complaint_id": cid, "status": complaints[cid][2], "status_date": day(complaints[cid][3])}
            for cid in sorted(conflict_ids)[:10]
        ],
        "issue_counts": dict(issue_counts),
        "outputs": outputs,
        "quarantine_file": quarantine.relative_to(ROOT).as_posix(),
        "review_file": review.relative_to(ROOT).as_posix(),
        "validation": "passed",
        "rules": {
            "dates": "Use original timestamps for comparisons; export DATE columns to match the schema. Raw files retain timestamps.",
            "duplicate_flags": "Keep Y rows; default complaint totals use distinct complaint IDs with at least one eligible N problem.",
            "status_conflicts": "Choose the latest valid status timestamp; stop on unresolved ties or conflicting building/received_date.",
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
    report_file = ROOT / "reports" / f"clean_complaints_{run_id}.json"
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
    print("Complaint and Problem cleaning completed.")
    print(f"Report: {report_file.relative_to(ROOT).as_posix()}")


if __name__ == "__main__":
    main()