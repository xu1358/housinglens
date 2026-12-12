// One function per API route. Every call returns parsed JSON or throws an
// ApiError whose message is the server's {"error": "..."} text.

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function query(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    // leave out empty values and empty lists (the API rejects an empty categories=)
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value) && value.length === 0) continue;
    search.set(key, Array.isArray(value) ? value.join(',') : String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

async function get(path, params, signal) {
  // build the URL outside the try so a coding error is not reported as a network failure
  const url = `/api${path}${query(params)}`;
  let response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new ApiError('Could not reach the HousingLens API. Is the server running?', 0);
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    // non-JSON body (for example, the dev proxy's own error page)
  }
  if (!response.ok) {
    throw new ApiError(body?.error ?? `Request failed (${response.status})`, response.status);
  }
  return body;
}

const id = (value) => encodeURIComponent(value);

export const api = {
  // Q1: search active buildings (borough, zip, address, optional bounding box)
  searchBuildings: (params, signal) => get('/buildings', params, signal),
  // Q2: building profile with total and open violation counts
  building: (buildingId, signal) => get(`/buildings/${id(buildingId)}`, null, signal),
  // Q3: complaint and problem history
  complaints: (buildingId, params, signal) => get(`/buildings/${id(buildingId)}/complaints`, params, signal),
  // Q4: monthly complaint trend
  monthlyComplaints: (buildingId, params, signal) =>
    get(`/buildings/${id(buildingId)}/complaints/monthly`, params, signal),
  // Q5: complaints by major category
  complaintsByCategory: (buildingId, signal) =>
    get(`/buildings/${id(buildingId)}/complaints/by-category`, null, signal),
  // Violation history (class and status filters)
  violations: (buildingId, params, signal) => get(`/buildings/${id(buildingId)}/violations`, params, signal),
  // Q6: persistent Class B/C violation buildings
  persistentViolations: (params, signal) => get('/analytics/persistent-violations', params, signal),
  // Q7: ZIP rankings
  zipRankings: (zip, params, signal) => get(`/analytics/zip/${id(zip)}/rankings`, params, signal),
  // Q8: shortlist
  shortlist: (params, signal) => get('/buildings/shortlist', params, signal),
  // Q9: problem category frequencies
  problemCategories: (signal) => get('/problem-categories', null, signal),
  // Q10: ZIP benchmark percentiles
  zipBenchmarks: (zip, params, signal) => get(`/analytics/zip/${id(zip)}/benchmarks`, params, signal),
  // Q10, every page for one ZIP (the comparison needs each building's own row)
  zipBenchmarksAll: async (zip, signal) => {
    const rows = [];
    for (let offset = 0; offset < 20000; offset += 200) {
      const page = await get(`/analytics/zip/${id(zip)}/benchmarks`, { limit: 200, offset }, signal);
      rows.push(...page);
      if (page.length < 200) break;
    }
    return rows;
  },
  // Q11: area monthly trends
  areaTrends: (params, signal) => get('/analytics/trends', params, signal),
  // Q12: peer benchmark for one building
  peers: (buildingId, params, signal) => get(`/buildings/${id(buildingId)}/peers`, params, signal),
};

// Q9 is static for a session, so it is fetched once and shared by every page.
let categoriesPromise = null;
export function loadProblemCategories() {
  if (!categoriesPromise) {
    categoriesPromise = api.problemCategories().catch((error) => {
      categoriesPromise = null;
      throw error;
    });
  }
  return categoriesPromise;
}

export const BOROUGHS = ['MANHATTAN', 'BRONX', 'BROOKLYN', 'QUEENS', 'STATEN ISLAND'];
export const DATA_START = '2023-01-01';
export const DATA_END = '2025-12-31';
