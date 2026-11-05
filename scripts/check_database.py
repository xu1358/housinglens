from pathlib import Path

import psycopg
from dotenv import dotenv_values


ROOT = Path(__file__).resolve().parents[1]


def main():
    config = dotenv_values(ROOT / ".env", interpolate=False)

    required = [
        "DB_HOST",
        "DB_PORT",
        "DB_NAME",
        "DB_USER",
        "DB_PASSWORD",
        "DB_SSLROOTCERT",
    ]
    missing = [name for name in required if not config.get(name)]
    if missing:
        raise ValueError(f"Missing settings in .env: {', '.join(missing)}")

    certificate = ROOT / config["DB_SSLROOTCERT"]
    if not certificate.is_file():
        raise FileNotFoundError(f"Certificate not found: {certificate}")

    with psycopg.connect(
        host=config["DB_HOST"],
        port=int(config["DB_PORT"]),
        dbname=config["DB_NAME"],
        user=config["DB_USER"],
        password=config["DB_PASSWORD"],
        sslmode="verify-full",
        sslrootcert=str(certificate),
        connect_timeout=15,
        application_name="housinglens_connection_check",
    ) as connection:
        with connection.cursor() as cursor:
            cursor.execute("SELECT current_database(), current_user;")
            database, username = cursor.fetchone()

            cursor.execute(
                "SELECT ssl, version FROM pg_stat_ssl "
                "WHERE pid = pg_backend_pid();"
            )
            ssl_enabled, tls_version = cursor.fetchone()

    print("Database connection OK")
    print(f"Database: {database}")
    print(f"User: {username}")
    print(f"SSL enabled: {ssl_enabled}")
    print(f"TLS version: {tls_version}")


if __name__ == "__main__":
    main()