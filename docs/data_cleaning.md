# Data Cleaning

I downloaded and cleaned the three NYC Open Data datasets for HousingLens.
I split the complaint data into Complaint and Problem tables, then validated
the four output files.

## Data Sources

| Dataset | Dataset ID | Download scope |
| --- | --- | --- |
| Buildings Subject to HPD Jurisdiction | kj4p-ruqc | All available building records |
| Housing Maintenance Code Complaints and Problems | ygpa-z7cr | Complaints received in 2023–2025 |
| Housing Maintenance Code Violations | wvxf-dwi5 | Inspections in 2023–2025, plus all violations marked Open at extraction |

The data was extracted on November 3, 2026.
The run ID is `20261103T195625_470172Z`.

## Output Files

| File | Database table | Rows |
| --- | --- | ---: |
| buildings.csv | public.building | 381,275 |
| complaints.csv | public.complaint | 1,468,569 |
| problems.csv | public.problem | 2,426,665 |
| violations.csv | public.violation | 4,844,780 |

The files are stored in `data/cleaned/20261103T195625_470172Z/`.
Empty CSV fields represent SQL NULL.

## Cleaning Rules

### IDs and table relationships

I kept the original IDs and checked that primary keys were unique.
No duplicate source primary keys were found in this run.

The complaint source contains one row per Problem, so multiple rows can
belong to the same Complaint. I separated these into two tables and checked
the relationships between Building, Complaint, Problem, and Violation.

I set aside 250 Problem-source rows and 992 Violation rows because their
Building IDs were missing from the Building dataset. Their original values
and exclusion reasons are saved in `data/quarantine/`.

### Missing values and text

I trimmed leading and trailing whitespace and removed null characters.
Descriptions keep their original wording and internal line breaks.
They use TEXT columns and are not truncated.

ZIP codes remain text. I changed two invalid Building ZIP codes to NULL;
another 1,120 were already missing. The application uses ZIP codes from
the Building table.

I changed address markers such as N/A, NULL, UNKNOWN, and ANON to NULL.
Zero-only address values were retained and flagged for review.

Missing apartment counts remain NULL, and zero counts remain zero.
Neither can be used as a rate denominator. Class B room counts are kept
separate from Class A apartment counts.

### Dates and statuses

I used full timestamps when checking dates and comparing status updates.
The cleaned files store DATE values to match the schema, while the raw
files retain the original timestamps.

Two Complaints had conflicting statuses across their Problem rows.
I selected the status with the latest valid timestamp. Both resolved to CLOSE.
This is a cleaning rule.

I changed one invalid Violation inspection date and 26 invalid status dates
to NULL. I kept the affected records and saved their original values for review.
This includes an Open Class C record whose inspection year was recorded as 0219.

I retained and flagged status timestamps that occurred before receipt or
inspection. These values should not be used to calculate handling durations.

### Duplicate flags and violation classes

I retained the 372,113 matched Problems marked `Y` by the source.
For default complaint metrics, queries should filter to `N` Problems and
count distinct Complaint IDs. Category filters should be applied before counting.

I kept violation classes A, B, C, and I. Class I represents information orders;
it is not another severity level above A, B, or C.

## Building Coordinates

The Building source has no latitude or longitude fields. I obtained coordinates
from the complaint and violation records using Building IDs.

I screened coordinate pairs against an approximate NYC bounding box and rounded
them to six decimal places. When a building had multiple pairs within a
100-meter bounding-box diagonal, I selected the most frequent pair.
Ties were resolved by latitude, then longitude.

Each source row contributes one vote, so repeated Problems can affect the result.
This method selects an observed coordinate pair but does not verify its accuracy.

### Footprint locations (map points)

Complaint and violation coordinates are geocoded to the street centerline in
front of an address, so map markers drawn from them sit on the street.
`scripts/load_building_locations.py` places each building inside its footprint
instead: it reads each building's BIN from the HPD Buildings source
(`kj4p-ruqc`), matches it to NYC Building Footprints (`5zhs-2jue`), and stores
one point guaranteed to lie inside the footprint (the area centroid, or a
scanline midpoint for L- or U-shaped buildings) in `public.building` columns
`footprint_latitude` and `footprint_longitude` (`sql/building_footprint.sql`).
The BIN is used only for matching and is not stored: several Building IDs share
one BIN, so storing it would add the dependency bin → footprint point on a non-key
attribute and break 3NF/BCNF.
The original `latitude`/`longitude` are kept. When a BIN has several footprints, the largest is
used. Placeholder BINs (`x000000`) and buildings without a footprint keep the
street coordinates. Several HPD Building IDs can share one BIN (one physical
building filed under several addresses); they share the same point.

Run it from the repository root. A dry run writes
`data/locations/building_locations.csv` and a report; `--load` (run by a member
of `housinglens_developer`, which owns `public.building`) adds the columns and
fills them. Existing SELECT grants on `public.building` cover the new columns.

```sh
python scripts/load_building_locations.py --zip 11206   # sample, CSV only
python scripts/load_building_locations.py --load        # all buildings (about 10 minutes)
```

In a ZIP 11206 sample, 3,477 of 3,960 buildings (88%) received a footprint point.
Citywide, 350,333 of 382,666 HPD buildings did.

- 233,469 buildings received coordinates.
- 147,764 buildings had no usable coordinates.
- 42 buildings had coordinate spreads above 100 meters and were left without coordinates.

All buildings remain in the cleaned data. Buildings without coordinates can
still appear in address searches and other features that do not require map positions.

## Notes for Queries

- Use Complaint `received_date` and Violation `inspection_date` within 2023–2025
  for historical metrics.
- Identify Open Class C records using `violation_class = 'C'` and
  `violation_status = 'Open'`, without an inspection-date filter.
- Open describes the status in the downloaded records, not independently
  verified current physical conditions.
- Calculate rates per 100 apartments only when `legal_class_a > 0`.
  Missing or zero denominators should produce NULL, not a zero rate.
- I retained inactive and non-building lifecycle records. The proposed shortlist
  filters are `record_status = 'Active'` and `lifecycle = 'Building'`, followed
  by the requested rate limits and violation criteria.
- Aggregate Complaints and Violations separately before joining their totals
  to Building. Joining both child tables directly can multiply counts.

The cleaned data contains 591,014 Open Class C records across 85,148 buildings.
Another 157 Open Class C records are in the unmatched-building quarantine.
Excluded or missing records must not be interpreted as evidence that a building
has no maintenance problems.

## Validation and Storage

I ran `validate_cleaned.py` on all four CSV files. The checks passed for:

- File hashes and column order.
- Data types, required values, text lengths, and categories.
- Primary keys and foreign keys.
- Date scope and coordinate pairs.
- Complaint-to-Problem relationships.
- Source and output row counts.
- Duplicate flags and Open Class C retention.

The final report is:
`reports/final_validation_20261103T195625_470172Z.json`

The database table definitions are in `sql/schema.sql`.