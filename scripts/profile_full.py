import argparse
import gzip
import hashlib
import json
from collections import Counter
from pathlib import Path

import pandas as pd

from download_sample import ROOT, save_json
from download_full import check_ids
from profile_sample import (
    CATEGORY_COLUMNS,
    DATE_COLUMNS,
    missing_mask,
    profile_categories,
    profile_dates,
    profile_unit_counts,
    text_column,
)


EXPECTED_COLUMNS = {
    "buildings": [
        "buildingid",
        "housenumber",
        "streetname",
        "boro",
        "zip",
        "legalclassa",
        "legalclassb",
        "recordstatus",
        "lifecycle",
    ],
    "complaints": [
        "problem_id",
        "complaint_id",
        "building_id",
        "received_date",
        "complaint_status",
        "complaint_status_date",
        "problem_status",
        "problem_status_date",
        "status_description",
        "major_category",
        "minor_category",
        "problem_duplicate_flag",
        "latitude",
        "longitude",
    ],
    "violations": [
        "violationid",
        "buildingid",
        "class",
        "inspectiondate",
        "novdescription",
        "currentstatus",
        "currentstatusdate",
        "violationstatus",
        "latitude",
        "longitude",
    ],
}


def add_counts(target, values):
    for key, value in values.items():
        target[key] = target.get(key, 0) + int(value)


def update_columns(result, df):
    columns = set(result["columns"]) | set(df.columns)

    for column in sorted(columns):
        # A newly observed column was missing from all earlier batches.
        stats = result["columns"].setdefault(
            column,
            {
                "missing_or_blank": result["rows"],
                "leading_or_trailing_spaces": 0,
                "contains_null_character": 0,
                "max_text_length": 0,
            },
        )

        values = text_column(df, column)
        missing = missing_mask(values)
        present = values[~missing]

        add_counts(
            stats,
            {
                "missing_or_blank": missing.sum(),
                "leading_or_trailing_spaces": (
                    present.ne(present.str.strip()).sum()
                ),
                "contains_null_character": (
                    present.str.contains("\x00", regex=False).sum()
                ),
            },
        )

        if not present.empty:
            stats["max_text_length"] = max(
                stats["max_text_length"],
                int(present.str.len().max()),
            )


def update_dates(result, df, name):
    batch_results = profile_dates(df, DATE_COLUMNS[name])

    for column, batch in batch_results.items():
        stats = result["dates"].setdefault(
            column,
            {
                "missing_or_blank": 0,
                "invalid_nonblank": 0,
                "earliest": None,
                "latest": None,
            },
        )

        add_counts(
            stats,
            {
                "missing_or_blank": batch["missing_or_blank"],
                "invalid_nonblank": batch["invalid_nonblank"],
            },
        )

        for key, choose in [("earliest", min), ("latest", max)]:
            if batch[key] is not None:
                if stats[key] is None:
                    stats[key] = batch[key]
                else:
                    stats[key] = choose(stats[key], batch[key])


def update_categories(result, df, name):
    batch_results = profile_categories(df, CATEGORY_COLUMNS[name])

    for column, batch in batch_results.items():
        stats = result["categories"].setdefault(
            column,
            {
                "missing_or_blank": 0,
                "counts": {},
            },
        )

        stats["missing_or_blank"] += batch["missing_or_blank"]
        add_counts(stats["counts"], batch["counts"])


def check_building_links(df, column, building_ids):
    values = text_column(df, column)
    missing = missing_mask(values)
    valid = values.str.fullmatch(r"[0-9]+").fillna(False)

    ids = values[valid].map(int)
    unmatched = ids[~ids.isin(building_ids)]

    counts = {
        "missing_building_id": int(missing.sum()),
        "invalid_nonblank_building_id": int(
            (~missing & ~valid).sum()
        ),
        "unmatched_rows": len(unmatched),
    }

    return counts, set(unmatched.tolist())


def check_coordinates(df):
    lat_text = text_column(df, "latitude")
    lon_text = text_column(df, "longitude")

    lat_missing = missing_mask(lat_text)
    lon_missing = missing_mask(lon_text)

    lat = pd.to_numeric(
        lat_text.mask(lat_missing),
        errors="coerce",
    )
    lon = pd.to_numeric(
        lon_text.mask(lon_missing),
        errors="coerce",
    )

    parsed = lat.notna() & lon.notna()
    world = lat.between(-90, 90) & lon.between(-180, 180)

    # This bounding box is a screening check, not a NYC boundary test.
    nyc_box = (
        lat.between(40.45, 40.95)
        & lon.between(-74.30, -73.65)
    )

    non_numeric = (
        (~lat_missing & lat.isna())
        | (~lon_missing & lon.isna())
    )

    return {
        "missing_either_coordinate": int(
            (lat_missing | lon_missing).sum()
        ),
        "non_numeric_nonblank": int(non_numeric.sum()),
        "outside_world_range": int((parsed & ~world).sum()),
        "outside_nyc_screening_box": int(
            (parsed & world & ~nyc_box).sum()
        ),
    }


def check_time_scope(df, name):
    column = (
        "received_date"
        if name == "complaints"
        else "inspectiondate"
    )

    dates = pd.to_datetime(
        text_column(df, column),
        format="ISO8601",
        errors="coerce",
    )

    in_period = (
        dates.ge("2023-01-01")
        & dates.lt("2026-01-01")
    )
    eligible = in_period

    if name == "violations":
        is_open = (
            text_column(df, "violationstatus")
            .eq("Open")
            .fillna(False)
        )
        eligible = in_period | is_open

    years = dates.dt.year.dropna().astype(int).astype(str)

    return int((~eligible).sum()), dict(Counter(years))


def profile_dataset(name, info, key, building_ids):
    result = {
        "rows": 0,
        "columns": {},
        "dates": {},
        "categories": {},
        "building_links": {},
        "coordinates": {},
        "year_counts": {},
        "rows_outside_download_scope": 0,
        "zip_checks": {},
        "address_checks": {},
    }

    observed = set()
    unmatched_ids = set()
    previous = None

    for index, page in enumerate(info["pages"], start=1):
        path = ROOT / page["file"]
        compressed = path.read_bytes()

        if hashlib.sha256(compressed).hexdigest() != page["sha256"]:
            raise ValueError(
                f"Checksum mismatch: {page['file']}"
            )

        records = json.loads(gzip.decompress(compressed))

        if len(records) != page["rows"] or not records:
            raise ValueError(
                f"Unexpected row count: {page['file']}"
            )

        ids = check_ids(records, key, previous)

        if (
            ids[0] != page["first_id"]
            or ids[-1] != page["last_id"]
        ):
            raise ValueError(
                f"ID range mismatch: {page['file']}"
            )

        previous = ids[-1]

        df = pd.DataFrame(records)
        observed.update(df.columns)

        update_columns(result, df)
        update_dates(result, df, name)
        update_categories(result, df, name)

        if name == "buildings":
            building_ids.update(ids)

            for column, counts in profile_unit_counts(df).items():
                target = (
                    result.setdefault("unit_counts", {})
                    .setdefault(column, {})
                )
                add_counts(target, counts)

        else:
            link_column = (
                "building_id"
                if name == "complaints"
                else "buildingid"
            )

            counts, unmatched = check_building_links(
                df,
                link_column,
                building_ids,
            )

            add_counts(result["building_links"], counts)
            unmatched_ids.update(unmatched)

            add_counts(
                result["coordinates"],
                check_coordinates(df),
            )

            outside, years = check_time_scope(df, name)
            result["rows_outside_download_scope"] += outside
            add_counts(result["year_counts"], years)

        zip_column = (
            "post_code"
            if name == "complaints"
            else "zip"
        )

        zip_values = text_column(df, zip_column)
        missing = missing_mask(zip_values)

        valid = (
            zip_values.str.strip()
            .str.fullmatch(r"[0-9]{5}")
            .fillna(False)
        )

        add_counts(
            result["zip_checks"],
            {
                "missing_or_blank": missing.sum(),
                "invalid_nonblank_format": (
                    ~missing & ~valid
                ).sum(),
            },
        )

        address_columns = (
            ["house_number", "street_name"]
            if name == "complaints"
            else ["housenumber", "streetname"]
        )

        for column in address_columns:
            values = (
                text_column(df, column)
                .str.strip()
                .str.upper()
            )

            placeholders = values.isin(
                ["0", "UNKNOWN", "N/A", "NULL"]
            )

            result["address_checks"][column] = (
                result["address_checks"].get(column, 0)
                + int(placeholders.sum())
            )

        result["rows"] += len(df)

        if (
            index == 1
            or index % 10 == 0
            or index == len(info["pages"])
        ):
            print(
                f"{name}: checked "
                f"{result['rows']:,}/{info['downloaded_rows']:,} rows",
                flush=True,
            )

    expected = [
        info["expected_rows"],
        info["downloaded_rows"],
        info["final_source_count"],
    ]

    if any(result["rows"] != count for count in expected):
        raise ValueError(f"{name}: total row count mismatch.")

    result["integrity_checks"] = "passed"

    result["unobserved_expected_columns"] = sorted(
        set(EXPECTED_COLUMNS[name]) - observed
    )

    if name != "buildings":
        result["building_links"][
            "distinct_unmatched_building_ids"
        ] = len(unmatched_ids)

        result["building_links"][
            "unmatched_id_examples"
        ] = sorted(unmatched_ids)[:20]

    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()

    manifest = json.loads(
        (ROOT / args.manifest).read_text(encoding="utf-8")
    )

    if (
        manifest.get("mode") != "full"
        or manifest.get("status") != "completed"
    ):
        raise ValueError(
            "A completed full download report is required."
        )

    output = (
        ROOT
        / "reports"
        / f"full_profile_{manifest['run_id']}.json"
    )

    report = {
        "run_id": manifest["run_id"],
        "status": "running",
        "datasets": {},
        "scope": (
            "File integrity, field quality, "
            "date scope, and building links"
        ),
        "pending_checks": [
            "Complaint attributes across multiple problem records",
            "Coordinate consistency within each building",
            "Chronological consistency between related dates",
        ],
    }

    save_json(output, report)
    building_ids = set()

    try:
        # Load building IDs before checking complaint and violation links.
        for name in ["buildings", "complaints", "violations"]:
            info = manifest["datasets"][name]

            if info["status"] != "completed":
                raise ValueError(
                    f"{name}: download is incomplete."
                )

            key = manifest["config"]["datasets"][name]["primary_key"]

            report["datasets"][name] = profile_dataset(
                name,
                info,
                key,
                building_ids,
            )

            save_json(output, report)

        report["status"] = "completed"

    except (Exception, KeyboardInterrupt) as exc:
        report["status"] = "failed"
        report["error"] = str(exc) or "Interrupted by user."
        raise

    finally:
        save_json(output, report)

    print("Full profiling completed.")
    print(f"Report: {output.relative_to(ROOT).as_posix()}")


if __name__ == "__main__":
    main()