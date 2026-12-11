"""Place each building's map point inside its footprint instead of on the street.

public.building coordinates come from complaint/violation records, which NYC
geocodes to the street centerline in front of the address. This script:

1. downloads each HPD building's BIN from "Buildings Subject to HPD Jurisdiction"
   (kj4p-ruqc), the same source as public.building;
2. downloads the matching outlines from NYC "Building Footprints" (5zhs-2jue);
3. computes one point guaranteed to lie inside each footprint;
4. writes data/locations/building_locations.csv plus a JSON report; and
5. with --load, creates public.building_location (sql/building_location.sql)
   and loads it. Loading needs an account with CREATE on schema public.

Downloads use only the standard library, so a dry run works without the
project's virtual environment. --load needs psycopg and python-dotenv
(requirements.txt).

Examples (from the repository root):
    python scripts/load_building_locations.py --zip 11206     # sample, CSV only
    python scripts/load_building_locations.py                 # all buildings, CSV only
    python scripts/load_building_locations.py --load          # all buildings, then load
"""

import argparse
import csv
import json
import math
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASE_URL = "https://data.cityofnewyork.us/resource"
HPD_BUILDINGS = "kj4p-ruqc"
FOOTPRINTS = "5zhs-2jue"
OUT_DIR = ROOT / "data" / "locations"
PAGE_SIZE = 50_000
BIN_BATCH = 300
FIELDS = ["building_id", "bin", "latitude", "longitude", "source"]


# ---------------------------------------------------------------- downloads

def get_json(dataset, params, attempts=5):
    url = f"{BASE_URL}/{dataset}.json?{urllib.parse.urlencode(params)}"
    for attempt in range(1, attempts + 1):
        try:
            request = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "housinglens-pipeline"})
            with urllib.request.urlopen(request, timeout=120) as response:
                return json.load(response)
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as error:
            if attempt == attempts:
                raise
            wait = 2 ** attempt
            print(f"  retry {attempt} after error: {error} (waiting {wait}s)", flush=True)
            time.sleep(wait)


def valid_bin(value):
    """BINs are 7 digits starting with the borough code. x000000 BINs are placeholders."""
    text = str(value or "").strip()
    if len(text) != 7 or not text.isdigit() or text[0] not in "12345":
        return None
    if text[1:] == "000000":
        return None
    return int(text)


def load_hpd_bins(zip_code=None):
    rows = {}
    offset = 0
    where = f"zip='{zip_code}'" if zip_code else None
    while True:
        params = {"$select": "buildingid,bin", "$order": "buildingid", "$limit": PAGE_SIZE, "$offset": offset}
        if where:
            params["$where"] = where
        page = get_json(HPD_BUILDINGS, params)
        for raw in page:
            try:
                rows[int(raw["buildingid"])] = valid_bin(raw.get("bin"))
            except (KeyError, ValueError):
                continue
        print(f"HPD buildings: {len(rows):,} read", flush=True)
        if len(page) < PAGE_SIZE:
            return rows
        offset += PAGE_SIZE


def keep_largest(footprints, areas, raw, wanted):
    b = valid_bin(raw.get("bin"))
    geom = raw.get("the_geom")
    if b is None or not geom or b not in wanted:
        return
    area = float(raw.get("shape_area") or 0)
    if b not in footprints or area > areas[b]:
        footprints[b] = geom
        areas[b] = area


def scan_all_footprints(wanted):
    """Full run: page through every footprint (~1.1M, ~22 pages) and keep the wanted BINs.
    Much faster than querying BINs in batches when most of the city is needed."""
    footprints, areas = {}, {}
    offset = 0
    while True:
        page = get_json(FOOTPRINTS, {"$select": "bin,the_geom,shape_area", "$order": ":id", "$limit": PAGE_SIZE, "$offset": offset})
        for raw in page:
            keep_largest(footprints, areas, raw, wanted)
        offset += len(page)
        print(f"Footprints: {offset:,} scanned, {len(footprints):,} matched", flush=True)
        if len(page) < PAGE_SIZE:
            return footprints


def load_footprints(bins):
    """Returns {bin: geometry} keeping the largest footprint when a BIN has several."""
    if len(bins) > 20_000:
        return scan_all_footprints(set(bins))
    footprints = {}
    areas = {}
    wanted = set(bins)
    bins = sorted(bins)
    for start in range(0, len(bins), BIN_BATCH):
        batch = bins[start:start + BIN_BATCH]
        in_list = ",".join(f"'{b}'" for b in batch)
        page = get_json(FOOTPRINTS, {"$select": "bin,the_geom,shape_area", "$where": f"bin in({in_list})", "$limit": 5000})
        for raw in page:
            keep_largest(footprints, areas, raw, wanted)
        done = min(start + BIN_BATCH, len(bins))
        if done == len(bins) or (start // BIN_BATCH) % 50 == 0:
            print(f"Footprints: {done:,}/{len(bins):,} BINs queried, {len(footprints):,} matched", flush=True)
    return footprints


# ---------------------------------------------------------------- geometry

def ring_area_centroid(ring):
    """Signed area and centroid of a ring of (x, y) in a local planar frame."""
    area = cx = cy = 0.0
    for (x0, y0), (x1, y1) in zip(ring, ring[1:] + ring[:1]):
        cross = x0 * y1 - x1 * y0
        area += cross
        cx += (x0 + x1) * cross
        cy += (y0 + y1) * cross
    area /= 2
    if abs(area) < 1e-18:
        xs, ys = zip(*ring)
        return 0.0, (sum(xs) / len(xs), sum(ys) / len(ys))
    return area, (cx / (6 * area), cy / (6 * area))


def point_in_ring(x, y, ring):
    inside = False
    for (x0, y0), (x1, y1) in zip(ring, ring[1:] + ring[:1]):
        if (y0 > y) != (y1 > y) and x < (x1 - x0) * (y - y0) / (y1 - y0) + x0:
            inside = not inside
    return inside


def point_in_polygon(x, y, rings):
    return point_in_ring(x, y, rings[0]) and not any(point_in_ring(x, y, hole) for hole in rings[1:])


def scanline_point(rings, y):
    """Midpoint of the widest inside segment of a horizontal line at y."""
    xs = []
    for ring in rings:
        for (x0, y0), (x1, y1) in zip(ring, ring[1:] + ring[:1]):
            if (y0 > y) != (y1 > y):
                xs.append(x0 + (y - y0) * (x1 - x0) / (y1 - y0))
    xs.sort()
    best = None
    for a, b in zip(xs[0::2], xs[1::2]):
        if best is None or b - a > best[1] - best[0]:
            best = (a, b)
    return None if best is None else ((best[0] + best[1]) / 2, y)


def interior_point(geometry):
    """A (lat, lng) inside the footprint: the centroid when it is inside, else a scanline midpoint."""
    if geometry.get("type") == "Polygon":
        polygons = [geometry["coordinates"]]
    elif geometry.get("type") == "MultiPolygon":
        polygons = geometry["coordinates"]
    else:
        return None
    # Local planar frame centered on the first vertex: x = (lng - lng0) * cos(lat0), y = lat - lat0.
    # Centering avoids floating-point cancellation; raw coordinates are huge next to a footprint.
    lng0, lat0 = polygons[0][0][0]
    k = math.cos(math.radians(lat0))
    best = None
    for poly in polygons:
        rings = [[((lng - lng0) * k, lat - lat0) for lng, lat in ring[:-1]] for ring in poly]  # GeoJSON rings repeat the first point
        rings = [r for r in rings if len(r) >= 3]
        if not rings:
            continue
        area, _ = ring_area_centroid(rings[0])
        if best is None or abs(area) > best[0]:
            best = (abs(area), rings)
    if best is None:
        return None
    rings = best[1]
    _, (cx, cy) = ring_area_centroid(rings[0])
    if not point_in_polygon(cx, cy, rings):
        # concave footprint (L, U shapes): try scanlines through the centroid and nearby
        ys = [y for _, y in rings[0]]
        span = max(ys) - min(ys)
        for offset in (0, 0.25, -0.25, 0.1, -0.1, 0.4, -0.4):
            point = scanline_point(rings, cy + offset * span)
            if point and point_in_polygon(*point, rings):
                cx, cy = point
                break
        else:
            return None
    return lat0 + cy, lng0 + cx / k


# ---------------------------------------------------------------- load

def load_database(csv_path):
    import psycopg
    from psycopg import sql
    from dotenv import dotenv_values

    env = dotenv_values(ROOT / ".env")
    conninfo = {
        "host": env["DB_HOST"], "port": env.get("DB_PORT", "5432"), "dbname": env["DB_NAME"],
        "user": env["DB_USER"], "password": env["DB_PASSWORD"],
        "sslmode": "verify-full", "sslrootcert": str(ROOT / env["DB_SSLROOTCERT"]),
    }
    ddl = (ROOT / "sql" / "building_location.sql").read_text(encoding="utf-8")
    with psycopg.connect(**conninfo) as conn, conn.cursor() as cur:
        cur.execute(ddl)
        cur.execute("CREATE TEMP TABLE staging_location (LIKE public.building_location) ON COMMIT DROP")
        with csv_path.open("r", encoding="utf-8", newline="") as source, \
                cur.copy("COPY staging_location (building_id, bin, latitude, longitude, source) FROM STDIN WITH (FORMAT CSV, HEADER true)") as copy:
            while chunk := source.read(1 << 20):
                copy.write(chunk)
        cur.execute("TRUNCATE public.building_location")
        cur.execute("""
            INSERT INTO public.building_location (building_id, bin, latitude, longitude, source)
            SELECT s.building_id, s.bin, s.latitude, s.longitude, s.source
            FROM staging_location s
            JOIN public.building b ON b.building_id = s.building_id
        """)
        loaded = cur.rowcount
        # every account that can read public.building can read the locations too
        cur.execute("""
            SELECT DISTINCT grantee FROM information_schema.role_table_grants
            WHERE table_schema = 'public' AND table_name = 'building' AND privilege_type = 'SELECT'
              AND grantee <> current_user
        """)
        grantees = [row[0] for row in cur.fetchall()]
        for grantee in grantees:
            cur.execute(sql.SQL("GRANT SELECT ON public.building_location TO {}").format(sql.Identifier(grantee)))
        conn.commit()
    print(f"Loaded {loaded:,} rows into public.building_location; SELECT granted to: {', '.join(grantees) or 'none'}")
    return loaded


# ---------------------------------------------------------------- main

def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--zip", help="Only buildings in this ZIP code (for a quick sample)")
    parser.add_argument("--load", action="store_true", help="Create and load public.building_location after writing the CSV")
    args = parser.parse_args()

    started = datetime.now(timezone.utc)
    stats = Counter()
    hpd = load_hpd_bins(args.zip)
    stats["hpd_buildings"] = len(hpd)
    bins = {b for b in hpd.values() if b is not None}
    stats["buildings_with_valid_bin"] = sum(1 for b in hpd.values() if b is not None)
    footprints = load_footprints(bins)

    points = {}
    for b, geom in footprints.items():
        point = interior_point(geom)
        if point is None:
            stats["footprints_without_interior_point"] += 1
        else:
            points[b] = point

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    suffix = f"_{args.zip}" if args.zip else ""
    csv_path = OUT_DIR / f"building_locations{suffix}.csv"
    with csv_path.open("w", encoding="utf-8", newline="") as target:
        writer = csv.writer(target)
        writer.writerow(FIELDS)
        for building_id, b in sorted(hpd.items()):
            if b is None or b not in points:
                stats["buildings_without_footprint_point"] += 1
                continue
            lat, lng = points[b]
            writer.writerow([building_id, b, f"{lat:.7f}", f"{lng:.7f}", "footprint_interior_point"])
            stats["buildings_with_footprint_point"] += 1

    report = {
        "started_utc": started.isoformat(),
        "finished_utc": datetime.now(timezone.utc).isoformat(),
        "zip_filter": args.zip,
        "sources": {"hpd_buildings": HPD_BUILDINGS, "building_footprints": FOOTPRINTS},
        "csv": str(csv_path.relative_to(ROOT)),
        "counts": dict(stats),
    }
    (OUT_DIR / f"building_locations_report{suffix}.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report["counts"], indent=2))

    if args.load:
        if args.zip:
            parser.error("--load uses the full dataset; run without --zip")
        load_database(csv_path)


if __name__ == "__main__":
    main()
