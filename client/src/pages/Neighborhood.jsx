import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, loadProblemCategories, BOROUGHS, DATA_END, DATA_START } from '../api.js';
import { useAsync, useUrlState } from '../hooks.js';
import { address, place, count, rate, date, titleCase, categoryLabel } from '../format.js';
import { MonthlyChart } from '../components/charts.jsx';
import DataTable from '../components/DataTable.jsx';
import Popover from '../components/Popover.jsx';
import { AsyncBlock, Notice, Pager, PAGE_SIZES, DEFAULT_PAGE_SIZE, pageSize, serverPage, totalOf } from '../components/ui.jsx';
import { Disclaimer } from '../components/AppShell.jsx';
import { SearchIcon, CloseIcon } from '../components/icons.jsx';
import './Neighborhood.css';


const DEFAULTS = {
  borough: '', zip: '', start_date: DATA_START, end_date: DATA_END,
  categories: '', min_apartments: '', max_apartments: '', offset: '0', rank_limit: String(DEFAULT_PAGE_SIZE),
};

const isZip = (v) => /^\d{5}$/.test(v);
const isCount = (v) => v === '' || /^[1-9]\d*$/.test(v);

export default function Neighborhood() {
  const navigate = useNavigate();
  const [area, setArea] = useUrlState(DEFAULTS);
  const [zipDraft, setZipDraft] = useState(area.zip);
  const [persistentPage, setPersistentPage] = useState(0);
  const [persistentLimit, setPersistentLimit] = useState(DEFAULT_PAGE_SIZE);
  const rankLimit = pageSize(area.rank_limit);
  useEffect(() => setZipDraft(area.zip), [area.zip]);
  useEffect(() => setPersistentPage(0), [area.borough, area.zip]);

  const hasArea = Boolean(area.borough || isZip(area.zip));
  const selectedCategories = area.categories ? area.categories.split('|') : [];

  // ---------- Q9 majors ----------
  const categories = useAsync(() => loadProblemCategories(), []);
  const majors = useMemo(
    () => [...new Set((categories.data ?? []).map((r) => r.major_category).filter(Boolean))].sort(),
    [categories.data],
  );

  // ---------- Q11 area trends ----------
  const trends = useAsync(
    (signal) => api.areaTrends({
      borough: area.borough, zip: area.zip, start_date: area.start_date, end_date: area.end_date,
      categories: selectedCategories,
    }, signal),
    [area.borough, area.zip, area.start_date, area.end_date, area.categories],
    hasArea,
  );

  // ---------- Q7 ZIP ranking ----------
  const offset = Number(area.offset) || 0;
  const rankings = useAsync(
    (signal) => api.zipRankings(area.zip, {
      start_date: area.start_date, end_date: area.end_date,
      min_apartments: area.min_apartments, max_apartments: area.max_apartments,
      limit: rankLimit, offset,
    }, signal),
    [area.zip, area.start_date, area.end_date, area.min_apartments, area.max_apartments, offset, rankLimit],
    isZip(area.zip),
  );

  // ---------- Q6 persistent problem buildings (area filter and paging done by the API) ----------
  const persistent = useAsync((signal) => api.persistentViolations({
    borough: area.borough, zip: isZip(area.zip) ? area.zip : '',
    limit: persistentLimit, offset: persistentPage * persistentLimit,
  }, signal), [area.borough, area.zip, persistentPage, persistentLimit], hasArea);
  const persistentRows = persistent.data ?? [];

  const areaName = [isZip(area.zip) ? `ZIP ${area.zip}` : null, area.borough ? titleCase(area.borough) : null]
    .filter(Boolean).join(', ');

  const trendRows = trends.data ?? [];
  const totals = useMemo(() => {
    if (!trendRows.length) return null;
    const sum = (k) => trendRows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
    const rates = trendRows.map((r) => r.complaints_per_100_apts);
    return {
      complaints: sum('complaints'), classB: sum('class_b'), classC: sum('class_c'),
      ratePer100: rates.every((r) => r === null) ? null : rates.reduce((s, r) => s + (r ?? 0), 0),
      buildings: trendRows[0].area_buildings, apartments: trendRows[0].area_apartments,
    };
  }, [trendRows]);

  const submitZip = (event) => {
    event.preventDefault();
    const z = zipDraft.trim();
    if (z !== '' && !isZip(z)) return;
    setArea({ zip: z, offset: '0' });
  };

  return (
    <div className="hood">
      <HoodFilterBar area={area} setArea={setArea} zipDraft={zipDraft} setZipDraft={setZipDraft}
        submitZip={submitZip} majors={majors} selectedCategories={selectedCategories} />

      <div className="page hood-page">
        <div className="page-head">
          <h1 className="page-title">{hasArea ? areaName : 'Neighborhood ranking & trends'}</h1>
          <p className="lede">
            {hasArea
              ? `Complaint and violation trends from ${date(area.start_date)} to ${date(area.end_date)}, buildings ranked by rate, and buildings with persistent unresolved violations.`
              : 'Pick a borough or enter a ZIP code above to see monthly trends, a building ranking and persistent problem buildings for that area.'}
          </p>
        </div>

        {!hasArea ? (
          <div className="guide card hood-guide">
            <ol className="guide-steps">
              <li><strong>Choose an area.</strong> Enter a ZIP code in the search box, or open <em>Borough</em>.</li>
              <li><strong>Read the trend.</strong> Monthly complaints and Class B/C violations for the area, filterable by complaint category.</li>
              <li><strong>Rank buildings.</strong> With a ZIP code, see which buildings have the highest complaint and violation rates, then open any one.</li>
            </ol>
          </div>
        ) : (
          <div className="stack-lg">
            {/* ---------- Q11 ---------- */}
            <section className="section" aria-labelledby="trend-title">
              <div className="hood-trend-head">
                <div className="section-head">
                  <h2 id="trend-title" className="section-title">Area trends</h2>
                  <p className="small muted">
                    {selectedCategories.length ? `Complaints in ${selectedCategories.map(categoryLabel).join(', ')}` : 'All complaint categories'}
                  </p>
                </div>
                {totals ? (
                  <div className="hood-lead">
                    <p className="figure">{count(totals.complaints)}</p>
                    <p className="small muted">
                      complaints{totals.ratePer100 !== null ? <> · <span className="num">{rate(totals.ratePer100)}</span> per 100 apartments</> : null}
                    </p>
                    <p className="xs muted">
                      <span className="num">{count(totals.buildings)}</span> active buildings · <span className="num">{count(totals.apartments)}</span> apartments
                    </p>
                  </div>
                ) : null}
              </div>
              <AsyncBlock state={trends} empty={(rows) => rows.length === 0} emptyText="No months in this range.">
                {(rows) => (
                  <div className="hood-charts card">
                    <MonthlyChart label="Monthly complaints"
                      series={[{ key: 'c', label: 'Complaints', color: 'var(--primary)', points: rows.map((r) => ({ month: r.month, value: Number(r.complaints) })) }]} />
                    <div className="stack">
                      <p className="small"><span className="muted">Class B and C violations by inspection month</span> · B <span className="num">{count(totals?.classB)}</span> · C <span className="num">{count(totals?.classC)}</span></p>
                      <MonthlyChart label="Monthly Class B and C violations" height={160}
                        series={[
                          { key: 'b', label: 'Class B', color: 'var(--class-b)', points: rows.map((r) => ({ month: r.month, value: Number(r.class_b) })) },
                          { key: 'cc', label: 'Class C', color: 'var(--class-c)', points: rows.map((r) => ({ month: r.month, value: Number(r.class_c) })) },
                        ]} />
                    </div>
                  </div>
                )}
              </AsyncBlock>
            </section>

            {/* ---------- Q7 ---------- */}
            <section className="section" aria-labelledby="rank-title">
              <div className="section-head">
                <h2 id="rank-title" className="section-title">Building ranking</h2>
                <p className="small muted">
                  Ranked by complaints per 100 apartments, then Class B/C violations per 100 apartments. Rank 1 has the highest
                  complaint rate. Click a column to re-sort this page, or a row to open the building.
                </p>
              </div>
              {!isZip(area.zip) ? (
                <Notice>Rankings compare buildings within one ZIP code. Enter a ZIP code in the search box to rank its buildings.</Notice>
              ) : (
                <AsyncBlock state={rankings} empty={(rows) => rows.length === 0 && offset === 0}
                  emptyText="No active buildings with a recorded apartment count match.">
                  {(allRows) => {
                    const rows = serverPage(allRows, rankLimit, offset);
                    return (
                    <div className="stack">
                      <DataTable
                        caption="Building ranking"
                        rowKey={(r) => r.building_id}
                        rows={rows}
                        onRowClick={(r) => navigate(`/building/${r.building_id}`)}
                        columns={[
                          { key: 'rank', label: 'Rank', numeric: true, sortable: true, sortValue: (r) => Number(r.rank) },
                          { key: 'address', label: 'Address', sortable: true, sortValue: (r) => address(r), render: (r) => <Link to={`/building/${r.building_id}`} className="hood-addr" onClick={(e) => e.stopPropagation()}>{address(r)}</Link> },
                          { key: 'apartments', label: 'Apts', align: 'right', numeric: true, sortable: true, sortValue: (r) => r.apartments, render: (r) => count(r.apartments) },
                          { key: 'complaints', label: 'Complaints', align: 'right', numeric: true, sortable: true, sortValue: (r) => Number(r.complaints), render: (r) => count(r.complaints) },
                          { key: 'complaints_per_100_apts', label: 'per 100 apts', align: 'right', numeric: true, sortable: true, render: (r) => rate(r.complaints_per_100_apts), title: 'Complaints per 100 apartments' },
                          { key: 'class_b', label: 'Class B', align: 'right', numeric: true, sortable: true, sortValue: (r) => Number(r.class_b), render: (r) => count(r.class_b) },
                          { key: 'class_c', label: 'Class C', align: 'right', numeric: true, sortable: true, sortValue: (r) => Number(r.class_c), title: 'Class C: immediately hazardous', render: (r) => (
                            <span className={Number(r.class_c) > 0 ? 'hood-c' : undefined}>{count(r.class_c)}</span>
                          ) },
                          { key: 'bc_per_100_apts', label: 'B/C per 100', align: 'right', numeric: true, sortable: true, render: (r) => rate(r.bc_per_100_apts), title: 'Class B and C violations per 100 apartments' },
                        ]}
                      />
                      <Pager offset={offset} limit={rankLimit} count={rows.length} unit="buildings"
                        total={totalOf(allRows) ?? (allRows.length > rankLimit ? allRows.length : null)}
                        onChange={(o) => setArea({ offset: String(o) })}
                        pageSizes={PAGE_SIZES} onLimitChange={(n) => setArea({ rank_limit: String(n), offset: '0' })} />
                    </div>
                    );
                  }}
                </AsyncBlock>
              )}
            </section>

            {/* ---------- Q6 ---------- */}
            <section className="section" aria-labelledby="persist-title">
              <div className="section-head">
                <h2 id="persist-title" className="section-title">Persistent problem buildings</h2>
                <p className="small muted">
                  Active buildings in {areaName} with at least five Class B or C violations inspected in 2023, none of them closed,
                  alongside complaints received in 2025. Fixed periods; not affected by the dates above.
                </p>
              </div>
              <AsyncBlock state={persistent} empty={() => persistentRows.length === 0 && persistentPage === 0}
                emptyText={`No buildings in ${areaName} meet this test.`}>
                {() => {
                  const pageRows = serverPage(persistentRows, persistentLimit, persistentPage * persistentLimit);
                  return (
                    <div className="stack">
                      <DataTable
                        caption="Persistent problem buildings"
                        rowKey={(r) => r.building_id}
                        rows={pageRows}
                        onRowClick={(r) => navigate(`/building/${r.building_id}`)}
                        columns={[
                          { key: 'address', label: 'Address', render: (r) => <Link to={`/building/${r.building_id}`} className="hood-addr" onClick={(e) => e.stopPropagation()}>{address(r)}</Link> },
                          { key: 'place', label: 'Location', render: (r) => <span className="muted">{place(r)}</span> },
                          { key: 'bc_violations_2023', label: 'B/C violations, 2023', align: 'right', numeric: true, render: (r) => count(r.bc_violations_2023) },
                          { key: 'complaints_2025', label: 'Complaints, 2025', align: 'right', numeric: true, render: (r) => count(r.complaints_2025) },
                        ]}
                      />
                      <Pager offset={persistentPage * persistentLimit} limit={persistentLimit} count={pageRows.length} unit="buildings"
                        total={totalOf(persistentRows) ?? (persistentRows.length > persistentLimit ? persistentRows.length : null)}
                        onChange={(o) => setPersistentPage(o / persistentLimit)}
                        pageSizes={PAGE_SIZES} onLimitChange={(n) => { setPersistentLimit(n); setPersistentPage(0); }} />
                    </div>
                  );
                }}
              </AsyncBlock>
            </section>
          </div>
        )}
        <Disclaimer />
      </div>
    </div>
  );
}

function HoodFilterBar({ area, setArea, zipDraft, setZipDraft, submitZip, majors, selectedCategories }) {
  const [boroughDraft, setBoroughDraft] = useState(area.borough);
  const [dates, setDates] = useState({ start: area.start_date, end: area.end_date });
  const [cats, setCats] = useState(selectedCategories);
  const [size, setSize] = useState({ min: area.min_apartments, max: area.max_apartments });
  const sizeInvalid = !isCount(size.min) || !isCount(size.max) || (size.min && size.max && Number(size.min) > Number(size.max));
  const datesChanged = area.start_date !== DATA_START || area.end_date !== DATA_END;

  return (
    <div className="filterbar hood-filterbar" role="search">
      <form className="locbox" onSubmit={submitZip}>
        <label htmlFor="hood-zip" className="visually-hidden">ZIP code</label>
        <input id="hood-zip" className="locbox-input num" value={zipDraft} inputMode="numeric" maxLength={5}
          placeholder="ZIP code, e.g. 11226" onChange={(e) => setZipDraft(e.target.value)}
          aria-invalid={zipDraft !== '' && !isZip(zipDraft) ? 'true' : undefined} />
        {zipDraft ? (
          <button type="button" className="locbox-btn" aria-label="Clear ZIP code"
            onClick={() => { setZipDraft(''); setArea({ zip: '', offset: '0' }); }}><CloseIcon /></button>
        ) : null}
        <button type="submit" className="locbox-btn locbox-submit" aria-label="Show area"><SearchIcon width="20" height="20" /></button>
      </form>

      <Popover label={area.borough ? titleCase(area.borough) : 'Borough'} title="Borough" active={Boolean(area.borough)} width={260}
        onOpen={() => setBoroughDraft(area.borough)}
        onApply={() => setArea({ borough: boroughDraft, offset: '0' })}
        onReset={() => setBoroughDraft('')}>
        <div className="option-list" role="radiogroup" aria-label="Borough">
          {['', ...BOROUGHS].map((b) => (
            <label key={b || 'any'} className="check">
              <input type="radio" name="hood-borough" checked={boroughDraft === b} onChange={() => setBoroughDraft(b)} />
              {b ? titleCase(b) : 'Any borough'}
            </label>
          ))}
        </div>
        <p className="xs muted">With both a borough and a ZIP code, both apply.</p>
      </Popover>

      <Popover label={datesChanged ? `${area.start_date.slice(0, 7)} to ${area.end_date.slice(0, 7)}` : 'Dates'} title="Date range"
        active={datesChanged} width={340}
        onOpen={() => setDates({ start: area.start_date, end: area.end_date })}
        applyDisabled={dates.start > dates.end}
        onApply={() => setArea({ start_date: dates.start, end_date: dates.end, offset: '0' })}
        onReset={() => setDates({ start: DATA_START, end: DATA_END })}>
        <p className="xs muted">Applies to trends and rankings. Records cover 2023–2025.</p>
        <div className="fields-2">
          <div className="field">
            <label className="field-label" htmlFor="h-from">From</label>
            <input id="h-from" type="date" className="input num" min={DATA_START} max={DATA_END} value={dates.start}
              onChange={(e) => setDates((d) => ({ ...d, start: e.target.value }))} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="h-to">To</label>
            <input id="h-to" type="date" className="input num" min={DATA_START} max={DATA_END} value={dates.end}
              onChange={(e) => setDates((d) => ({ ...d, end: e.target.value }))} />
          </div>
        </div>
      </Popover>

      <Popover label={selectedCategories.length ? `${selectedCategories.length} categor${selectedCategories.length === 1 ? 'y' : 'ies'}` : 'Complaint categories'}
        title="Complaint categories" active={selectedCategories.length > 0} width={300}
        onOpen={() => setCats(selectedCategories)}
        onApply={() => setArea({ categories: cats.join('|') })}
        onReset={() => setCats([])} resetLabel="All categories">
        <p className="xs muted">Filters trend complaint counts only. Violations are not categorized.</p>
        <div className="option-list">
          {majors.map((m) => (
            <label key={m} className="check">
              <input type="checkbox" checked={cats.includes(m)}
                onChange={() => setCats((c) => (c.includes(m) ? c.filter((x) => x !== m) : [...c, m]))} />
              {categoryLabel(m)}
            </label>
          ))}
        </div>
      </Popover>

      <Popover label="Building size" title="Building size" width={320}
        active={Boolean(area.min_apartments || area.max_apartments)}
        onOpen={() => setSize({ min: area.min_apartments, max: area.max_apartments })}
        applyDisabled={Boolean(sizeInvalid)}
        onApply={() => setArea({ min_apartments: size.min, max_apartments: size.max, offset: '0' })}
        onReset={() => setSize({ min: '', max: '' })}>
        <p className="small muted">Rank only buildings with this many apartments.</p>
        <div className="fields-range">
          <div className="field">
            <label className="field-label" htmlFor="h-min">Minimum</label>
            <input id="h-min" className="input num lg" inputMode="numeric" placeholder="No min" value={size.min}
              aria-invalid={!isCount(size.min) ? 'true' : undefined} onChange={(e) => setSize((s) => ({ ...s, min: e.target.value.trim() }))} />
          </div>
          <span className="range-sep">–</span>
          <div className="field">
            <label className="field-label" htmlFor="h-max">Maximum</label>
            <input id="h-max" className="input num lg" inputMode="numeric" placeholder="No max" value={size.max}
              aria-invalid={!isCount(size.max) ? 'true' : undefined} onChange={(e) => setSize((s) => ({ ...s, max: e.target.value.trim() }))} />
          </div>
        </div>
      </Popover>
    </div>
  );
}
