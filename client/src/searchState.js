// Pure helpers for the search page (kept separate so they can be unit-checked).

export const PAGE_SIZE = 40;

// "11226" -> zip search, anything else -> address substring
export function parseQuery(text) {
  const q = (text ?? '').trim();
  if (!q) return { zip: '', address: '' };
  if (/^\d{5}$/.test(q)) return { zip: q, address: '' };
  return { zip: '', address: q };
}

export const LIMIT_PRESETS = [
  { value: 'any', label: 'Any', limits: { heat_max: '1000000000', plumbing_max: '1000000000', safety_max: '1000000000' } },
  { value: 'strict', label: 'Strict', limits: { heat_max: '2', plumbing_max: '1', safety_max: '2' } },
  { value: 'default', label: 'Default', limits: { heat_max: '5', plumbing_max: '3', safety_max: '6' } },
  { value: 'lenient', label: 'Lenient', limits: { heat_max: '10', plumbing_max: '6', safety_max: '12' } },
];

export function matchPreset(limits) {
  return LIMIT_PRESETS.find((p) =>
    p.limits.heat_max === limits.heat_max && p.limits.plumbing_max === limits.plumbing_max && p.limits.safety_max === limits.safety_max,
  )?.value ?? null;
}

// "minLat,minLng,maxLat,maxLng" <-> Q1 bounding-box params
export function encodeArea(b) {
  return [b.min_lat, b.min_lng, b.max_lat, b.max_lng].join(',');
}
export function decodeArea(text) {
  const parts = (text ?? '').split(',');
  if (parts.length !== 4 || parts.some((p) => !/^-?\d+(\.\d+)?$/.test(p))) return null;
  const [min_lat, min_lng, max_lat, max_lng] = parts;
  return { min_lat, max_lat, min_lng, max_lng };
}

// Quartile shading for shortlist markers (light = fewer complaints).
export function quartileTones(values) {
  if (!values.length) return { tone: () => 'ramp-1', min: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  const breaks = [q(0.25), q(0.5), q(0.75)];
  const tone = (v) => (v <= breaks[0] ? 'ramp-1' : v <= breaks[1] ? 'ramp-2' : v <= breaks[2] ? 'ramp-3' : 'ramp-4');
  return { tone, min: sorted[0], max: sorted.at(-1) };
}
