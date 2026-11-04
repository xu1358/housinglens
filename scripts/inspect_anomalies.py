import argparse
import gzip
import hashlib
import json
import re
from collections import Counter
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from download_sample import ROOT, save_json


DATE_FIELDS = {
    "buildings": [],
    "complaints": ["received_date", "complaint_status_date", "problem_status_date"],
    "violations": ["inspectiondate", "currentstatusdate"],
}


def inspect_record(row, name, building_ids, cutoff):
    issues = []
    if name != "buildings":
        field = "building_id" if name == "complaints" else "buildingid"
        value = str(row.get(field, "")).strip()
        if not re.fullmatch(r"[0-9]+", value):
            issues.append("invalid_building_id")
        elif int(value) not in building_ids:
            issues.append("unmatched_building_id")

    zip_field = "post_code" if name == "complaints" else "zip"
    value = row.get(zip_field)
    if value is not None and str(value).strip():
        if not re.fullmatch(r"[0-9]{5}", str(value).strip()):
            issues.append("invalid_zip_format")

    address_fields = (
        ["house_number", "street_name"] if name == "complaints"
        else ["housenumber", "streetname"]
    )
    for field in address_fields:
        if str(row.get(field, "")).strip().upper() in {"0", "UNKNOWN", "N/A", "NULL"}:
            issues.append(f"{field}:possible_placeholder")

    parsed = {}
    for field in DATE_FIELDS[name]:
        value = row.get(field)
        if value is None or not str(value).strip():
            continue
        try:
            date = datetime.fromisoformat(str(value)).replace(tzinfo=None)
        except ValueError:
            issues.append(f"{field}:unparseable")
            continue
        parsed[field] = date
        # Review thresholds only; the source values are not changed here.
        if date.year < 1900:
            issues.append(f"{field}:before_1900")
        if date.date() > cutoff:
            issues.append(f"{field}:after_extraction_date")

    base_field = "received_date" if name == "complaints" else "inspectiondate"
    if base_field in parsed:
        for field in DATE_FIELDS[name]:
            if field != base_field and field in parsed:
                if parsed[field] < parsed[base_field]:
                    issues.append(f"{field}:before_{base_field}")

    return issues


def load_page(page):
    content = (ROOT / page["file"]).read_bytes()
    if hashlib.sha256(content).hexdigest() != page["sha256"]:
        raise ValueError(f"Checksum mismatch: {page['file']}")
    rows = json.loads(gzip.decompress(content))
    if len(rows) != page["rows"]:
        raise ValueError(f"Row count mismatch: {page['file']}")
    return rows


def inspect_dataset(name, info, key, building_ids, folder):
    cutoff = datetime.fromisoformat(info["completed_at_utc"]).astimezone(
        ZoneInfo("America/New_York")
    ).date()
    output = folder / f"{name}_review.jsonl.gz"
    counts = Counter()
    examples = {}
    total = 0
    flagged = 0
    example_fields = [
        key, "complaint_id", "building_id", "buildingid", "class",
        "violationstatus", "currentstatus", "complaint_status", "problem_status",
        "received_date", "complaint_status_date", "problem_status_date",
        "inspectiondate", "currentstatusdate", "zip", "post_code",
        "housenumber", "streetname", "house_number", "street_name",
    ]

    with gzip.open(output, "wt", encoding="utf-8") as target:
        for index, page in enumerate(info["pages"], start=1):
            for row in load_page(page):
                if name == "buildings":
                    building_ids.add(int(row["buildingid"]))
                issues = inspect_record(row, name, building_ids, cutoff)
                total += 1
                if issues:
                    flagged += 1
                    counts.update(issues)
                    target.write(json.dumps({"issues": issues, "record": row}, ensure_ascii=False) + "\n")
                    for issue in issues:
                        sample = examples.setdefault(issue, [])
                        if len(sample) < 5:
                            sample.append({field: row[field] for field in example_fields if field in row})
            if index == 1 or index % 20 == 0 or index == len(info["pages"]):
                print(f"{name}: reviewed {total:,}/{info['downloaded_rows']:,} rows", flush=True)

    if total != info["downloaded_rows"]:
        raise ValueError(f"{name}: total row count mismatch.")
    return {
        "rows_checked": total,
        "rows_flagged": flagged,
        "extraction_date_local": cutoff.isoformat(),
        "issue_counts": dict(counts),
        "examples": examples,
        "review_file": output.relative_to(ROOT).as_posix(),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    manifest = json.loads((ROOT / args.manifest).read_text(encoding="utf-8"))
    if manifest.get("mode") != "full" or manifest.get("status") != "completed":
        raise ValueError("A completed full download report is required.")
    run_id = manifest["run_id"]
    folder = ROOT / "data" / "review" / run_id
    folder.mkdir(parents=True, exist_ok=True)
    output = ROOT / "reports" / f"anomaly_review_{run_id}.json"
    report = {"run_id": run_id, "status": "running", "datasets": {}}
    save_json(output, report)
    building_ids = set()
    try:
        for name in ["buildings", "complaints", "violations"]:
            info = manifest["datasets"][name]
            if info["status"] != "completed":
                raise ValueError(f"{name}: download is incomplete.")
            key = manifest["config"]["datasets"][name]["primary_key"]
            report["datasets"][name] = inspect_dataset(name, info, key, building_ids, folder)
            save_json(output, report)
        report["status"] = "completed"
    except (Exception, KeyboardInterrupt) as exc:
        report["status"] = "failed"
        report["error"] = str(exc) or "Interrupted by user."
        raise
    finally:
        save_json(output, report)
    print("Anomaly review completed.")
    print(f"Report: {output.relative_to(ROOT).as_posix()}")


if __name__ == "__main__":
    main()