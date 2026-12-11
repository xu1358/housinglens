import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, loadProblemCategories, BOROUGHS, DATA_END, DATA_START } from '../api.js';
import { useAsync, useUrlState } from '../hooks.js';
import { address, place, count, titleCase, categoryLabel, date } from '../format.js';
import {
  PAGE_SIZE, parseQuery, LIMIT_PRESETS, matchPreset, encodeArea, decodeArea, quartileTones,
} from '../searchState.js';
import BuildingMap, { NYC_VIEW, PILL_ZOOM, boundsParams } from '../components/BuildingMap.jsx';
import BuildingCard, { SkeletonCard } from '../components/BuildingCard.jsx';
import Popover from '../components/Popover.jsx';
import { Pagination, SortMenu } from '../components/listControls.jsx';
import { Notice } from '../components/ui.jsx';
import { Disclaimer } from '../components/AppShell.jsx';
import { SearchIcon, CloseIcon, DrawIcon, MapIcon, ListIcon } from '../components/icons.jsx';
import './MapSearch.css';

const DEFAULTS = {
  mode: 'search', q: '', borough: '',
  heat_max: '5', plumbing_max: '3', safety_max: '6',
  min_apartments: '', max_apartments: '', start_date: DATA_START, end_date: DATA_END,
  page: '1', sort: '', area: '', move: '1', lat: '', lng: '', z: '',
};

const CATEGORIES = [
  { key: 'heat_max', category: 'HEAT/HOT WATER', label: 'Heat / hot water', rateKey: 'heat_per_100_apts' },
  { key: 'plumbing_max', category: 'PLUMBING', label: 'Plumbing', rateKey: 'plumbing_per_100_apts' },
  { key: 'safety_max', category: 'SAFETY', label: 'Safety', rateKey: 'safety_per_100_apts' },
];

const SORTS = {
  search: [
    { value: 'address', label: 'Address' },
    { value: 'apts_desc', label: 'Apartments (most first)' },
    { value: 'apts_asc', label: 'Apartments (fewest first)' },
  ],
  shortlist: [
    { value: 'fewest', label: 'Fewest complaints' },
    { value: 'heat', label: 'Lowest heat rate' },
    { value: 'plumbing', label: 'Lowest plumbing rate' },
    { value: 'safety', label: 'Lowest safety rate' },
    { value: 'apts_desc', label: 'Apartments (most first)' },
  ],
};

const isZip = (v) => /^\d{5}$/.test(v);
const isRate = (v) => /^\d+(\.\d+)?$/.test(v) && Number(v) <= 1e9;
const isCount = (v) => v === '' || /^[1-9]\d*$/.test(v);

// Every building in a ZIP (Q1, 200 per page, at most 10,000). Used for shortlist
// coordinates (Q8 rows carry none) and for mapping a whole ZIP in search mode.
// Finished downloads are cached per ZIP; a failed or aborted one is retried next time.
const zipCache = new Map();
function loadCoordinates(zip, signal) {
  if (!zipCache.has(zip)) {
    const pending = fetchZipCoordinates(zip, signal);
    zipCache.set(zip, pending);
    pending.catch(() => zipCache.delete(zip));
  }
  return zipCache.get(zip);
}
const ZIP_PAGE = 200;     // Q1's largest page
const ZIP_MAX_PAGES = 50; // 10,000 buildings
const ZIP_PARALLEL = 5;   // pages requested at once
async function fetchZipCoordinates(zip, signal) {
  const byId = new Map();
  for (let first = 0; first < ZIP_MAX_PAGES; first += ZIP_PARALLEL) {
    const batch = await Promise.all(Array.from({ length: ZIP_PARALLEL }, (_, i) =>
      api.searchBuildings({ zip, limit: ZIP_PAGE, offset: (first + i) * ZIP_PAGE }, signal)));
    batch.flat().forEach((r) => byId.set(r.building_id, r));
    if (batch.some((rows) => rows.length < ZIP_PAGE)) return { byId, complete: true };
  }
  return { byId, complete: false };
}

function sortRows(rows, sort, mode) {
  const by = {
    apts_desc: (a, b) => (b.apartments ?? -1) - (a.apartments ?? -1),
    apts_asc: (a, b) => (a.apartments ?? Infinity) - (b.apartments ?? Infinity),
    heat: (a, b) => a.heat_per_100_apts - b.heat_per_100_apts,
    plumbing: (a, b) => a.plumbing_per_100_apts - b.plumbing_per_100_apts,
    safety: (a, b) => a.safety_per_100_apts - b.safety_per_100_apts,
  }[sort];
  if (!by) return rows; // server order: address (search) or fewest complaints (shortlist)
  return [...rows].sort(by);
}

export default function MapSearch() {
  const [state, setState] = useUrlState(DEFAULTS);
  const [queryDraft, setQueryDraft] = useState(state.q);
  const [shape, setShape] = useState(null);
  const [drawSignal, setDrawSignal] = useState(0);
  const [clearSignal, setClearSignal] = useState(0);
  const [hoveredId, setHoveredId] = useState(null);
  const [zoom, setZoom] = useState(Number(state.z) || NYC_VIEW.zoom);
  const [mobileView, setMobileView] = useState('list');
  const [fitKey, setFitKey] = useState(null);
  const fitPending = useRef(!state.lat); // fit to results on first load unless the URL restores a view
  const listRef = useRef(null);

  useEffect(() => setQueryDraft(state.q), [state.q]);

  const mode = state.mode === 'shortlist' ? 'shortlist' : 'search';
  const page = Math.max(1, Number(state.page) || 1);
  const offset = (page - 1) * PAGE_SIZE;
  const { zip, address: addressQuery } = parseQuery(state.q);
  const area = state.move === '1' ? decodeArea(state.area) : null;
  const limits = { heat_max: state.heat_max, plumbing_max: state.plumbing_max, safety_max: state.safety_max };
  const initialView = useMemo(() => (state.lat
    ? { lat: Number(state.lat), lng: Number(state.lng), zoom: Number(state.z) || 15 }
    : NYC_VIEW), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Any non-map change refits the map once its results arrive.
  const update = (patch, { fit = true } = {}) => {
    if (fit) fitPending.current = true;
    setState({ page: '1', ...patch });
  };

  // ---------- Q1 search ----------
  const searchParams = {
    zip, address: addressQuery, borough: state.borough,
    ...(shape?.bounds ?? area ?? {}),
    limit: PAGE_SIZE, offset,
  };
  const hasSearchCriteria = Boolean(zip || addressQuery || state.borough || shape || area);
  const search = useAsync(
    (signal) => api.searchBuildings(searchParams, signal),
    [JSON.stringify(searchParams)],
    mode === 'search' && hasSearchCriteria,
  );

  // ---------- Whole-ZIP map points (search mode) ----------
  // The list pages 40 at a time in address order; the map shows the whole ZIP.
  const mapWholeZip = mode === 'search' && Boolean(zip) && !addressQuery;
  const zipPoints = useAsync((signal) => loadCoordinates(zip, signal), [zip], mapWholeZip);

  // ---------- Q8 shortlist (+ Q1 coordinates) ----------
  const shortlistParams = {
    zip, ...limits,
    min_apartments: state.min_apartments, max_apartments: state.max_apartments,
    start_date: state.start_date, end_date: state.end_date,
    limit: PAGE_SIZE, offset,
  };
  const shortlist = useAsync(
    async (signal) => {
      const [rows, coords] = await Promise.all([
        api.shortlist(shortlistParams, signal),
        loadCoordinates(zip, signal),
      ]);
      return { rows, coords };
    },
    [JSON.stringify(shortlistParams)],
    mode === 'shortlist' && isZip(zip),
  );

  // ---------- Q9 (category coverage in the limits popover) ----------
  const categories = useAsync(() => loadProblemCategories(), []);
  const categoryInfo = useMemo(() => {
    const info = {};
    for (const row of categories.data ?? []) {
      info[row.major_category] ??= { total: 0, minors: [] };
      info[row.major_category].total += Number(row.num_problems);
      info[row.major_category].minors.push({ name: row.minor_category, n: Number(row.num_problems) });
    }
    return info;
  }, [categories.data]);

  // ---------- Results ----------
  const active = mode === 'search' ? search : shortlist;
  const rawRows = mode === 'search' ? search.data ?? [] : shortlist.data?.rows ?? [];
  const results = useMemo(() => {
    let rows;
    if (mode === 'search') {
      rows = (search.data ?? []).map((r) => ({ ...r, lat: r.latitude, lng: r.longitude }));
    } else if (shortlist.data) {
      rows = shortlist.data.rows.map((r) => {
        const c = shortlist.data.coords.byId.get(r.building_id);
        return { ...r, lat: c?.latitude ?? null, lng: c?.longitude ?? null };
      });
    } else rows = [];
    if (shape) rows = rows.filter((r) => shape.contains(r.lat, r.lng));
    return sortRows(rows, state.sort, mode);
  }, [mode, search.data, shortlist.data, shape, state.sort]);

  const shading = useMemo(
    () => (mode === 'shortlist' ? quartileTones(results.map((r) => Number(r.complaints_in_selected_categories))) : null),
    [mode, results],
  );

  // Fit the map after a filter/search change once its results are in
  // (for a whole-ZIP search, once the ZIP's map points are in).
  const fitSource = mapWholeZip ? zipPoints : active;
  useEffect(() => {
    if (!fitSource.loading && fitSource.data && fitPending.current) {
      fitPending.current = false;
      setFitKey(`${Date.now()}`);
    }
  }, [fitSource.loading, fitSource.data]);

  const pagePoints = results.map((r) => ({
    id: r.building_id, lat: r.lat, lng: r.lng, title: address(r), subtitle: place(r),
    tone: shading ? shading.tone(Number(r.complaints_in_selected_categories)) : 'primary',
    pill: mode === 'shortlist' ? count(r.complaints_in_selected_categories) : undefined,
  }));
  // Rest of the ZIP in gray, drawn first so this page's blue dots sit on top.
  const contextPoints = useMemo(() => {
    if (!mapWholeZip || !zipPoints.data) return [];
    const onPage = new Set(results.map((r) => r.building_id));
    return [...zipPoints.data.byId.values()]
      .filter((r) => !onPage.has(r.building_id) && r.latitude !== null && r.longitude !== null)
      .filter((r) => !state.borough || r.boro === state.borough)
      .filter((r) => !shape || shape.contains(r.latitude, r.longitude))
      .map((r) => ({
        id: r.building_id, lat: r.latitude, lng: r.longitude, title: address(r), subtitle: place(r), tone: 'context',
      }));
  }, [mapWholeZip, zipPoints.data, results, state.borough, shape]);
  const points = contextPoints.length ? [...contextPoints, ...pagePoints] : pagePoints;

  // ---------- Map events ----------
  const onViewChange = ({ bounds, zoom: z, center }) => {
    setZoom(z);
    const patch = { lat: center.lat.toFixed(5), lng: center.lng.toFixed(5), z: String(z) };
    if (mode === 'search' && state.move === '1' && !shape) {
      const nextArea = z >= PILL_ZOOM ? encodeArea(boundsParams(bounds)) : '';
      if (nextArea !== state.area) Object.assign(patch, { area: nextArea, page: '1' });
    }
    setState(patch, { replace: true }); // map moves should not flood the Back history
  };

  const onMarkerSelect = (id) => {
    setHoveredId(id);
    document.getElementById(`card-${id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  const onShapeChange = (next) => {
    setShape(next);
    fitPending.current = false;
    setState({ page: '1' });
  };
  const removeShape = () => {
    setShape(null);
    setClearSignal((n) => n + 1);
  };

  // ---------- Search box ----------
  const submitQuery = (event) => {
    event.preventDefault();
    update({ q: queryDraft.trim(), area: '' });
  };
  const clearQuery = () => {
    setQueryDraft('');
    update({ q: '' });
  };

  // ---------- Page text ----------
  const heading = (() => {
    if (mode === 'shortlist') return isZip(zip) ? `Shortlist for ZIP ${zip}` : 'Shortlist';
    const parts = [];
    if (zip) parts.push(`Buildings in ZIP ${zip}`);
    else if (addressQuery) parts.push(`Buildings matching “${addressQuery}”`);
    else parts.push('Buildings');
    if (state.borough) parts.push(`in ${titleCase(state.borough)}`);
    if (shape) parts.push('inside your drawn area');
    else if (area && !zip && !addressQuery && !state.borough) parts.push('in this map area');
    return parts.join(' ');
  })();

  const showGuide = (mode === 'search' && !hasSearchCriteria) || (mode === 'shortlist' && !isZip(zip));
  const sortOptions = SORTS[mode];
  const sortValue = sortOptions.some((o) => o.value === state.sort) ? state.sort : sortOptions[0].value;

  return (
    <div className={`msearch is-${mobileView}`}>
      <FilterBar
        state={state} mode={mode} zip={zip} limits={limits}
        queryDraft={queryDraft} setQueryDraft={setQueryDraft} submitQuery={submitQuery} clearQuery={clearQuery}
        update={update} setState={setState} categoryInfo={categoryInfo}
        shape={shape} onDraw={() => { setMobileView('map'); setDrawSignal((n) => n + 1); }} onRemoveShape={removeShape}
      />

      <div className="msearch-split">
        <section className="msearch-map" aria-label="Map">
          <BuildingMap
            points={points} highlightedId={hoveredId} onHover={setHoveredId} onSelect={onMarkerSelect}
            onShapeChange={onShapeChange} onViewChange={onViewChange}
            drawSignal={drawSignal} clearSignal={clearSignal} fitKey={fitKey} initialView={initialView}
            legend={shading && results.length ? (
              <div className="maplegend">
                <span>Complaints in the 3 categories</span>
                <span className="maplegend-ramp">
                  {['ramp-1', 'ramp-2', 'ramp-3', 'ramp-4'].map((t) => <span key={t} className={`maplegend-swatch ${t}`} />)}
                </span>
                <span className="maplegend-scale num"><span>{count(shading.min)}</span><span>{count(shading.max)}</span></span>
              </div>
            ) : contextPoints.length ? (
              <div className="maplegend maplegend-keys">
                <span><span className="maplegend-dot is-page" />This page</span>
                <span><span className="maplegend-dot is-context" />Elsewhere in ZIP {zip}</span>
              </div>
            ) : null}
          >
            {mode === 'search' ? (
              <label className="map-overlay map-move check">
                <input type="checkbox" checked={state.move === '1'}
                  onChange={(e) => setState({ move: e.target.checked ? '1' : '0', area: '', page: '1' })} />
                Search as I move the map
              </label>
            ) : null}
            {mode === 'search' && state.move === '1' && zoom < PILL_ZOOM && !shape && !(zip || addressQuery || state.borough) ? (
              <p className="map-overlay map-zoomhint">Zoom in to search this area</p>
            ) : null}
          </BuildingMap>
        </section>

        <section className="msearch-list" ref={listRef} aria-labelledby="results-title">
          <div className="results-head">
            <h1 id="results-title" className="list-title">{heading}</h1>
            {!showGuide ? (
              <div className="row-between">
                <h2 className="results-count">
                  {active.loading && !active.data ? 'Loading…'
                    : results.length === 0 ? 'No buildings'
                    : `Showing ${(offset + 1).toLocaleString()}–${(offset + rawRows.length).toLocaleString()}${shape ? ` · ${results.length} inside area` : ''}`}
                </h2>
                <SortMenu value={sortValue} options={sortOptions} onChange={(v) => setState({ sort: v })} />
              </div>
            ) : null}
            {!showGuide && mapWholeZip ? (
              <p className="xs muted map-note">
                {zipPoints.loading ? 'Loading map points for the whole ZIP…'
                  : zipPoints.data && !zipPoints.data.complete ? 'Map shows the first 10,000 buildings in this ZIP.'
                  : zipPoints.error ? 'Could not load the rest of the ZIP for the map; showing this page only.'
                  : null}
              </p>
            ) : null}
          </div>

          {showGuide ? (
            <Guide mode={mode} />
          ) : active.error ? (
            <Notice tone="error">{active.error.message}</Notice>
          ) : active.loading && !active.data ? (
            <div className="card-grid">{Array.from({ length: 6 }, (_, i) => <SkeletonCard key={i} />)}</div>
          ) : results.length === 0 ? (
            <Notice>
              {mode === 'search'
                ? 'No active buildings match. Try a shorter address, a different ZIP code, or a larger map area.'
                : 'No buildings meet every limit. Try the Lenient preset or widen the building size.'}
            </Notice>
          ) : (
            <>
              {mode === 'shortlist' && shortlist.data && !shortlist.data.coords.complete ? (
                <Notice tone="caveat">This ZIP has more buildings than the map loads at once, so some cards may show “Not mapped”.</Notice>
              ) : null}
              <div className={`card-grid${active.loading ? ' is-refreshing' : ''}`}>
                {results.map((r) => (
                  <div key={r.building_id} id={`card-${r.building_id}`}>
                    <BuildingCard
                      building={r} variant={mode} lat={r.lat} lng={r.lng}
                      highlighted={hoveredId === r.building_id} onHover={setHoveredId}
                      badges={mode === 'shortlist' ? [{ key: 'meets', label: 'Meets all limits', tone: 'ok' }] : []}
                    />
                  </div>
                ))}
              </div>
              <Pagination page={page} pageSize={PAGE_SIZE} rowCount={rawRows.length}
                onChange={(p) => { setState({ page: String(p) }); listRef.current?.scrollTo({ top: 0 }); }} />
              {mode === 'shortlist' ? (
                <p className="xs muted results-note">
                  Rates are complaints per 100 apartments from {date(state.start_date)} to {date(state.end_date)}.
                  Buildings with any open Class C violation are excluded. A complaint in more than one category counts in each.
                </p>
              ) : null}
            </>
          )}

          <p className="results-next">
            <Link to="/saved">Save buildings with the heart</Link> to compare them side by side, or open a card to see its full record.
          </p>
          <Disclaimer />
        </section>
      </div>

      <button type="button" className="btn btn-primary msearch-toggle"
        onClick={() => setMobileView((v) => (v === 'list' ? 'map' : 'list'))}>
        {mobileView === 'list' ? <><MapIcon /> Map</> : <><ListIcon /> List</>}
      </button>
    </div>
  );
}

function Guide({ mode }) {
  return (
    <div className="guide card">
      <h2 className="guide-title">{mode === 'shortlist' ? 'Build a shortlist' : 'Start exploring buildings'}</h2>
      <ol className="guide-steps">
        <li>
          <strong>Find buildings.</strong> Type an address or a 5-digit ZIP code in the search box, pick a borough, or zoom
          the map in to street level.
        </li>
        <li>
          <strong>Shortlist a ZIP.</strong> Open <em>Complaint limits</em> to keep only buildings at or under your heat,
          plumbing and safety complaint rates, with no open Class C violations.
        </li>
        <li>
          <strong>Save and compare.</strong> Tap the heart on any card, then compare saved buildings against their peers on the
          Saved page.
        </li>
      </ol>
      {mode === 'shortlist' ? <p className="small muted">A shortlist needs a ZIP code. Enter one in the search box.</p> : null}
    </div>
  );
}

function FilterBar({
  state, mode, zip, limits, queryDraft, setQueryDraft, submitQuery, clearQuery,
  update, setState, categoryInfo, shape, onDraw, onRemoveShape,
}) {
  // drafts for popovers (applied with "Show results")
  const [modeDraft, setModeDraft] = useState(mode);
  const [boroughDraft, setBoroughDraft] = useState(state.borough);
  const [limitDraft, setLimitDraft] = useState({ ...limits, zip });
  const [sizeDraft, setSizeDraft] = useState({ min: state.min_apartments, max: state.max_apartments });
  const [moreDraft, setMoreDraft] = useState({ start: state.start_date, end: state.end_date });

  const limitErrors = {
    heat_max: !isRate(limitDraft.heat_max), plumbing_max: !isRate(limitDraft.plumbing_max), safety_max: !isRate(limitDraft.safety_max),
    zip: !isZip(limitDraft.zip),
  };
  const sizeInvalid = !isCount(sizeDraft.min) || !isCount(sizeDraft.max)
    || (sizeDraft.min && sizeDraft.max && Number(sizeDraft.min) > Number(sizeDraft.max));
  const preset = matchPreset(limitDraft);
  const datesChanged = state.start_date !== DATA_START || state.end_date !== DATA_END;

  return (
    <div className="filterbar msearch-filterbar" role="search">
      <form className="locbox" onSubmit={submitQuery}>
        <label htmlFor="locbox-input" className="visually-hidden">Address or ZIP code</label>
        <input id="locbox-input" className="locbox-input" value={queryDraft} maxLength={200}
          placeholder="Address or ZIP code" onChange={(e) => setQueryDraft(e.target.value)} autoComplete="off" />
        {queryDraft ? (
          <button type="button" className="locbox-btn" aria-label="Clear search" onClick={clearQuery}><CloseIcon /></button>
        ) : null}
        <button type="submit" className="locbox-btn locbox-submit" aria-label="Search"><SearchIcon width="20" height="20" /></button>
      </form>

      <Popover label={mode === 'shortlist' ? 'Shortlist' : 'All buildings'} title="What to show" active width={300}
        onOpen={() => setModeDraft(mode)}
        onApply={() => update({ mode: modeDraft })}>
        <div className="option-list" role="radiogroup" aria-label="Result type">
          <label className="check">
            <input type="radio" name="mode" checked={modeDraft === 'search'} onChange={() => setModeDraft('search')} />
            <span className="check-desc">All buildings<small>Every active building matching your search</small></span>
          </label>
          <label className="check">
            <input type="radio" name="mode" checked={modeDraft === 'shortlist'} onChange={() => setModeDraft('shortlist')} />
            <span className="check-desc">Shortlist<small>Only buildings within your complaint limits in one ZIP code</small></span>
          </label>
        </div>
      </Popover>

      <Popover label={state.borough ? titleCase(state.borough) : 'Borough'} title="Borough" active={Boolean(state.borough)} width={260}
        disabled={mode === 'shortlist'}
        onOpen={() => setBoroughDraft(state.borough)}
        onApply={() => update({ borough: boroughDraft })}
        onReset={() => setBoroughDraft('')}>
        <div className="option-list" role="radiogroup" aria-label="Borough">
          {['', ...BOROUGHS].map((b) => (
            <label key={b || 'any'} className="check">
              <input type="radio" name="borough" checked={boroughDraft === b} onChange={() => setBoroughDraft(b)} />
              {b ? titleCase(b) : 'Any borough'}
            </label>
          ))}
        </div>
      </Popover>

      <Popover label="Complaint limits" title="Complaint limits" active={mode === 'shortlist'} width={400}
        onOpen={() => setLimitDraft({ ...limits, zip: zip || '' })}
        applyLabel="Show shortlist" applyDisabled={Object.values(limitErrors).some(Boolean)}
        onApply={() => update({
          mode: 'shortlist', q: limitDraft.zip, area: '',
          heat_max: limitDraft.heat_max, plumbing_max: limitDraft.plumbing_max, safety_max: limitDraft.safety_max,
        })}
        onReset={() => setLimitDraft((d) => ({ ...d, ...LIMIT_PRESETS[2].limits }))} resetLabel="Use defaults">
        <div className="popover-section">
          <p className="small muted">Maximum complaints per 100 apartments, {date(state.start_date)} – {date(state.end_date)}.</p>
          <div className="segmented fill" role="group" aria-label="Preset">
            {LIMIT_PRESETS.map((p) => (
              <button key={p.value} type="button" aria-pressed={preset === p.value}
                onClick={() => setLimitDraft((d) => ({ ...d, ...p.limits }))}>{p.label}</button>
            ))}
          </div>
          {CATEGORIES.map((c) => {
            const info = categoryInfo[c.category];
            const unlimited = Number(limitDraft[c.key]) >= 1e9;
            return (
              <div key={c.key} className="limit-row">
                <label className="field-label" htmlFor={`lim-${c.key}`}>{c.label}</label>
                <input id={`lim-${c.key}`} className="input num" inputMode="decimal" value={unlimited ? '' : limitDraft[c.key]}
                  placeholder={unlimited ? 'No limit' : ''} aria-invalid={!unlimited && limitErrors[c.key] ? 'true' : undefined}
                  onChange={(e) => setLimitDraft((d) => ({ ...d, [c.key]: e.target.value === '' ? '1000000000' : e.target.value }))} />
                {info ? (
                  <details className="limit-info">
                    <summary className="xs muted">{count(info.total)} problems citywide · {info.minors.length} subtypes</summary>
                    <ul className="xs">
                      {info.minors.slice(0, 8).map((m) => (
                        <li key={m.name ?? 'none'}><span>{categoryLabel(m.name)}</span><span className="num muted">{count(m.n)}</span></li>
                      ))}
                      {info.minors.length > 8 ? <li className="muted">and {info.minors.length - 8} more</li> : null}
                    </ul>
                  </details>
                ) : null}
              </div>
            );
          })}
        </div>
        <div className="popover-section">
          <div className="locked-row">
            <span className="locked-check" aria-hidden="true" />
            <span className="small"><strong>No open Class C violations</strong><br /><span className="muted xs">Always applied, using the full imported snapshot</span></span>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="lim-zip">ZIP code for the shortlist</label>
            <input id="lim-zip" className="input num" inputMode="numeric" maxLength={5} value={limitDraft.zip} placeholder="10003"
              aria-invalid={limitDraft.zip !== '' && limitErrors.zip ? 'true' : undefined}
              onChange={(e) => setLimitDraft((d) => ({ ...d, zip: e.target.value.trim() }))} />
          </div>
        </div>
      </Popover>

      <Popover label="Building size" title="Building size" width={320}
        active={Boolean(state.min_apartments || state.max_apartments)}
        disabled={mode !== 'shortlist'}
        onOpen={() => setSizeDraft({ min: state.min_apartments, max: state.max_apartments })}
        applyDisabled={Boolean(sizeInvalid)}
        onApply={() => update({ min_apartments: sizeDraft.min, max_apartments: sizeDraft.max })}
        onReset={() => setSizeDraft({ min: '', max: '' })}>
        <p className="small muted">Legal apartment count. Compare buildings of similar size.</p>
        <div className="fields-range">
          <div className="field">
            <label className="field-label" htmlFor="size-min">Minimum</label>
            <input id="size-min" className="input num lg" inputMode="numeric" placeholder="No min" value={sizeDraft.min}
              aria-invalid={!isCount(sizeDraft.min) ? 'true' : undefined} onChange={(e) => setSizeDraft((d) => ({ ...d, min: e.target.value.trim() }))} />
          </div>
          <span className="range-sep">–</span>
          <div className="field">
            <label className="field-label" htmlFor="size-max">Maximum</label>
            <input id="size-max" className="input num lg" inputMode="numeric" placeholder="No max" value={sizeDraft.max}
              aria-invalid={!isCount(sizeDraft.max) ? 'true' : undefined} onChange={(e) => setSizeDraft((d) => ({ ...d, max: e.target.value.trim() }))} />
          </div>
        </div>
      </Popover>

      <Popover label="More" title="More filters" width={360} active={datesChanged || state.move === '0'}
        onOpen={() => setMoreDraft({ start: state.start_date, end: state.end_date })}
        applyDisabled={moreDraft.start > moreDraft.end}
        onApply={() => update({ start_date: moreDraft.start, end_date: moreDraft.end })}
        onReset={() => { setMoreDraft({ start: DATA_START, end: DATA_END }); }} resetLabel="Reset dates">
        <div className="popover-section">
          <h3>Complaint period</h3>
          <p className="xs muted">Used for shortlist complaint rates. Records cover 2023–2025.</p>
          <div className="fields-2">
            <div className="field">
              <label className="field-label" htmlFor="more-from">From</label>
              <input id="more-from" type="date" className="input num" min={DATA_START} max={DATA_END} value={moreDraft.start}
                onChange={(e) => setMoreDraft((d) => ({ ...d, start: e.target.value }))} />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="more-to">To</label>
              <input id="more-to" type="date" className="input num" min={DATA_START} max={DATA_END} value={moreDraft.end}
                onChange={(e) => setMoreDraft((d) => ({ ...d, end: e.target.value }))} />
            </div>
          </div>
        </div>
        <div className="popover-section">
          <h3>Map</h3>
          <label className="check">
            <input type="checkbox" checked={state.move === '1'}
              onChange={(e) => setState({ move: e.target.checked ? '1' : '0', area: '', page: '1' })} />
            <span className="check-desc">Search as I move the map<small>At street-level zoom, show buildings in view (All buildings only)</small></span>
          </label>
          <button type="button" className="btn btn-ghost" style={{ justifySelf: 'start' }}
            onClick={() => update({ ...DEFAULTS, mode })}>Reset all filters</button>
        </div>
      </Popover>

      <span className="filterbar-spacer" />
      {shape ? (
        <button type="button" className="btn btn-secondary" onClick={onRemoveShape}><CloseIcon /> Remove area</button>
      ) : (
        <button type="button" className="btn btn-primary" onClick={onDraw}><DrawIcon /> Draw area</button>
      )}
    </div>
  );
}
