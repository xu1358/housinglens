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


The health endpoint is available immediately. Q1–Q12 and the violation
history route are implemented and use the database. See the route map and API specification
below for the implemented and planned routes.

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

## API route map

`server.js` mounts the API under `/api`. `routes/index.js` groups routes by
feature. Add the handlers to their feature modules as each query is wired up.
The route paths below are the proposed starting point for the Milestone 4 API
specification. Q1–Q12 and the violation history route are implemented.

| Source | GET path | Purpose |
| --- | --- | --- |
| Q1 | `/api/buildings` | Search active buildings by borough, ZIP, and address |
| Q2 | `/api/buildings/:buildingId` | Building profile and total/open violation counts |
| Q3 | `/api/buildings/:buildingId/complaints` | Complaint and problem history for a date range |
| Q4 | `/api/buildings/:buildingId/complaints/monthly` | Monthly complaint totals |
| Q5 | `/api/buildings/:buildingId/complaints/by-category` | Complaint and problem counts by major category |
| Q6 | `/api/analytics/persistent-violations` | Buildings with unresolved Class B/C violations and later complaints |
| Q7 | `/api/analytics/zip/:zip/rankings` | Building rankings by complaint and Class B/C violation rates |
| Q8 | `/api/buildings/shortlist` | Shortlist by ZIP, category rate limits, and absence of open Class C violations |
| Q9 | `/api/problem-categories` | Major/minor category frequencies for filter menus |
| Q10 | `/api/analytics/zip/:zip/benchmarks` | Complaint and Class B/C violation rate percentiles within a ZIP |
| Q11 | `/api/analytics/trends` | Monthly complaint and Class B/C violation trends for a borough and/or ZIP |
| Q12 | `/api/buildings/:buildingId/peers` | One building's rates and percentiles among similar-size buildings in its ZIP |
| Development | `/api/health` | Check whether the API server is running |

`db.js` provides a shared `pg.Pool` for async handlers. It uses the
repository-root `.env` and the RDS CA bundle from
[Database Access](../docs/database_access.md). It initializes on first use,
so the health endpoint runs without database credentials. Following the homework
pattern, bind request values using PostgreSQL placeholders (`$1`, `$2`, etc.)
and read query results from `result.rows`. Convert PostgreSQL numeric values
per response field when defining the API contract. The pool uses the default
BIGINT parsing to preserve precision.

## Query behavior notes

- Q3 returns one row per non-duplicate problem. A complaint can appear in more
  than one row. Q5 and the rate queries count distinct complaints within their
  respective groups.
- Q4 derives months from citywide complaint data and counts complaint rows for
  the selected building. Months with no citywide complaints are omitted.
- Q7 limits violations to 2023–2025. Q10 currently uses all imported Class B/C
  violations, including older records retained because they were open. Q10 also
  uses ZIP-wide peers; Q12 implements similar-apartment-count peers within a ZIP.
- Q8 sums per-category complaint counts, so one complaint can count toward
  multiple categories. Its open Class C exclusion uses the entire imported
  snapshot. The implemented route applies the requested date range to complaints.

## Implemented API specification

All implemented routes use GET and return JSON. Path and query parameters arrive as
strings and are validated before executing parameterized SQL. Invalid inputs
return HTTP 400 with `{"error":"description"}`. Database failures return HTTP
500 with `{"error":"Could not retrieve data"}`. Successful responses use HTTP
200. List routes return an array, including an empty array when no buildings
match. The profile route returns an object or HTTP 404 with
`{"error":"Building not found"}`.

Building IDs, counts, and ranks are JSON strings to preserve PostgreSQL BIGINT
precision. Rates are JSON numbers. Apartment counts are integers. Nullable
source fields retain JSON null. The health route returns
`{"status":"ok"}` with HTTP 200 and performs a server availability check.
Unknown API paths return HTTP 404 with `{"error":"API route not found"}`.

### Shared list parameters

| Query parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `limit` | Integer | No | 50 | Maximum returned buildings, from 1 to 200 |
| `offset` | Integer | No | 0 | Buildings to skip, from 0 to 2147483647 |

Q7 and Q8 additionally accept the following query parameters.

| Query parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `start_date` | Date string | No | `2023-01-01` | Inclusive beginning of the analysis period |
| `end_date` | Date string | No | `2025-12-31` | Inclusive end of the analysis period |
| `min_apartments` | Integer | No | 1 | Minimum apartment count, at least 1 |
| `max_apartments` | Integer | No | 2147483647 | Maximum apartment count |

Dates must be valid `YYYY-MM-DD` values within the imported 2023–2025
historical period. The start must precede or equal the end. Apartment bounds
must be ordered and cannot exceed 2147483647. Q7 ranks the cohort selected by
these apartment bounds. Pagination is applied after ranking.

### Q1 — Search buildings

`GET /api/buildings` supports the building search/map page. Returns active
records whose lifecycle is Building. Supplied filters are combined with AND.

| Query parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `borough` | String enum | No | All boroughs | MANHATTAN, BRONX, BROOKLYN, QUEENS, or STATEN ISLAND, case-insensitive |
| `zip` | String | No | All ZIPs | Exactly five digits |
| `address` | String | No | All addresses | Case-insensitive literal substring of house number plus street name, up to 200 characters |
| `min_lat`, `max_lat` | Number | No | No bound | Latitude bounds of a map bounding box, inclusive, -90 to 90 |
| `min_lng`, `max_lng` | Number | No | No bound | Longitude bounds of a map bounding box, inclusive, -180 to 180 |
| `limit`, `offset` | Integer | No | See shared parameters | Pagination |

The four bounding-box parameters must be given together, with each minimum at
most its maximum. Buildings without coordinates never match a bounding box.

Map coordinates (`latitude`, `longitude`) in Q1 and Q2 are
`public.building.footprint_latitude`/`footprint_longitude` when present: a
point inside the building's footprint. Buildings without a footprint match fall
back to `latitude`/`longitude`, which sit on the street centerline.
`server/locations.js` checks for the columns every 30 seconds, so running
`sql/building_footprint.sql` needs no restart. See
`scripts/load_building_locations.py`.
The map page sends the bounding box of a drawn shape and trims results to the
exact shape on the client.

Returns an array ordered by borough, street name, house number, and building
ID. Each object has the following fields.

| Response field | Type | Description |
| --- | --- | --- |
| `building_id` | String | Building identifier |
| `house_number`, `street_name` | String or null | Recorded address |
| `boro` | String | Borough |
| `zip` | String or null | ZIP code |
| `apartments` | Integer or null | Legal Class A apartment count |
| `latitude`, `longitude` | Number or null | Map coordinates |

Example request, with spaces URL-encoded.

```text
/api/buildings?borough=BROOKLYN&address=OCEAN%20AVENUE&limit=10
```

### Q2 — Building profile

`GET /api/buildings/:buildingId` supports selecting a search result and
opening its profile. The required `buildingId` path parameter is a positive
integer string within the PostgreSQL BIGINT range. There are no query
parameters.

Returns the Q1 object fields plus the following fields. All imported
violations contribute to these totals, including older open records. A
building with zero violations receives zero counts. Profiles can include
inactive buildings when requested by ID.

| Response field | Type | Description |
| --- | --- | --- |
| `record_status` | String | Active, Inactive, or Pending |
| `lifecycle` | String | Recorded building lifecycle |
| `total_violations` | String | Total imported violation count |
| `open_violations` | String | Count marked Open in the imported snapshot |

```text
/api/buildings/790
```

### Q3 — Complaint and problem history

`GET /api/buildings/:buildingId/complaints` returns complaints and their
non-duplicate problems for one building within a date range.

| Path parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `buildingId` | Integer string | Yes | Positive building ID within the PostgreSQL BIGINT range |

| Query parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `start_date` | Date string | No | `2023-01-01` | Inclusive first complaint received date |
| `end_date` | Date string | No | `2025-12-31` | Inclusive last complaint received date |
| `limit` | Integer | No | 50 | Maximum problem rows to return, from 1 to 200 |
| `offset` | Integer | No | 0 | Problem rows to skip, from 0 to 2147483647 |

Dates must be valid `YYYY-MM-DD` values within 2023–2025.
The start date must be on or before the end date.

The query joins Complaint and Problem by complaint ID and includes only
problems with `problem_duplicate_flag = 'N'`. Results are ordered by
received date descending, then complaint ID descending, then problem ID
descending.

Each returned object represents one Problem. A Complaint can appear in
multiple rows, and pagination can split its Problems across pages.
The returned row count is not a distinct complaint count.

| Response field | Type | Description |
| --- | --- | --- |
| `complaint_id` | String | Original complaint ID |
| `received_date` | Date string | Received date in `YYYY-MM-DD` format |
| `complaint_status` | String | `OPEN` or `CLOSE` |
| `problem_id` | String | Original problem ID |
| `major_category` | String or null | Problem's major category |
| `minor_category` | String or null | Problem's minor category |
| `problem_status` | String | `OPEN` or `CLOSE` |
| `status_description` | String or null | Source status description |

IDs remain strings to preserve BIGINT precision. Statuses reflect the
imported snapshot.

- `200`: Returns an array. No matching records returns `[]`, including
  a validly formatted building ID that does not exist.
- `400`: Invalid building ID, date range, or pagination parameters.
- `500`: Database query failure, using the shared error response.

Example request:

```text
/api/buildings/790/complaints?start_date=2023-01-01&end_date=2025-12-31&limit=10&offset=0
```

### Q4 — Monthly complaint trend

`GET /api/buildings/:buildingId/complaints/monthly` supports the monthly trend
chart on the building profile page. The required `buildingId` path parameter
follows the Q2 rules. It accepts the following query parameters.

| Query parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `start_date` | Date string | No | `2023-01-01` | Inclusive beginning of the trend |
| `end_date` | Date string | No | `2025-12-31` | Inclusive end of the trend |

Dates follow the shared date rules above. Each returned month counts complaint
rows for the selected building, including complaints with only duplicate problems.
Months are derived from citywide complaints and ordered oldest first. A returned
month with no complaints for this building receives zero; months with no citywide
complaints are omitted. No pagination is applied.
An unknown building returns HTTP 404 with `{"error":"Building not found"}`.

| Response field | Type | Description |
| --- | --- | --- |
| `month` | String | Month in `YYYY-MM` format |
| `monthly_complaints` | String | Complaints received for this building that month |

```text
/api/buildings/790/complaints/monthly?start_date=2024-01-01&end_date=2024-12-31
```

### Q5 — Complaints by category

`GET /api/buildings/:buildingId/complaints/by-category` supports the category
breakdown on the building profile page. The required `buildingId` path
parameter follows the Q2 rules. There are no query parameters.

Problems flagged as duplicates are excluded. A complaint with problems in
several categories counts once in each of those categories. Results are
ordered by complaint count, highest first. A building with no complaints
returns an empty array. An unknown building returns HTTP 404 with
`{"error":"Building not found"}`.

| Response field | Type | Description |
| --- | --- | --- |
| `major_category` | String or null | Problem category, such as HEAT/HOT WATER |
| `complaints` | String | Distinct complaints with a problem in this category |
| `problems` | String | Non-duplicate problems in this category |
| `most_recent` | Date string | Most recent complaint date in this category |

```text
/api/buildings/790/complaints/by-category
```

### Q6 — Persistent violation buildings

`GET /api/analytics/persistent-violations` supports highlighting buildings
with recurring problems on the neighborhood page. Optional query parameters:

| Parameter | Default | Description |
| --- | --- | --- |
| `borough` | All | Borough name, case-insensitive |
| `zip` | All | Five-digit ZIP; combined with borough when both are supplied |
| `limit` | `50` | Page size, from 1 to 200 |
| `offset` | `0` | Nonnegative integer pagination offset |

Returns active buildings with lifecycle Building that received at least five
Class B or C violations inspected in 2023 and have none of them marked Close.
For each, it counts distinct complaints with non-duplicate problems received
in 2025, to show whether problems are still being reported. Buildings with no
2025 complaints receive zero. Results are ordered by 2023 Class B/C violation
count, then 2025 complaint count, both highest first, with building ID breaking
ties. Pagination is applied after filtering and ordering.

| Response field | Type | Description |
| --- | --- | --- |
| `building_id` | String | Building identifier |
| `house_number`, `street_name` | String or null | Recorded address |
| `boro` | String | Borough |
| `zip` | String or null | ZIP code |
| `bc_violations_2023` | String | Class B/C violations inspected in 2023 |
| `complaints_2025` | String | Distinct complaints received in 2025 |
| `total_count` | String | Rows matching the filters before `limit`/`offset`, repeated on every row |

```text
/api/analytics/persistent-violations?borough=BROOKLYN&limit=50&offset=0
```

### Q7 — ZIP rankings

`GET /api/analytics/zip/:zip/rankings` supports neighborhood rankings with
user-selected dates and apartment counts. The required `zip` path parameter
is a five-digit string. Query parameters are the shared date, apartment, and
pagination parameters above.

The query counts distinct complaints with at least one non-duplicate problem
and counts Class B/C violations inspected in the same inclusive date range.
Only active buildings with lifecycle Building and positive apartment counts
qualify. Buildings with no matching complaints or violations receive zeros.
Higher complaint rates rank first, with Class B/C rates breaking ties. Equal
rates share a rank, with gaps following ties. Building ID gives a stable
order within a tie.

Each returned object includes `building_id`, `house_number`, `street_name`,
`boro`, `zip`, and `apartments`, with the types described under Q1, plus the
following fields.

| Response field | Type | Description |
| --- | --- | --- |
| `rank` | String | Rank within the selected cohort |
| `complaints` | String | Distinct qualifying complaint count |
| `complaints_per_100_apts` | Number | Complaint count × 100 / apartments |
| `class_b`, `class_c` | String | Violation counts for each class |
| `bc_per_100_apts` | Number | Combined B/C count × 100 / apartments |
| `total_count` | String | Rows matching the filters before `limit`/`offset`, repeated on every row |

```text
/api/analytics/zip/11697/rankings?start_date=2024-01-01&end_date=2025-12-31&min_apartments=10&max_apartments=100
```

### Q8 — Building shortlist

`GET /api/buildings/shortlist` supports choosing complaint-rate limits and
finding qualifying buildings. It accepts the shared date, apartment, and
pagination parameters plus the following query parameters.

| Query parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `zip` | String | Yes | None | Exactly five digits |
| `heat_max` | Number | No | 5 | Maximum HEAT/HOT WATER complaints per 100 apartments |
| `plumbing_max` | Number | No | 3 | Maximum PLUMBING complaints per 100 apartments |
| `safety_max` | Number | No | 6 | Maximum SAFETY complaints per 100 apartments |

All three rate caps apply and accept values from 0 to 1000000000, including
decimals. Each category counts distinct complaints with non-duplicate
problems during the selected date range. Missing categories receive a zero
rate. Rates equal to their caps qualify. Candidates must be active buildings
with lifecycle Building and positive apartment counts. Any Class C violation
marked Open in the imported snapshot excludes the building, regardless of
inspection date.

Each object includes `building_id`, `house_number`, `street_name`, `boro`,
`zip`, and `apartments`, with the types described under Q1, plus the following
fields.

| Response field | Type | Description |
| --- | --- | --- |
| `complaints_in_selected_categories` | String | Sum of the three category complaint counts. A complaint spanning categories can contribute more than once |
| `heat_per_100_apts` | Number | HEAT/HOT WATER complaint rate |
| `plumbing_per_100_apts` | Number | PLUMBING complaint rate |
| `safety_per_100_apts` | Number | SAFETY complaint rate |

Results are ordered by summed category complaint count ascending, then
building ID.

```text
/api/buildings/shortlist?zip=10003&heat_max=5&plumbing_max=3&safety_max=6&limit=10
```


### Q9 — Problem category frequencies

`GET /api/problem-categories` supports major/minor category filter menus.
There are no path or query parameters and no pagination.

Returns an array with one row per major/minor category pair, ordered by problem
count descending. Problems marked as duplicates (`Y`) are excluded using
`problem_duplicate_flag IS DISTINCT FROM 'Y'`. Counts represent problems, not
distinct complaints. No matching problems returns an empty array. The shared
HTTP 200 and 500 response rules apply.

| Response field | Type | Description |
| --- | --- | --- |
| `major_category` | String or null | Major problem category |
| `minor_category` | String or null | Minor problem category |
| `num_problems` | String | Non-duplicate problem count for the category pair |

```text
/api/problem-categories
```

### Q10 — ZIP benchmarks

`GET /api/analytics/zip/:zip/benchmarks` benchmarks buildings
against their ZIP code. The required `zip` path parameter is a five-digit
string. Optional `limit` (default 50, range 1–200) and `offset` (default 0,
nonnegative integer) query parameters control pagination.

Only active buildings with lifecycle Building and positive apartment counts
qualify. Rates count distinct complaints with non-duplicate problems and all
imported Class B/C violations, each per 100 apartments and rounded.
Percentiles use `PERCENT_RANK` within the ZIP, from 0 (lowest rate) to 1
(highest rate), so higher means worse relative to building size. Results are
ordered by complaint percentile, highest first, with building ID breaking ties.
Percentiles are calculated across all qualifying buildings in the ZIP before
pagination. A ZIP with no qualifying
buildings returns an empty array.

| Response field | Type | Description |
| --- | --- | --- |
| `building_id` | String | Building identifier |
| `house_number`, `street_name` | String or null | Recorded address |
| `zip` | String | ZIP code |
| `apts` | Integer | Legal Class A apartment count |
| `complaint_rate` | Number | Complaints per 100 apartments |
| `complaint_percentile` | Number | Complaint rate percentile within the ZIP |
| `bc_rate` | Number | Class B/C violations per 100 apartments |
| `bc_percentile` | Number | Class B/C rate percentile within the ZIP |

```text
/api/analytics/zip/11697/benchmarks?limit=50&offset=0
```

### Q11 — Area monthly trends

`GET /api/analytics/trends` supports the neighborhood trends page. It returns
one row per calendar month in the requested range, including months with no
activity, for active buildings with lifecycle Building in the selected area.

| Query parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `borough` | String enum | One of `borough` or `zip` | None | MANHATTAN, BRONX, BROOKLYN, QUEENS, or STATEN ISLAND, case-insensitive |
| `zip` | String | One of `borough` or `zip` | None | Exactly five digits. When both are given, both filters apply |
| `start_date` | Date string | No | `2023-01-01` | Inclusive beginning of the analysis period |
| `end_date` | Date string | No | `2025-12-31` | Inclusive end of the analysis period |
| `categories` | String | No | All categories | Comma-separated major categories, case-insensitive, such as `HEAT/HOT WATER,PLUMBING` |

Omitting both `borough` and `zip` returns HTTP 400. Complaints count distinct
complaints with at least one non-duplicate problem in the selected categories.
Violations count Class B/C violations by inspection month and are not affected
by `categories`. The complaint rate uses only buildings with a positive
apartment count, so it is null when the area has no such buildings.

| Response field | Type | Description |
| --- | --- | --- |
| `month` | String | Month in `YYYY-MM` format |
| `complaints` | String | Distinct qualifying complaint count |
| `problems` | String | Non-duplicate problem count |
| `buildings_with_complaints` | String | Buildings with at least one qualifying complaint |
| `class_b`, `class_c` | String | Violation counts for each class |
| `complaints_per_100_apts` | Number or null | Complaints in buildings with apartments × 100 / area apartments |
| `area_buildings` | String | Active buildings in the area |
| `area_apartments` | String | Total apartments in the area |

```text
/api/analytics/trends?borough=BRONX&start_date=2025-01-01&end_date=2025-06-30&categories=HEAT%2FHOT%20WATER,PLUMBING
```

### Q12 — Building peer benchmark

`GET /api/buildings/:buildingId/peers` returns peer-group benchmarks for a
selected building. The required `buildingId` path
parameter is validated as in Q2. Peers are active buildings with lifecycle
Building in the same ZIP whose apartment count is within the tolerance of the
selected building's count. The selected building is always included in the
ranking, even when inactive.

| Query parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `tolerance` | Number | No | 0.25 | Apartment-count range as a fraction, from 0 to 1. 0.25 means ±25% |
| `start_date` | Date string | No | `2023-01-01` | Inclusive beginning of the analysis period |
| `end_date` | Date string | No | `2025-12-31` | Inclusive end of the analysis period |

Returns one object, or HTTP 404 with
`{"error":"Building not found or has no apartment count"}` when the building
does not exist or lacks a positive apartment count. Percentiles use
`PERCENT_RANK` over the selected building and its peers, so higher values mean
a worse rate relative to building size. Peer medians exclude the selected
building.

| Response field | Type | Description |
| --- | --- | --- |
| `building_id` | String | Building identifier |
| `house_number`, `street_name` | String or null | Recorded address |
| `boro` | String | Borough |
| `zip` | String or null | ZIP code |
| `apartments` | Integer | Legal Class A apartment count |
| `peer_min_apartments`, `peer_max_apartments` | Integer | Apartment-count range used for peers |
| `peer_count` | String | Number of peers, excluding the selected building |
| `complaints` | String | Distinct qualifying complaint count |
| `complaints_per_100_apts` | Number | Complaint count × 100 / apartments |
| `complaint_percentile` | Number | Complaint-rate percentile from 0 to 1 |
| `peer_median_complaints_per_100_apts` | Number or null | Median peer complaint rate |
| `bc_violations` | String | Class B/C violations inspected in the period |
| `bc_per_100_apts` | Number | Class B/C count × 100 / apartments |
| `bc_percentile` | Number | Class B/C rate percentile from 0 to 1 |
| `peer_median_bc_per_100_apts` | Number or null | Median peer Class B/C rate |

```text
/api/buildings/790/peers?tolerance=0.25&start_date=2023-01-01&end_date=2025-12-31
```


### Violation history

`GET /api/buildings/:buildingId/violations` supports the filterable violation
history on the building profile page (Milestone 2 feature 3). The required
`buildingId` path parameter follows the Q2 rules. Every imported violation is
eligible, including older records retained because they were open, so there is
no date filter.

| Query parameter | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | String | No | All classes | Comma-separated violation classes: A, B, C, or I, case-insensitive |
| `status` | String | No | Both | `Open` or `Close`, case-insensitive |
| `limit`, `offset` | Integer | No | See shared parameters | Pagination |

Results are ordered by inspection date, newest first with missing dates last,
then violation ID descending. An unknown building returns HTTP 404 with
`{"error":"Building not found"}`.

| Response field | Type | Description |
| --- | --- | --- |
| `violation_id` | String | Violation identifier |
| `violation_class` | String | A, B, C, or I |
| `inspection_date` | Date string or null | Inspection date in `YYYY-MM-DD` format |
| `nov_description` | String or null | Notice of violation description |
| `current_status` | String or null | Source status description |
| `current_status_date` | Date string or null | Date of the current status |
| `violation_status` | String | `Open` or `Close` in the imported snapshot |
| `total_count` | String | Rows matching the filters before `limit`/`offset`, repeated on every row |

```text
/api/buildings/790/violations?class=B,C&status=Open&limit=25
```

The implemented queries use the existing route groups. Their current inputs
can be supplied directly by the client.
