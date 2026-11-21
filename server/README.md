# HousingLens API

## Run the server locally

### 1. Install dependencies

Install Node.js 22 or later, which includes npm. Open a terminal in the
`housinglens` repository root and run the following commands.

```sh
node --version
npm ci --prefix server
```

The install command creates `server/node_modules/` using the versions in
`server/package-lock.json`.

### 2. Start the server

From the repository root, run the following command.

```sh
npm start --prefix server
```

Wait for the startup message.

```text
HousingLens API listening on port 3000
```

Keep this terminal open while using the API. The command keeps running to
serve requests. Open the browser manually at
[http://localhost:3000/api/health](http://localhost:3000/api/health).
The response should be the following JSON.

```json
{"status":"ok"}
```

You can also check it from a second terminal.

```sh
curl http://localhost:3000/api/health
```

Press `Ctrl+C` in the server terminal to stop it. After editing server files,
stop and restart the server to load your changes. For automatic restarts,
use `npm run dev --prefix server`. If watch mode reports `EMFILE` or
`too many open files`, use `npm start --prefix server`.

The health endpoint is available immediately. Planned feature routes appear
as TODO comments in `server/routes/` and return HTTP 404 until their handlers
are registered. See the route map below for the Milestone 3 query mapping.

### 3. Configure database access

The health endpoint can run before database setup. To prepare the PostgreSQL
connection for database-backed handlers, create a `.env` file in the
repository root by copying `.env.example`. If `.env` already exists, edit
that file with your assigned connection details.

```dotenv
DB_HOST=your-rds-endpoint
DB_PORT=5432
DB_NAME=housinglens
DB_USER=your-database-username
DB_PASSWORD='your-database-password'
DB_SSLROOTCERT=data/certs/global-bundle.pem
```

Get the RDS endpoint and your username and password from the team database
administrator. Download the AWS RDS certificate from the repository root.

```sh
mkdir -p data/certs
curl --fail --location https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem -o data/certs/global-bundle.pem
```

The RDS instance must be running, and your public IPv4 address must be
allowlisted for port 5432. Restart the server after changing `.env`.
`server/db.js` creates the shared PostgreSQL pool when a handler first calls
`getPool()`.

Git ignores `.env`, `data/`, and `node_modules/`. Commit source files,
`package.json`, `package-lock.json`, and the example configuration.
See [Database Access](../docs/database_access.md) for connection permissions
and the existing Python connection check.

## API scaffold

`server.js` mounts the API under `/api`. `routes/index.js` groups routes by
feature. Add the handlers to their feature modules as each query is wired up.
The route paths below are the proposed starting point for the Milestone 4 API
specification. Planned routes appear as TODO comments in their feature modules.
Requests to those paths return HTTP 404 until handlers are registered.

| Source | GET path | Purpose |
| --- | --- | --- |
| Q1 | `/api/buildings` | Search active buildings by borough, with ZIP and address filters planned |
| Q2 | `/api/buildings/:buildingId` | Building profile and total/open violation counts |
| Q3 | `/api/buildings/:buildingId/complaints` | Complaint and problem history for a date range |
| Q4 | `/api/buildings/:buildingId/complaints/monthly` | Monthly complaint totals |
| Q5 | `/api/buildings/:buildingId/complaints/by-category` | Complaint and problem counts by major category |
| Q6 | `/api/analytics/persistent-violations` | Buildings with unresolved Class B/C violations and later complaints |
| Q7 | `/api/analytics/zip/:zip/rankings` | Building rankings by complaint and Class B/C violation rates |
| Q8 | `/api/buildings/shortlist` | Shortlist by ZIP, category rate limits, and absence of open Class C violations |
| Q9 | `/api/problem-categories` | Major/minor category frequencies for filter menus |
| Q10 | `/api/analytics/zip/:zip/benchmarks` | Complaint and Class B/C violation rate percentiles within a ZIP |
| Milestone 2 | `/api/buildings/:buildingId/violations` | Violation history with severity and status filters |
| Development | `/api/health` | Check whether the API server is running |

`db.js` provides a shared `pg.Pool` for future async handlers. It uses the
repository-root `.env` and the RDS CA bundle from
[Database Access](../docs/database_access.md). It initializes on first use,
so the scaffold runs without database credentials. Following the homework
pattern, bind request values using PostgreSQL placeholders (`$1`, `$2`, etc.)
and read query results from `result.rows`. Convert PostgreSQL numeric values
per response field when defining the API contract. The pool uses the default
BIGINT parsing to preserve precision.

## Query details to carry into the API spec

- Q3 returns one row per non-duplicate problem. A complaint can appear in more
  than one row. Q5 and the rate queries count distinct complaints within their
  respective groups.
- Q4 currently derives months from citywide complaint data. Define the monthly
  series explicitly when wiring this route, especially whether to return zero
  for every month in the requested range.
- Q7 limits violations to 2023–2025. Q10 currently uses all imported Class B/C
  violations, including older records retained because they were open. Q10 also
  uses ZIP-wide peers, while the project outline calls for apartment-count
  peers within a ZIP. Resolve the time window and peer definition before
  exposing the benchmarks.
- Q8 sums per-category complaint counts, so one complaint can count toward
  multiple categories. Its open Class C exclusion uses the entire imported
  snapshot.
