from pathlib import Path

import psycopg
from dotenv import dotenv_values


ROOT = Path(__file__).resolve().parents[1]
TABLES = ["building", "complaint", "problem", "violation"]


def main():
    config = dotenv_values(ROOT / ".env", interpolate=False)
    schema_sql = (ROOT / "sql" / "schema.sql").read_text(encoding="utf-8-sig")
    certificate = ROOT / config["DB_SSLROOTCERT"]

    # schema.sql contains its own BEGIN and COMMIT statements.
    with psycopg.connect(
        host=config["DB_HOST"],
        port=int(config["DB_PORT"]),
        dbname=config["DB_NAME"],
        user=config["DB_USER"],
        password=config["DB_PASSWORD"],
        sslmode="verify-full",
        sslrootcert=str(certificate),
        connect_timeout=15,
        application_name="housinglens_create_schema",
        autocommit=True,
    ) as connection:
        with connection.cursor() as cursor:
            cursor.execute("SELECT current_database();")
            database = cursor.fetchone()[0]
            if database != "housinglens":
                raise ValueError(f"Unexpected database: {database}")

            cursor.execute(
                """
                SELECT table_name
                FROM information_schema.tables
                WHERE table_schema = 'public'
                  AND table_name = ANY(%s)
                ORDER BY table_name;
                """,
                (TABLES,),
            )
            existing = [row[0] for row in cursor.fetchall()]
            if existing:
                raise RuntimeError(
                    f"Tables already exist: {', '.join(existing)}"
                )

            cursor.execute(schema_sql)
            while cursor.nextset():
                pass

            cursor.execute(
                """
                SELECT table_name
                FROM information_schema.tables
                WHERE table_schema = 'public'
                  AND table_type = 'BASE TABLE'
                  AND table_name = ANY(%s)
                ORDER BY table_name;
                """,
                (TABLES,),
            )
            created = [row[0] for row in cursor.fetchall()]
            if created != sorted(TABLES):
                raise RuntimeError(f"Unexpected table list: {created}")

    print("Schema created successfully")
    print(f"Database: {database}")
    for table in created:
        print(f"Table: public.{table}")


if __name__ == "__main__":
    main()