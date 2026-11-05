import json
from datetime import datetime, timezone

import psycopg
from dotenv import dotenv_values
from psycopg import sql

from load_postgres import ROOT, RUN_ID, REPORT_PATH, TABLES


METRIC_QUERIES = [
    """
    SELECT
        COUNT(*) FILTER (
            WHERE latitude IS NOT NULL AND longitude IS NOT NULL
        ) AS buildings_with_coordinates,
        COUNT(*) FILTER (
            WHERE legal_class_a > 0
        ) AS valid_apartment_denominator
    FROM public.building;
    """,
    """
    SELECT
        COUNT(*) FILTER (
            WHERE problem_duplicate_flag = 'N'
        ) AS "problem_flag_N",
        COUNT(*) FILTER (
            WHERE problem_duplicate_flag = 'Y'
        ) AS "problem_flag_Y",
        COUNT(DISTINCT complaint_id) FILTER (
            WHERE problem_duplicate_flag = 'N'
        ) AS complaints_with_nonduplicate_problem
    FROM public.problem;
    """,
    """
    SELECT
        COUNT(*) FILTER (
            WHERE violation_class = 'C' AND violation_status = 'Open'
        ) AS open_class_c,
        COUNT(*) FILTER (
            WHERE violation_class = 'C'
              AND violation_status = 'Open'
              AND inspection_date IS NULL
        ) AS open_class_c_with_null_inspection,
        COUNT(DISTINCT building_id) FILTER (
            WHERE violation_class = 'C' AND violation_status = 'Open'
        ) AS buildings_with_open_class_c,
        COUNT(*) FILTER (
            WHERE inspection_date >= DATE '2023-01-01'
              AND inspection_date < DATE '2024-01-01'
        ) AS violations_2023,
        COUNT(*) FILTER (
            WHERE inspection_date >= DATE '2024-01-01'
              AND inspection_date < DATE '2025-01-01'
        ) AS violations_2024,
        COUNT(*) FILTER (
            WHERE inspection_date >= DATE '2025-01-01'
              AND inspection_date < DATE '2026-01-01'
        ) AS violations_2025
    FROM public.violation;
    """,
]


def record_check(checks, name, actual, expected):
    checks[name] = {
        "actual": actual,
        "expected": expected,
        "passed": actual == expected,
    }


def main():
    config = dotenv_values(ROOT / ".env", interpolate=False)
    reference = json.loads(REPORT_PATH.read_text(encoding="utf-8-sig"))
    if reference["run_id"] != RUN_ID or reference["status"] != "completed":
        raise ValueError("Invalid reference report.")

    checks = {}
    expected_metrics = dict(reference["metrics"])
    for name in [
        "complaints_with_nonduplicate_problem",
        "buildings_with_open_class_c",
    ]:
        expected_metrics[name] = reference[name]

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
        application_name="housinglens_database_validation",
    ) as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY;"
            )
            cursor.execute("SET LOCAL statement_timeout = '10min';")
            cursor.execute("SET LOCAL work_mem = '8MB';")

            cursor.execute("SELECT current_database();")
            database = cursor.fetchone()[0]
            if database != "housinglens":
                raise ValueError(f"Unexpected database: {database}")

            for dataset, table in TABLES:
                print(f"Checking {table}...", flush=True)
                expected = reference["tables"][dataset]
                columns = list(expected["null_counts"])

                expressions = [sql.SQL("COUNT(*)")]
                expressions.extend(
                    sql.SQL("COUNT(*) FILTER (WHERE {} IS NULL)").format(
                        sql.Identifier(column)
                    )
                    for column in columns
                )

                cursor.execute(
                    sql.SQL("SELECT {} FROM {}").format(
                        sql.SQL(", ").join(expressions),
                        sql.Identifier("public", table),
                    )
                )
                values = cursor.fetchone()

                record_check(
                    checks, f"{table}.rows", values[0], expected["rows"]
                )
                for column, actual in zip(columns, values[1:]):
                    record_check(
                        checks,
                        f"{table}.null.{column}",
                        actual,
                        expected["null_counts"][column],
                    )

            print("Checking project metrics...", flush=True)
            actual_metrics = {}
            for query in METRIC_QUERIES:
                cursor.execute(query)
                names = [column.name for column in cursor.description]
                actual_metrics.update(zip(names, cursor.fetchone()))

            for name, expected in expected_metrics.items():
                record_check(
                    checks, name, actual_metrics[name], expected
                )

            cursor.execute(
                "SELECT pg_database_size(current_database());"
            )
            database_bytes = cursor.fetchone()[0]

    checked_at = datetime.now(timezone.utc)
    failures = [name for name, result in checks.items() if not result["passed"]]
    output = {
        "run_id": RUN_ID,
        "checked_at_utc": checked_at.isoformat(),
        "database": database,
        "status": "failed" if failures else "passed",
        "database_size_bytes": database_bytes,
        "checks": checks,
    }

    timestamp = checked_at.strftime("%Y%m%dT%H%M%S_%fZ")
    output_path = ROOT / "reports" / f"database_validation_{timestamp}.json"
    output_path.write_text(
        json.dumps(output, indent=2) + "\n",
        encoding="utf-8",
    )

    print(f"Report: {output_path.relative_to(ROOT).as_posix()}")
    if failures:
        for name in failures:
            print(f"FAILED: {name} — {checks[name]}")
        raise SystemExit(1)

    print(f"All {len(checks)} database checks passed.")
    print(f"Database size: {database_bytes / (1024 ** 3):.2f} GiB")


if __name__ == "__main__":
    main()