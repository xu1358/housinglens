import argparse
import csv
import gzip
import json
import math
from collections import Counter
from datetime import datetime
from pathlib import Path

from download_sample import ROOT, save_json
from inspect_anomalies import load_page


COMPLAINT_FIELDS = (
    "building_id", "received_date", "complaint_status", "complaint_status_date"
)


def normalize(field, value):
    text = "" if value is None else str(value).strip()
    if not text:
        return None
    if field.endswith("_date"):
        return datetime.fromisoformat(text).isoformat()
    if field.endswith("_id"):
        return str(int(text))
    return text


def add_coordinate(row, name, building_ids, bounds):
    field = "building_id" if name == "complaints" else "buildingid"
    building_id = int(row[field])
    if building_id not in building_ids:
        return "unmatched_building"
    lat, lon = row.get("latitude"), row.get("longitude")
    if lat is None or lon is None or not str(lat).strip() or not str(lon).strip():
        return "missing_coordinate"
    try:
        lat, lon = float(lat), float(lon)
    except (ValueError, TypeError):
        return "invalid_coordinate"
    if not math.isfinite(lat) or not math.isfinite(lon):
        return "invalid_coordinate"
    if not (40.45 <= lat <= 40.95 and -74.30 <= lon <= -73.65):
        return "outside_screening_box"
    lat, lon = round(lat, 6), round(lon, 6)
    if building_id not in bounds:
        bounds[building_id] = [lat, lat, lon, lon, 1]
    else:
        b = bounds[building_id]
        b[0], b[1] = min(b[0], lat), max(b[1], lat)
        b[2], b[3] = min(b[2], lon), max(b[3], lon)
        b[4] += 1
    return "used"


def diagonal_m(bounds):
    lat_min, lat_max, lon_min, lon_max, _ = bounds
    mean_lat = math.radians((lat_min + lat_max) / 2)
    dy = math.radians(lat_max - lat_min)
    dx = math.radians(lon_max - lon_min) * math.cos(mean_lat)
    return 6371000 * math.hypot(dx, dy)


def inspect(manifest, folder):
    building_ids = set()
    for page in manifest["datasets"]["buildings"]["pages"]:
        building_ids.update(int(row["buildingid"]) for row in load_page(page))

    first = {}
    conflicts = set()
    field_conflicts = {field: set() for field in COMPLAINT_FIELDS}
    conflict_examples = []
    bounds = {}
    coordinate_counts = {}
    row_counts = {}
    conflicting_rows = 0
    conflict_file = folder / "complaint_conflicts.jsonl.gz"

    with gzip.open(conflict_file, "wt", encoding="utf-8") as target:
        for name in ["complaints", "violations"]:
            info = manifest["datasets"][name]
            counts = Counter()
            total = 0
            for index, page in enumerate(info["pages"], start=1):
                for row in load_page(page):
                    total += 1
                    counts[add_coordinate(row, name, building_ids, bounds)] += 1
                    if name != "complaints":
                        continue
                    cid = normalize("complaint_id", row.get("complaint_id"))
                    if cid is None:
                        raise ValueError("Missing complaint_id.")
                    values = tuple(normalize(f, row.get(f)) for f in COMPLAINT_FIELDS)
                    if cid not in first:
                        first[cid] = values
                        continue
                    previous = first[cid]
                    different = [
                        f for f, a, b in zip(COMPLAINT_FIELDS, previous, values) if a != b
                    ]
                    if different:
                        conflicting_rows += 1
                        conflicts.add(cid)
                        for field in different:
                            field_conflicts[field].add(cid)
                        item = {
                            "complaint_id": cid,
                            "problem_id": row["problem_id"],
                            "different_fields": different,
                            "first_values": dict(zip(COMPLAINT_FIELDS, previous)),
                            "current_values": dict(zip(COMPLAINT_FIELDS, values)),
                        }
                        target.write(json.dumps(item) + "\n")
                        if len(conflict_examples) < 10:
                            conflict_examples.append(item)
                if index == 1 or index % 20 == 0 or index == len(info["pages"]):
                    print(f"{name}: checked {total:,}/{info['downloaded_rows']:,} rows", flush=True)
            if total != info["downloaded_rows"]:
                raise ValueError(f"{name}: row count mismatch.")
            coordinate_counts[name] = dict(counts)
            row_counts[name] = total

    spread_file = folder / "coordinate_spread.csv"
    varied = large = 0
    coordinate_examples = []
    with spread_file.open("w", newline="", encoding="utf-8") as target:
        writer = csv.writer(target)
        writer.writerow([
            "building_id", "min_latitude", "max_latitude", "min_longitude",
            "max_longitude", "coordinate_rows", "bbox_diagonal_m"
        ])
        for building_id, b in sorted(bounds.items()):
            span = diagonal_m(b)
            varied += span > 0
            if span > 100:
                large += 1
                writer.writerow([building_id, *b, round(span, 1)])
                if len(coordinate_examples) < 10:
                    coordinate_examples.append({
                        "building_id": building_id,
                        "bbox_diagonal_m": round(span, 1),
                    })

    return {
        "rows_checked": row_counts,
        "complaints": {
            "distinct_complaint_ids": len(first),
            "conflicting_complaint_ids": len(conflicts),
            "rows_different_from_first": conflicting_rows,
            "conflicting_ids_by_field": {f: len(ids) for f, ids in field_conflicts.items()},
            "examples": conflict_examples,
            "review_file": conflict_file.relative_to(ROOT).as_posix(),
        },
        "coordinates": {
            "row_counts_by_source": coordinate_counts,
            "buildings_with_coordinates": len(bounds),
            "buildings_without_usable_coordinates": len(building_ids) - len(bounds),
            "buildings_with_multiple_coordinate_pairs": varied,
            "buildings_with_bbox_diagonal_over_100m": large,
            "examples": coordinate_examples,
            "review_file": spread_file.relative_to(ROOT).as_posix(),
            "note": "Coordinates rounded to 6 decimals; 100m bounding-box diagonal is a review threshold, not an error rule.",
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
    folder = ROOT / "data" / "review" / run_id
    folder.mkdir(parents=True, exist_ok=True)
    output = ROOT / "reports" / f"relationship_review_{run_id}.json"
    report = {"run_id": run_id, "status": "running"}
    save_json(output, report)
    try:
        report.update(inspect(manifest, folder))
        report["status"] = "completed"
    except (Exception, KeyboardInterrupt) as exc:
        report["status"] = "failed"
        report["error"] = str(exc) or "Interrupted by user."
        raise
    finally:
        save_json(output, report)
    print("Relationship review completed.")
    print(f"Report: {output.relative_to(ROOT).as_posix()}")


if __name__ == "__main__":
    main()