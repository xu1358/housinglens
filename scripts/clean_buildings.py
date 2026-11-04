import argparse
import csv
import gzip
import hashlib
import json
import re
from collections import Counter
from decimal import Decimal, InvalidOperation
from pathlib import Path

from download_sample import ROOT, save_json
from inspect_anomalies import load_page
from inspect_relationships import diagonal_m


FIELDS = [
    "building_id", "house_number", "street_name", "boro", "zip",
    "legal_class_a", "legal_class_b", "record_status", "lifecycle",
    "latitude", "longitude",
]


def text(value):
    if value is None:
        return None
    return str(value).replace("\x00", "").strip() or None


def unit_count(value):
    value = text(value)
    if value is None:
        return None
    try:
        number = Decimal(value)
    except InvalidOperation:
        raise ValueError(f"Invalid unit count: {value}")
    if not number.is_finite() or number < 0 or number != number.to_integral_value():
        raise ValueError(f"Invalid unit count: {value}")
    if number > 2147483647:
        raise ValueError("Unit count exceeds PostgreSQL INTEGER range.")
    return int(number)


def clean_row(row):
    issues = []
    result = {"building_id": int(row["buildingid"])}
    for source, target in [("housenumber", "house_number"), ("streetname", "street_name")]:
        value = text(row.get(source))
        if value and value.upper() in {"N/A", "NULL", "UNKNOWN", "ANON"}:
            value = None
            issues.append(f"{target}:placeholder_to_null")
        elif value and re.fullmatch(r"0+", value):
            issues.append(f"{target}:zero_value_retained_for_review")
        result[target] = value
    result["boro"] = text(row.get("boro"))
    postal = text(row.get("zip"))
    if postal and not re.fullmatch(r"[0-9]{5}", postal):
        postal = None
        issues.append("zip:invalid_format_to_null")
    result["zip"] = postal
    result["legal_class_a"] = unit_count(row.get("legalclassa"))
    result["legal_class_b"] = unit_count(row.get("legalclassb"))
    result["record_status"] = text(row.get("recordstatus"))
    result["lifecycle"] = text(row.get("lifecycle"))
    result["latitude"] = result["longitude"] = None
    return result, issues


def build(manifest, folder, review_folder):
    buildings = {}
    changes = {}
    for page in manifest["datasets"]["buildings"]["pages"]:
        for raw in load_page(page):
            row, issues = clean_row(raw)
            bid = row["building_id"]
            if bid <= 0 or bid > 9223372036854775807 or bid in buildings:
                raise ValueError(f"Invalid or duplicate building_id: {bid}")
            buildings[bid] = row
            if issues:
                changes[bid] = issues
    if len(buildings) != manifest["datasets"]["buildings"]["downloaded_rows"]:
        raise ValueError("Building row count mismatch.")

    candidates = {}
    for name in ["complaints", "violations"]:
        info = manifest["datasets"][name]
        id_field = "building_id" if name == "complaints" else "buildingid"
        total = 0
        for index, page in enumerate(info["pages"], 1):
            for raw in load_page(page):
                total += 1
                bid = int(raw[id_field])
                if bid not in buildings:
                    continue
                try:
                    lat, lon = float(raw["latitude"]), float(raw["longitude"])
                except (KeyError, ValueError, TypeError):
                    continue
                if not (40.45 <= lat <= 40.95 and -74.30 <= lon <= -73.65):
                    continue
                pair = (round(lat, 6), round(lon, 6))
                if bid not in candidates:
                    candidates[bid] = Counter()
                candidates[bid][pair] += 1
            if index == 1 or index % 20 == 0 or index == len(info["pages"]):
                print(f"{name}: coordinates checked for {total:,}/{info['downloaded_rows']:,} rows", flush=True)
        if total != info["downloaded_rows"]:
            raise ValueError(f"{name}: row count mismatch.")

    stats = Counter()
    for bid, row in buildings.items():
        pairs = candidates.get(bid)
        if not pairs:
            stats["coordinates_missing"] += 1
            continue
        latitudes = [pair[0] for pair in pairs]
        longitudes = [pair[1] for pair in pairs]
        span = diagonal_m([
            min(latitudes), max(latitudes), min(longitudes), max(longitudes), 0
        ])
        if span > 100:
            stats["coordinates_withheld_over_100m"] += 1
            changes.setdefault(bid, []).append("coordinates:spread_over_100m_to_null")
            continue
        pair = min(pairs, key=lambda p: (-pairs[p], p))
        row["latitude"], row["longitude"] = pair
        stats["coordinates_assigned"] += 1
        if len(pairs) > 1:
            stats["coordinates_selected_from_multiple_pairs"] += 1
            changes.setdefault(bid, []).append("coordinates:most_frequent_pair_selected")

    output = folder / "buildings.csv"
    temporary = folder / "buildings.csv.tmp"
    with temporary.open("w", newline="", encoding="utf-8") as target:
        writer = csv.DictWriter(target, fieldnames=FIELDS)
        writer.writeheader()
        for bid in sorted(buildings):
            row = buildings[bid]
            writer.writerow(row)
            if row["legal_class_a"] is None:
                stats["legal_class_a_missing"] += 1
            elif row["legal_class_a"] == 0:
                stats["legal_class_a_zero"] += 1
            else:
                stats["valid_apartment_denominator"] += 1
            if row["zip"] is None:
                stats["zip_null"] += 1
            if row["record_status"] == "Active" and row["lifecycle"] == "Building":
                stats["active_existing_buildings"] += 1

    count = 0
    last_id = 0
    with temporary.open(newline="", encoding="utf-8") as source:
        for row in csv.DictReader(source):
            bid = int(row["building_id"])
            if bid <= last_id:
                raise ValueError("Output building IDs are not unique and sorted.")
            last_id = bid
            count += 1
    if count != len(buildings):
        raise ValueError("Output row count mismatch.")
    temporary.replace(output)

    review = review_folder / "building_cleaning_actions.jsonl.gz"
    action_counts = Counter()
    with gzip.open(review, "wt", encoding="utf-8") as target:
        for bid, issues in sorted(changes.items()):
            action_counts.update(issues)
            target.write(json.dumps({"building_id": bid, "actions": issues}) + "\n")
    with output.open("rb") as source:
        checksum = hashlib.file_digest(source, "sha256").hexdigest()
    return {
        "rows_read": len(buildings),
        "rows_written": count,
        "rows_removed": 0,
        "statistics": dict(stats),
        "action_counts": dict(action_counts),
        "output_file": output.relative_to(ROOT).as_posix(),
        "output_sha256": checksum,
        "review_file": review.relative_to(ROOT).as_posix(),
        "validation": "passed",
        "rules": {
            "null_encoding": "Empty CSV fields represent SQL NULL.",
            "coordinates": "Most frequent observed pair rounded to 6 decimals; ties use latitude then longitude. Leave NULL if the bounding-box diagonal exceeds 100m.",
            "coordinate_weight": "Each source row contributes one vote; frequency does not establish positional accuracy.",
            "units": "Preserve zero and NULL separately; calculate rates only when legal_class_a > 0.",
            "building_scope": "Retain all buildings, including inactive and non-building lifecycle records.",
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
    folder = ROOT / "data" / "cleaned" / run_id
    review_folder = ROOT / "data" / "review" / run_id
    folder.mkdir(parents=True, exist_ok=True)
    review_folder.mkdir(parents=True, exist_ok=True)
    report_file = ROOT / "reports" / f"clean_buildings_{run_id}.json"
    report = {"run_id": run_id, "status": "running"}
    save_json(report_file, report)
    try:
        report.update(build(manifest, folder, review_folder))
        report["status"] = "completed"
    except (Exception, KeyboardInterrupt) as exc:
        report["status"] = "failed"
        report["error"] = str(exc) or "Interrupted by user."
        raise
    finally:
        save_json(report_file, report)
    print("Building cleaning completed.")
    print(f"Report: {report_file.relative_to(ROOT).as_posix()}")


if __name__ == "__main__":
    main()