import csv
import hashlib
import io
import json
from itertools import islice
from pathlib import Path
from time import perf_counter

import psycopg
from dotenv import dotenv_values
from psycopg import sql


ROOT = Path(__file__).resolve().parents[1]
RUN_ID = "20261103T195625_470172Z"
REPORT_PATH = ROOT / "reports" / f"final_validation_{RUN_ID}.json"
BATCH_SIZE = 10_000

TABLES = [
    ("buildings", "building"),
    ("complaints", "complaint"),
    ("problems", "problem"),
    ("violations", "violation"),
]


def check_file(path, expected_hash):
    with path.open("rb") as source:
        actual_hash = hashlib.file_digest(source, "sha256").hexdigest()

    if actual_hash != expected_hash:
        raise ValueError(f"File hash mismatch: {path.name}")


def load_table(cursor, table, path, expected_rows):
    table_id = sql.Identifier("public", table)

    cursor.execute(
        """
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = %s
        ORDER BY ordinal_position;
        """,
        (table,),
    )
    database_columns = [row[0] for row in cursor.fetchall()]

    with path.open("r", encoding="utf-8-sig", newline="") as source:
        reader = csv.reader(source, strict=True)
        columns = next(reader)

        if columns != database_columns:
            raise ValueError(f"CSV/database column mismatch: {table}")

        copy_query = sql.SQL(
            "COPY {} ({}) FROM STDIN "
            "WITH (FORMAT CSV, NULL '', ENCODING 'UTF8')"
        ).format(
            table_id,
            sql.SQL(", ").join(sql.Identifier(name) for name in columns),
        )

        loaded = 0
        print(f"\nLoading {table}: {expected_rows:,} rows", flush=True)

        while batch := list(islice(reader, BATCH_SIZE)):
            buffer = io.StringIO(newline="")
            writer = csv.writer(buffer, lineterminator="\n")
            writer.writerows(batch)

            with cursor.copy(copy_query) as copy:
                copy.write(buffer.getvalue().encode("utf-8"))

            loaded += len(batch)
            if loaded % 100_000 == 0 or loaded == expected_rows:
                print(
                    f"{table}: {loaded:,}/{expected_rows:,} rows sent",
                    flush=True,
                )

    if loaded != expected_rows:
        raise ValueError(f"Unexpected CSV row count for {table}: {loaded}")

    cursor.execute(sql.SQL("SELECT COUNT(*) FROM {}").format(table_id))
    database_rows = cursor.fetchone()[0]

    if database_rows != expected_rows:
        raise ValueError(
            f"Unexpected database row count for {table}: {database_rows}"
        )

    print(f"{table}: row count checked", flush=True)


def main():
    started = perf_counter()
    config = dotenv_values(ROOT / ".env", interpolate=False)
    report = json.loads(REPORT_PATH.read_text(encoding="utf-8-sig"))

    if report["status"] != "completed" or report["run_id"] != RUN_ID:
        raise ValueError("The validation report is not ready for this run.")

    print("Checking local CSV files...", flush=True)
    for dataset, _ in TABLES:
        metadata = report["tables"][dataset]
        check_file(ROOT / metadata["file"], metadata["sha256"])
        print(f"{dataset}: file hash OK", flush=True)

    certificate = ROOT / config["DB_SSLROOTCERT"]

    with psycopg.connect(
        host=config["DB_HOST"],
        port=int(config["DB_PORT"]),
        dbname=config["DB_NAME"],
        user=config["DB_USER"],
        password=config["DB_PASSWORD"],
        sslmode="verify-full",
        sslrootcert=str(certificate),
        connect_timeout=15,
        application_name="housinglens_data_load",
        autocommit=True,
    ) as connection:
        with connection.transaction():
            with connection.cursor() as cursor:
                cursor.execute("SELECT current_database();")
                if cursor.fetchone()[0] != "housinglens":
                    raise ValueError("Expected the housinglens database.")

                cursor.execute("SET LOCAL statement_timeout = 0;")
                cursor.execute("SET LOCAL lock_timeout = '10s';")
                cursor.execute("SET CONSTRAINTS ALL IMMEDIATE;")

                # Keep the four target tables unchanged by other sessions.
                cursor.execute(
                    """
                    LOCK TABLE public.building, public.complaint,
                               public.problem, public.violation
                    IN ACCESS EXCLUSIVE MODE;
                    """
                )

                for _, table in TABLES:
                    cursor.execute(
                        sql.SQL("SELECT EXISTS (SELECT 1 FROM {})").format(
                            sql.Identifier("public", table)
                        )
                    )
                    if cursor.fetchone()[0]:
                        raise RuntimeError(
                            f"public.{table} already contains data. "
                            "Import stopped."
                        )

                for dataset, table in TABLES:
                    metadata = report["tables"][dataset]
                    path = ROOT / metadata["file"]

                    load_table(cursor, table, path, metadata["rows"])

                    # Detect changes to the source file during the import.
                    check_file(path, metadata["sha256"])

                cursor.execute(
                    """
                    SELECT COUNT(*), COUNT(DISTINCT building_id)
                    FROM public.violation
                    WHERE violation_class = 'C'
                      AND violation_status = 'Open';
                    """
                )
                open_rows, open_buildings = cursor.fetchone()

                if open_rows != report["metrics"]["open_class_c"]:
                    raise ValueError("Open Class C row count mismatch.")
                if open_buildings != report["buildings_with_open_class_c"]:
                    raise ValueError("Open Class C building count mismatch.")

                print(
                    f"\nOpen Class C checked: {open_rows:,} records, "
                    f"{open_buildings:,} buildings",
                    flush=True,
                )
                print("All import checks passed. Committing...", flush=True)

        print("Import committed successfully.", flush=True)

        # Update statistics used by the PostgreSQL query planner.
        with connection.cursor() as cursor:
            for _, table in TABLES:
                cursor.execute(
                    sql.SQL("ANALYZE {}").format(
                        sql.Identifier("public", table)
                    )
                )
                print(f"{table}: ANALYZE completed", flush=True)

    minutes = (perf_counter() - started) / 60
    print(f"\nDatabase load completed in {minutes:.1f} minutes.")


if __name__ == "__main__":
    main()