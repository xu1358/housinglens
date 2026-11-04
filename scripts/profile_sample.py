import argparse
import hashlib
import json
from pathlib import Path

import pandas as pd

from download_sample import ROOT, save_json


DATE_COLUMNS = {
    "buildings": [],
    "complaints": [
        "received_date",
        "complaint_status_date",
        "problem_status_date",
    ],
    "violations": [
        "inspectiondate",
        "currentstatusdate",
    ],
}

CATEGORY_COLUMNS = {
    "buildings": ["boro", "recordstatus", "lifecycle"],
    "complaints": [
        "borough",
        "complaint_status",
        "problem_status",
        "problem_duplicate_flag",
        "major_category",
    ],
    "violations": ["boro", "class", "violationstatus", "currentstatus"],
}


def text_column(df, column):
    if column not in df.columns:
        return pd.Series(pd.NA, index=df.index, dtype="string")
    return df[column].astype("string")


def missing_mask(values):
    return values.isna() | values.str.strip().eq("").fillna(False)


def profile_columns(df):
    results = {}

    for column in df.columns:
        values = text_column(df, column)
        missing = missing_mask(values)
        present = values[~missing]

        results[column] = {
            "missing_or_blank": int(missing.sum()),
            "distinct_nonblank_values": int(present.nunique()),
            "leading_or_trailing_spaces": int(
                present.ne(present.str.strip()).sum()
            ),
            "contains_null_character": int(
                present.str.contains("\x00", regex=False).sum()
            ),
            "max_text_length": (
                int(present.str.len().max()) if not present.empty else 0
            ),
        }

    return results


def profile_dates(df, columns):
    results = {}

    for column in columns:
        values = text_column(df, column)
        missing = missing_mask(values)
        parsed = pd.to_datetime(
            values.mask(missing),
            format="ISO8601",
            errors="coerce",
        )

        results[column] = {
            "missing_or_blank": int(missing.sum()),
            "invalid_nonblank": int((~missing & parsed.isna()).sum()),
            "earliest": (
                parsed.min().isoformat() if parsed.notna().any() else None
            ),
            "latest": (
                parsed.max().isoformat() if parsed.notna().any() else None
            ),
        }

    return results


def profile_categories(df, columns):
    results = {}

    for column in columns:
        values = text_column(df, column)
        missing = missing_mask(values)

        results[column] = {
            "missing_or_blank": int(missing.sum()),
            "counts": {
                str(value): int(count)
                for value, count in values[~missing].value_counts().items()
            },
        }

    return results


def profile_unit_counts(df):
    results = {}

    for column in ["legalclassa", "legalclassb"]:
        values = text_column(df, column)
        missing = missing_mask(values)
        numeric = pd.to_numeric(values.mask(missing), errors="coerce")
        infinite = numeric.isin([float("inf"), float("-inf")])
        finite = numeric.notna() & ~infinite

        results[column] = {
            "missing_or_blank": int(missing.sum()),
            "invalid_nonblank": int(
                (~missing & (numeric.isna() | infinite)).sum()
            ),
            "zero": int(numeric.eq(0).sum()),
            "negative": int((finite & numeric.lt(0)).sum()),
            "non_integer": int(numeric[finite].mod(1).ne(0).sum()),
        }

    return results


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()

    manifest_path = ROOT / args.manifest
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    if manifest.get("mode") != "sample":
        raise ValueError("This script expects a sample download report.")

    if manifest.get("status") != "completed":
        raise ValueError("The sample download has not completed.")

    report = {
        "run_id": manifest["run_id"],
        "scope": "sample_only",
        "datasets": {},
    }

    for name, info in manifest["datasets"].items():
        raw_path = ROOT / info["file"]
        content = raw_path.read_bytes()

        if hashlib.sha256(content).hexdigest() != info["sha256"]:
            raise ValueError(f"{name}: file checksum does not match.")

        records = json.loads(content)
        df = pd.DataFrame(records)

        if len(df) != info["rows_received"]:
            raise ValueError(f"{name}: row count does not match.")

        result = {
            "rows": len(df),
            "columns": profile_columns(df),
            "dates": profile_dates(df, DATE_COLUMNS[name]),
            "categories": profile_categories(df, CATEGORY_COLUMNS[name]),
        }

        if name == "buildings":
            result["unit_counts"] = profile_unit_counts(df)

        report["datasets"][name] = result
        print(f"{name}: checked {len(df):,} rows", flush=True)

    output_path = (
        ROOT / "reports" / f"sample_profile_{manifest['run_id']}.json"
    )
    save_json(output_path, report)

    print("Sample profiling completed.")
    print(f"Report: {output_path.relative_to(ROOT).as_posix()}")


if __name__ == "__main__":
    main()