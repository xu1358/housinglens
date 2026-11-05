# Database Access

## Connection

| Parameter | Value |
| --- | --- |
| Host | Shared with the team separately |
| Port | `5432` |
| Database | `housinglens` |
| Username | Assigned individual account |
| Password | Provided privately |
| SSL mode | `verify-full` |
| Root certificate | AWS RDS global CA bundle |

Configure credentials in a local `.env` using `.env.example`.
Do not commit credentials.

CA bundle: https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem

Save the certificate as `data/certs/global-bundle.pem`, matching
`DB_SSLROOTCERT` in `.env`.

## Access and Permissions

Your public IPv4 address must be allowlisted for TCP port `5432` before
connecting. Notify the database administrator if your IP changes.

Individual accounts currently have `SELECT` access to:

- `public.building`
- `public.complaint`
- `public.problem`
- `public.violation`

The instance may be stopped when unused to conserve the project budget.
Coordinate availability before development or testing.

## Connection Check

Run from the repository root after configuring `.env` and the CA certificate:

```powershell
.\.venv\Scripts\python.exe scripts/check_database.py
```

The script verifies connectivity and reports the database, username,
and SSL connection details.