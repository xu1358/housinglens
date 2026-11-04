import argparse
import gzip
import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path

from download_sample import ROOT, create_session


def now():
    return datetime.now(timezone.utc).isoformat()


def save_bytes(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_bytes(content)
    temporary.replace(path)


def save_report(path, report):
    content = json.dumps(report, indent=2, ensure_ascii=False)
    save_bytes(path, content.encode("utf-8"))


def get_json(session, url, params=None):
    response = session.get(url, params=params, timeout=(10, 180))
    response.raise_for_status()
    return response, response.json()


def source_version(session, base_url, dataset_id):
    _, metadata = get_json(
        session, f"{base_url}/api/views/{dataset_id}.json"
    )
    if metadata.get("rowsUpdatedAt") is None:
        raise ValueError("The source has no rowsUpdatedAt marker.")
    return metadata["rowsUpdatedAt"], metadata


def get_count(session, url, where):
    params = {"$select": "count(*) AS total"}
    if where:
        params["$where"] = where
    _, result = get_json(session, url, params)
    return int(result[0]["total"])


def check_ids(records, key, previous):
    ids = []
    for row in records:
        value = str(row.get(key, ""))
        if not re.fullmatch(r"[0-9]+", value):
            raise ValueError(f"Invalid or missing {key}: {value!r}")
        ids.append(int(value))

    if any(a >= b for a, b in zip(ids, ids[1:])):
        raise ValueError(f"{key} is duplicated or not strictly ordered.")

    if previous is not None and ids[0] <= previous:
        raise ValueError(f"{key} overlaps the previous batch.")

    return ids


def download_dataset(session, name, report, report_path):
    config = report["config"]
    settings = config["datasets"][name]
    base_url = config["base_url"]
    dataset_id = settings["dataset_id"]
    key = settings["primary_key"]
    url = f"{base_url}/resource/{dataset_id}.json"

    folder = ROOT / "data" / "raw" / "full" / report["run_id"] / name
    folder.mkdir(parents=True, exist_ok=True)
    state = report["datasets"].get(name)

    if state is None:
        print(
            f"{name}: reading source metadata and row count...",
            flush=True,
        )
        version, metadata = source_version(
            session, base_url, dataset_id
        )
        expected = get_count(session, url, settings["where"])
        current, _ = source_version(session, base_url, dataset_id)

        if current != version:
            raise RuntimeError(
                f"{name}: source changed during initialization."
            )

        save_report(folder / "source_metadata.json", metadata)

        state = {
            "status": "downloading",
            "started_at_utc": now(),
            "rows_updated_at": version,
            "expected_rows": expected,
            "pages": [],
        }
        report["datasets"][name] = state
        save_report(report_path, report)

    # Validate saved batches before resuming or accepting a completed dataset.
    for page in state["pages"]:
        content = (ROOT / page["file"]).read_bytes()
        if hashlib.sha256(content).hexdigest() != page["sha256"]:
            raise RuntimeError(f"Checksum mismatch: {page['file']}")

    if state["status"] == "completed":
        print(
            f"{name}: already completed; files verified.",
            flush=True,
        )
        return

    current, _ = source_version(session, base_url, dataset_id)

    if current != state["rows_updated_at"]:
        raise RuntimeError(
            f"{name}: source changed. "
            "Keep this run for reference and start a new run."
        )

    total = sum(page["rows"] for page in state["pages"])
    previous = state["pages"][-1]["last_id"] if state["pages"] else None

    print(
        f"{name}: {total:,}/{state['expected_rows']:,} rows saved",
        flush=True,
    )

    while True:
        conditions = []

        if settings["where"]:
            conditions.append(f"({settings['where']})")

        if previous is not None:
            conditions.append(f"{key} > {previous}")

        params = {
            "$limit": config["page_size"],
            "$order": f"{key} ASC",
        }

        if conditions:
            params["$where"] = " AND ".join(conditions)

        batch = len(state["pages"]) + 1
        print(f"{name}: requesting batch {batch}...", flush=True)

        response, records = get_json(session, url, params)

        if not isinstance(records, list):
            raise ValueError(f"{name}: expected a list of records.")

        if not records:
            break

        ids = check_ids(records, key, previous)

        path = folder / f"part_{batch:06d}.json.gz"
        content = gzip.compress(
            response.content,
            compresslevel=1,
            mtime=0,
        )
        save_bytes(path, content)

        state["pages"].append({
            "file": path.relative_to(ROOT).as_posix(),
            "rows": len(records),
            "first_id": ids[0],
            "last_id": ids[-1],
            "sha256": hashlib.sha256(content).hexdigest(),
            "downloaded_at_utc": now(),
        })
        save_report(report_path, report)

        total += len(records)
        previous = ids[-1]

        print(
            f"{name}: {total:,}/{state['expected_rows']:,} rows saved",
            flush=True,
        )

    final_count = get_count(session, url, settings["where"])
    final_version, _ = source_version(session, base_url, dataset_id)

    state["downloaded_rows"] = total
    state["final_source_count"] = final_count
    state["final_rows_updated_at"] = final_version
    save_report(report_path, report)

    if final_version != state["rows_updated_at"]:
        raise RuntimeError(
            f"{name}: source changed during download; start a new run."
        )

    if total != state["expected_rows"] or total != final_count:
        raise RuntimeError(
            f"{name}: row counts do not match; review this run."
        )

    state["status"] = "completed"
    state["completed_at_utc"] = now()
    save_report(report_path, report)

    print(f"{name}: completed and checked.", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--resume", type=Path)
    args = parser.parse_args()

    if args.resume:
        report_path = ROOT / args.resume
        report = json.loads(report_path.read_text(encoding="utf-8"))

        if report.get("mode") != "full":
            raise ValueError("Resume requires a full download report.")

    else:
        config = json.loads(
            (ROOT / "config" / "pipeline.json").read_text(
                encoding="utf-8"
            )
        )
        run_id = datetime.now(timezone.utc).strftime(
            "%Y%m%dT%H%M%S_%fZ"
        )
        report_path = ROOT / "reports" / f"full_download_{run_id}.json"

        report = {
            "run_id": run_id,
            "mode": "full",
            "config": config,
            "datasets": {},
        }

    report["status"] = "running"
    report.pop("error", None)
    save_report(report_path, report)

    print(
        f"Report: {report_path.relative_to(ROOT).as_posix()}",
        flush=True,
    )

    try:
        with create_session() as session:
            for name in report["config"]["datasets"]:
                download_dataset(session, name, report, report_path)

        report["status"] = "completed"
        report["completed_at_utc"] = now()
        save_report(report_path, report)

        print("Full download completed and checked.")

    except (Exception, KeyboardInterrupt) as exc:
        report["status"] = "interrupted"
        report["error"] = str(exc) or "Interrupted by user."
        save_report(report_path, report)

        print(f"Stopped: {report['error']}", flush=True)
        print(
            f"Progress report: {report_path.relative_to(ROOT).as_posix()}"
        )
        raise SystemExit(1)


if __name__ == "__main__":
    main()