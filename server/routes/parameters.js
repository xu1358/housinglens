// request validation shared by routes

// checks if something is invalid and throws a 400 error
function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  throw error;
}

// checks that the value is actually text and not empty or too long
function text(value, name, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !value.trim() || value.length > 200) {
    invalid(`${name} must be a non-empty string of at most 200 characters`);
  }
  return value.trim();
}

// checks that the value is a valid number and within the allowed range
function number(value, name, fallback, min, max, integer = true) {
  if (value === undefined) return fallback;
  const raw = text(value, name);
  if (!/^\d+(\.\d+)?$/.test(raw)) invalid(`${name} must be a valid number`);
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max || (integer && !Number.isSafeInteger(parsed))) {
    invalid(`${name} must be ${integer ? 'an integer' : 'a number'} between ${min} and ${max}`);
  }
  return parsed;
}

// checks that the zip is 5 digits and makes sure it is there if required
function zip(value, required = false) {
  const parsed = text(value, 'zip', null);
  if ((required && parsed === null) || (parsed !== null && !/^\d{5}$/.test(parsed))) {
    invalid('zip must be a five-digit ZIP code');
  }
  return parsed;
}

// checks that the building ID is a valid positive ID
function buildingId(value) {
  const parsed = text(value, 'buildingId');
  if (!/^[1-9]\d{0,18}$/.test(parsed) || BigInt(parsed) > 9223372036854775807n) {
    invalid('buildingId must be a positive PostgreSQL BIGINT');
  }
  return parsed;
}

// checks that the date is valid and inside our dataset's date range
function date(value, name, fallback) {
  const parsed = text(value, name, fallback);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(parsed) || parsed < '2023-01-01' || parsed > '2025-12-31') {
    invalid(`${name} must be a date between 2023-01-01 and 2025-12-31 in YYYY-MM-DD format`);
  }
  const timestamp = Date.parse(parsed);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== parsed) {
    invalid(`${name} must be a valid calendar date`);
  }
  return parsed;
}

// checks that the borough is one of the five NYC boroughs (case-insensitive)
const BOROUGHS = ['MANHATTAN', 'BRONX', 'BROOKLYN', 'QUEENS', 'STATEN ISLAND'];
function borough(value) {
  const parsed = text(value, 'borough', null)?.toUpperCase() ?? null;
  if (parsed !== null && !BOROUGHS.includes(parsed)) {
    invalid(`borough must be ${BOROUGHS.slice(0, -1).join(', ')}, or ${BOROUGHS.at(-1)}`);
  }
  return parsed;
}

// splits a comma-separated list of major categories, or null for all categories
function categories(value) {
  const parsed = text(value, 'categories', null);
  if (parsed === null) return null;
  const list = [...new Set(parsed.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean))];
  if (!list.length) invalid('categories must list at least one major category');
  return list;
}

// gets and checks a date range for history and rate queries
function dateRange(query) {
  const startDate = date(query.start_date, 'start_date', '2023-01-01');
  const endDate = date(query.end_date, 'end_date', '2025-12-31');
  if (startDate > endDate) invalid('start_date must be on or before end_date');
  return { startDate, endDate };
}

// gets and checks the common filters like dates and apartment range
function filters(query) {
  const { startDate, endDate } = dateRange(query);
  const minApartments = number(query.min_apartments, 'min_apartments', 1, 1, 2147483647);
  const maxApartments = number(query.max_apartments, 'max_apartments', 2147483647, 1, 2147483647);
  if (minApartments > maxApartments) invalid('min_apartments must be at most max_apartments');
  return { startDate, endDate, minApartments, maxApartments, ...pagination(query) };
}

// checks an optional map bounding box; all four corners must be given together
// latitude and longitude are signed decimals, so they are parsed here instead of with number()
function boundingBox(query) {
  const keys = ['min_lat', 'max_lat', 'min_lng', 'max_lng'];
  const given = keys.filter((key) => query[key] !== undefined);
  if (!given.length) return null;
  if (given.length !== keys.length) invalid('min_lat, max_lat, min_lng, and max_lng must be given together');
  const [minLat, maxLat, minLng, maxLng] = keys.map((key) => {
    const raw = text(query[key], key);
    if (!/^-?\d+(\.\d+)?$/.test(raw)) invalid(`${key} must be a decimal number`);
    return Number(raw);
  });
  if (minLat < -90 || maxLat > 90 || minLng < -180 || maxLng > 180) {
    invalid('latitude must be between -90 and 90 and longitude between -180 and 180');
  }
  if (minLat > maxLat || minLng > maxLng) invalid('min_lat and min_lng must be at most max_lat and max_lng');
  return { minLat, maxLat, minLng, maxLng };
}

// checks a comma-separated list of violation classes, or null for all classes
const VIOLATION_CLASSES = ['A', 'B', 'C', 'I'];
function violationClasses(value) {
  const parsed = text(value, 'class', null);
  if (parsed === null) return null;
  const list = [...new Set(parsed.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean))];
  if (!list.length || list.some((c) => !VIOLATION_CLASSES.includes(c))) {
    invalid('class must be a comma-separated list of A, B, C, or I');
  }
  return list;
}

// checks a violation status of Open or Close (case-insensitive), or null for both
function violationStatus(value) {
  const parsed = text(value, 'status', null);
  if (parsed === null) return null;
  const normalized = parsed.charAt(0).toUpperCase() + parsed.slice(1).toLowerCase();
  if (!['Open', 'Close'].includes(normalized)) invalid('status must be Open or Close');
  return normalized;
}

// gets the limit and offset used for pagination
function pagination(query) {
  return {
    limit: number(query.limit, 'limit', 50, 1, 200),
    offset: number(query.offset, 'offset', 0, 0, 2147483647),
  };
}

// catches errors from async routes and passes them to Express
function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res)).catch(next);
}

module.exports = {
  invalid, text, number, zip, buildingId, date, dateRange, borough, categories, filters, pagination, asyncHandler,
  boundingBox, violationClasses, violationStatus,
};
