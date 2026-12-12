HousingLens uses NYC Open Data to help users compare New York City buildings by their housing complaints and maintenance code violations.

## Data

The cleaning scripts use three datasets published by the NYC Department of Housing Preservation and Development (HPD). They include all buildings in the HPD building dataset, complaints received in 2023–2025, and violations inspected in 2023–2025. The violation data also includes records marked Open at the time of download, regardless of inspection date.

The scripts produce four CSV files for PostgreSQL: buildings, complaints, problems, and violations. A complaint can contain multiple problems, so complaints and problems are stored separately.

## Repository structure

| Directory | Contents |
| --- | --- |
| `config/` | Dataset IDs and download settings |
| `scripts/` | Python scripts for downloading, inspecting, cleaning, and validating the data |
| `sql/` | PostgreSQL table definitions |
| `server/` | Node.js and Express API |
| `docs/` | Project documentation, including the data cleaning rules |
| `reports/` | Validation results for the cleaned data |
| `data/` | Local copies of downloaded data and cleaned CSV files, excluded from Git |

See [Data cleaning](docs/data_cleaning.md) for the cleaning decisions and row counts, and the [validation report](reports/final_validation_20261103T195625_470172Z.json) for the checks performed on the four output files.

## API development

See the [server README](server/README.md) for local setup, startup commands,
database configuration, and the implemented API routes.
