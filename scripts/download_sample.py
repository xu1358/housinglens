import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry


ROOT = Path(__file__).resolve().parents[1]
CONFIG_PATH = ROOT / "config" / "pipeline.json"


def save_json(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(content, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )


def create_session():
    retries = Retry(
        total=2,
        backoff_factor=1,
        status_forcelist=[429, 500, 502, 503, 504],
        allowed_methods=["GET"],
    )

    session = requests.Session()
    session.mount("https://", HTTPAdapter(max_retries=retries))
    return session


def download_sample(session, name, settings, config, output_dir):
    dataset_id = settings["dataset_id"]
    primary_key = settings["primary_key"]
    url = f"{config['base_url']}/resource/{dataset_id}.json"

    params = {
        "$limit": config["sample_size"],
        "$order": f"{primary_key} ASC",
    }

    if settings["where"]:
        params["$where"] = settings["where"]

    print(f"Downloading {name}...", flush=True)

    response = session.get(url, params=params, timeout=(10, 60))
    response.raise_for_status()
    records = response.json()

    if not isinstance(records, list) or not records:
        raise ValueError(f"{name}: expected a non-empty list of records.")

    if not all(isinstance(row, dict) for row in records):
        raise ValueError(f"{name}: unexpected record format.")

    # Preserve the response before applying any cleaning rules.
    output_path = output_dir / f"{name}.json"
    output_path.write_bytes(response.content)

    ids = [
        str(row[primary_key])
        for row in records
        if row.get(primary_key) is not None
    ]

    result = {
        "dataset_id": dataset_id,
        "request_url": response.url,
        "downloaded_at_utc": datetime.now(timezone.utc).isoformat(),
        "file": output_path.relative_to(ROOT).as_posix(),
        "rows_requested": config["sample_size"],
        "rows_received": len(records),
        "primary_key": primary_key,
        "missing_primary_keys": len(records) - len(ids),
        "duplicate_primary_keys": len(ids) - len(set(ids)),
        "observed_columns": sorted({
            column for row in records for column in row
        }),
        "sha256": hashlib.sha256(response.content).hexdigest(),
    }

    print(
        f"{name}: {len(records):,} rows saved; "
        f"missing IDs={result['missing_primary_keys']}; "
        f"duplicate IDs={result['duplicate_primary_keys']}",
        flush=True,
    )

    return result


def main():
    config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))

    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S_%fZ")
    output_dir = ROOT / "data" / "raw" / "samples" / run_id
    output_dir.mkdir(parents=True, exist_ok=False)

    report_path = ROOT / "reports" / f"sample_download_{run_id}.json"

    report = {
        "run_id": run_id,
        "mode": "sample",
        "status": "running",
        "datasets": {},
    }
    save_json(report_path, report)

    try:
        with create_session() as session:
            for name, settings in config["datasets"].items():
                report["datasets"][name] = download_sample(
                    session, name, settings, config, output_dir
                )
                save_json(report_path, report)

        report["status"] = "completed"

    except Exception as exc:
        report["status"] = "failed"
        report["error"] = str(exc)
        raise

    finally:
        save_json(report_path, report)

    print("\nSample download completed.")
    print(f"Report: {report_path.relative_to(ROOT).as_posix()}")


if __name__ == "__main__":
    main()