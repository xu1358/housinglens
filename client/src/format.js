// Display formatting. IDs and counts arrive as strings (PostgreSQL BIGINT);
// rates and percentiles arrive as numbers.

// "WEST 133RD STREET" -> "West 133rd Street"
export function titleCase(value) {
  if (!value) return '';
  return String(value)
    .toLowerCase()
    .replace(/(^|[\s\-/(])([a-z])/g, (_, before, letter) => before + letter.toUpperCase());
}

export function address(row) {
  const parts = [row?.house_number, titleCase(row?.street_name)].filter(Boolean);
  return parts.length ? parts.join(' ') : 'Address not recorded';
}

export function place(row) {
  return [titleCase(row?.boro), row?.zip].filter(Boolean).join(' ');
}

export function count(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString('en-US') : String(value);
}

export function rate(value, digits = 1) {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '—';
}

// PERCENT_RANK 0..1 → "62nd"
export function percentile(value) {
  if (value === null || value === undefined) return '—';
  const n = Math.round(Number(value) * 100);
  if (!Number.isFinite(n)) return '—';
  const mod100 = n % 100;
  const suffix = mod100 >= 11 && mod100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
  return `${n}${suffix}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function date(value) {
  if (!value) return '—';
  const [y, m, d] = String(value).slice(0, 10).split('-');
  if (!d) return String(value);
  return `${MONTHS[Number(m) - 1]} ${Number(d)}, ${y}`;
}

export function month(value) {
  if (!value) return '—';
  const [y, m] = String(value).split('-');
  return `${MONTHS[Number(m) - 1]} ${y}`;
}

// Every YYYY-MM between two YYYY-MM-DD dates, inclusive.
export function monthRange(startDate, endDate) {
  const out = [];
  let [y, m] = startDate.split('-').map(Number);
  const [ey, em] = endDate.split('-').map(Number);
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

export function categoryLabel(value) {
  return value ? titleCase(value) : 'Uncategorized';
}
