import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, loadProblemCategories, DATA_END, DATA_START } from '../api.js';
import { useAsync, useUrlState } from '../hooks.js';
import { address, place, count, date, month, monthRange, titleCase, categoryLabel } from '../format.js';
import { MonthlyChart, BarList } from '../components/charts.jsx';
import DataTable from '../components/DataTable.jsx';
import {
  AsyncBlock, ClassTag, Notice, Pager, SaveButton, SelectInput, StatusTag, CLASS_HELP,
  PAGE_SIZES, DEFAULT_PAGE_SIZE, pageSize, serverPage, totalOf,
} from '../components/ui.jsx';
import Popover from '../components/Popover.jsx';
import { Disclaimer } from '../components/AppShell.jsx';
import { BackIcon } from '../components/icons.jsx';
import './BuildingProfile.css';

const COMPLAINT_BATCH = 200;   // Q3 rows per request while loading the whole period
const COMPLAINT_MAX = 5000;    // stop loading after this many problem rows
const GAP_MONTHS = 6;

// Q4 can omit months; the chart and gap check need every month in the range.
function fillMonths(rows, start, end) {
  const byMonth = new Map((rows ?? []).map((r) => [r.month, Number(r.monthly_complaints)]));
  return monthRange(start, end).map((m) => ({ month: m, value: byMonth.get(m) ?? 0 }));
}

function longestZeroRun(points) {
  let best = null;
  let runStart = null;
  points.forEach((p, i) => {
    if (p.value === 0) {
      if (runStart === null) runStart = i;
      const length = i - runStart + 1;
      if (!best || length > best.length) best = { length, from: points[runStart].month, to: p.month };
    } else {
      runStart = null;
    }
  });
  return best;
}

export default function BuildingProfile() {
  const { id } = useParams();
  const [filters, setFilters] = useUrlState({
    start_date: DATA_START, end_date: DATA_END, major: '', minor: '', c_offset: '0', c_limit: String(DEFAULT_PAGE_SIZE),
    v_class: '', v_status: '', v_offset: '0', v_limit: String(DEFAULT_PAGE_SIZE),
  });

  const profile = useAsync((signal) => api.building(id, signal), [id]);

  if (profile.error) {
    return (
      <div className="page">
        <div className="page-head">
          <p className="eyebrow">Building {id}</p>
          <h1 className="page-title">{profile.error.status === 404 ? 'Building not found' : 'Could not load this building'}</h1>
        </div>
        <Notice tone="error">{profile.error.message}</Notice>
        <p className="small" style={{ marginTop: 'var(--space-4)' }}><Link to="/">Back to search</Link></p>
      </div>
    );
  }
  if (!profile.data) return <div className="page"><p className="loading">Loading building…</p></div>;

  return <ProfileBody id={id} b={profile.data} filters={filters} setFilters={setFilters} />;
}

function ProfileBody({ id, b, filters, setFilters }) {
  const isDefaultRange = filters.start_date === DATA_START && filters.end_date === DATA_END;
  const rangeValid = filters.start_date <= filters.end_date;
  const [draftRange, setDraftRange] = useState({ start: filters.start_date, end: filters.end_date });

  // Q4 over the full period feeds the reliability panel; a second call only when the user narrows the range
  const trendFull = useAsync((signal) => api.monthlyComplaints(id, {}, signal), [id]);
  const trendRanged = useAsync(
    (signal) => api.monthlyComplaints(id, { start_date: filters.start_date, end_date: filters.end_date }, signal),
    [id, filters.start_date, filters.end_date],
    !isDefaultRange && rangeValid,
  );
  const trend = isDefaultRange ? trendFull : trendRanged;

  const byCategory = useAsync((signal) => api.complaintsByCategory(id, signal), [id]); // Q5
  const categories = useAsync(() => loadProblemCategories(), []); // Q9

  // Q3: load the whole period (in batches) so category filters cover every complaint,
  // then page through the filtered rows here.
  const complaintOffset = Number(filters.c_offset) || 0;
  const complaintLimit = pageSize(filters.c_limit);
  const complaints = useAsync(
    async (signal) => {
      const rows = [];
      for (let offset = 0; offset < COMPLAINT_MAX; offset += COMPLAINT_BATCH) {
        const batch = await api.complaints(id, {
          start_date: filters.start_date, end_date: filters.end_date, limit: COMPLAINT_BATCH, offset,
        }, signal);
        rows.push(...batch);
        if (batch.length < COMPLAINT_BATCH) return { rows, complete: true };
      }
      return { rows, complete: false };
    },
    [id, filters.start_date, filters.end_date],
    rangeValid,
  );

  const violationOffset = Number(filters.v_offset) || 0;
  const violationLimit = pageSize(filters.v_limit);
  const violations = useAsync(
    (signal) => api.violations(id, {
      class: filters.v_class, status: filters.v_status, limit: violationLimit, offset: violationOffset,
    }, signal),
    [id, filters.v_class, filters.v_status, violationOffset, violationLimit],
  );

  const fullPoints = useMemo(() => fillMonths(trendFull.data, DATA_START, DATA_END), [trendFull.data]);
  const rangedPoints = useMemo(
    () => fillMonths(trend.data, filters.start_date, filters.end_date),
    [trend.data, filters.start_date, filters.end_date],
  );

  // ---------- Reliability flags (each states the rule it checks) ----------
  const flags = useMemo(() => {
    const out = [];
    if (b.apartments === null || Number(b.apartments) <= 0) {
      out.push({ title: 'Apartment count missing', body: 'No legal Class A apartment count is recorded, so per-apartment rates and peer benchmarks cannot be calculated.' });
    }
    if (b.latitude === null || b.longitude === null) {
      out.push({ title: 'No coordinates', body: 'This building has no recorded location, so it does not appear on the map.' });
    }
    if (b.record_status !== 'Active' || b.lifecycle !== 'Building') {
      out.push({ title: 'Not an active building record', body: `Record status is ${b.record_status} and lifecycle is ${b.lifecycle}. Rankings, shortlists and trends include only active records with lifecycle Building.` });
    }
    if (trendFull.data) {
      const total = fullPoints.reduce((s, p) => s + p.value, 0);
      if (total === 0) {
        out.push({ title: 'No complaints recorded', body: 'No complaints with a non-duplicate problem were received from January 2023 through December 2025. This can mean no problems were reported, not that none occurred.' });
      } else {
        const run = longestZeroRun(fullPoints);
        if (run && run.length >= GAP_MONTHS) {
          out.push({ title: 'Gap in the complaint record', body: `No complaints were recorded for ${run.length} consecutive months (${month(run.from)} to ${month(run.to)}).` });
        }
      }
    }
    if (Number(b.total_violations) === 0) {
      out.push({ title: 'No violations recorded', body: 'The imported snapshot has no housing-code violations for this building.' });
    }
    return out;
  }, [b, trendFull.data, fullPoints]);

  // ---------- Category filter options (Q9) ----------
  const majors = useMemo(() => {
    const set = new Map();
    for (const r of categories.data ?? []) if (r.major_category) set.set(r.major_category, true);
    return [...set.keys()].sort().map((m) => ({ value: m, label: categoryLabel(m) }));
  }, [categories.data]);
  const minors = useMemo(() => {
    if (!filters.major) return [];
    return (categories.data ?? [])
      .filter((r) => r.major_category === filters.major && r.minor_category)
      .map((r) => ({ value: r.minor_category, label: categoryLabel(r.minor_category) }))
      .sort((a, c) => a.label.localeCompare(c.label));
  }, [categories.data, filters.major]);

  const complaintRows = useMemo(() => (complaints.data?.rows ?? []).filter((r) =>
    (!filters.major || r.major_category === filters.major) && (!filters.minor || r.minor_category === filters.minor),
  ), [complaints.data, filters.major, filters.minor]);

  const selectedClasses = filters.v_class ? filters.v_class.split(',') : [];
  const toggleClass = (c) => {
    const next = selectedClasses.includes(c) ? selectedClasses.filter((x) => x !== c) : [...selectedClasses, c];
    setFilters({ v_class: next.sort().join(','), v_offset: '0' });
  };

  const applyRange = () => {
    if (draftRange.start > draftRange.end) return;
    setFilters({ start_date: draftRange.start, end_date: draftRange.end, c_offset: '0' });
  };

  const openCount = Number(b.open_violations);
  const periodLabel = `${date(filters.start_date)} – ${date(filters.end_date)}`;
  const categoryLabelText = filters.minor ? categoryLabel(filters.minor) : filters.major ? categoryLabel(filters.major) : 'All categories';

  return (
    <div className="page profile">
      <BackLink />

      {/* ---------- Header (Q2) ---------- */}
      <header className="profile-head">
        <p className="eyebrow">Building <span className="num">{b.building_id}</span></p>
        <h1 className="page-title">{address(b)}</h1>
        <ul className="bcard-facts profile-facts">
          <li>{place(b) || 'Location not recorded'}</li>
          <li>{b.apartments === null ? 'Apartments not recorded' : <><b className="num">{count(b.apartments)}</b> apartments</>}</li>
          <li>{b.record_status}</li>
          <li>{b.lifecycle}</li>
        </ul>
      </header>

      <div className="profile-layout">
        <div className="stack-lg profile-main">
          {/* ---------- Monthly trend (Q4) ---------- */}
          <section className="section" aria-labelledby="trend-title">
            <div className="row-between">
              <div className="section-head">
                <h2 id="trend-title" className="section-title">Monthly complaints</h2>
                <p className="small muted">Distinct complaints with a non-duplicate problem, {periodLabel}</p>
              </div>
              <Popover label={isDefaultRange ? 'Period: 2023–2025' : `Period: ${filters.start_date.slice(0, 7)} to ${filters.end_date.slice(0, 7)}`}
                title="Complaint period" active={!isDefaultRange} width={340} align="right"
                onOpen={() => setDraftRange({ start: filters.start_date, end: filters.end_date })}
                applyDisabled={draftRange.start > draftRange.end} onApply={applyRange}
                onReset={() => setDraftRange({ start: DATA_START, end: DATA_END })}>
                <p className="xs muted">Applies to the trend and the complaint history.</p>
                <div className="fields-2">
                  <div className="field">
                    <label className="field-label" htmlFor="p-from">From</label>
                    <input id="p-from" type="date" className="input num" min={DATA_START} max={DATA_END} value={draftRange.start}
                      onChange={(e) => setDraftRange((r) => ({ ...r, start: e.target.value }))} />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="p-to">To</label>
                    <input id="p-to" type="date" className="input num" min={DATA_START} max={DATA_END} value={draftRange.end}
                      onChange={(e) => setDraftRange((r) => ({ ...r, end: e.target.value }))} />
                  </div>
                </div>
              </Popover>
            </div>
            {!rangeValid ? <Notice tone="error">Start date must be on or before end date.</Notice> : (
              <AsyncBlock state={trend}>
                {() => (
                  <MonthlyChart label="Monthly complaints" series={[{ key: 'c', label: 'Complaints', color: 'var(--primary)', points: rangedPoints }]} />
                )}
              </AsyncBlock>
            )}
          </section>

          {/* ---------- Category breakdown (Q5) ---------- */}
          <section className="section" aria-labelledby="categories-title">
            <div className="section-head">
              <h2 id="categories-title" className="section-title">Complaints by category</h2>
              <p className="small muted">All 2023–2025 records. A complaint with problems in several categories counts in each.</p>
            </div>
            <AsyncBlock state={byCategory} empty={(rows) => rows.length === 0} emptyText="No complaints recorded.">
              {(rows) => (
                <BarList items={rows.map((r) => ({
                  key: r.major_category ?? 'none',
                  label: categoryLabel(r.major_category),
                  meta: `${count(r.problems)} problems · latest ${date(r.most_recent)}`,
                  value: Number(r.complaints),
                }))} />
              )}
            </AsyncBlock>
          </section>

          {/* ---------- Complaint history (Q3 + Q9 filter) ---------- */}
          <section className="section" aria-labelledby="complaints-title">
            <div className="row-between">
              <div className="section-head">
                <h2 id="complaints-title" className="section-title">Complaint history</h2>
                <p className="small muted">One row per non-duplicate problem, newest first, {periodLabel}.</p>
              </div>
              <Popover label={categoryLabelText} title="Problem category" active={Boolean(filters.major)} width={340} align="right"
                onReset={() => setFilters({ major: '', minor: '', c_offset: '0' })} resetLabel="Show all">
                <SelectInput label="Category" value={filters.major} placeholder="All categories" options={majors}
                  onChange={(v) => setFilters({ major: v, minor: '', c_offset: '0' })} />
                <SelectInput label="Subtype" value={filters.minor} placeholder={filters.major ? 'All subtypes' : 'Pick a category first'}
                  options={minors} onChange={(v) => setFilters({ minor: v, c_offset: '0' })} />

              </Popover>
            </div>
            <AsyncBlock state={complaints} empty={(data) => data.rows.length === 0} emptyText="No complaints in this period.">
              {(data) => (
                <div className="stack">
                  {!data.complete ? (
                    <Notice tone="caveat">Showing the newest {COMPLAINT_MAX.toLocaleString()} problems. Narrow the dates to see older ones.</Notice>
                  ) : null}
                  {complaintRows.length === 0 ? <Notice>No complaints in this period match this category.</Notice> : (
                    <DataTable
                      caption="Complaint history"
                      rowKey={(r) => r.problem_id}
                      rows={complaintRows.slice(complaintOffset, complaintOffset + complaintLimit)}
                      columns={[
                        { key: 'received_date', label: 'Received', numeric: true, render: (r) => date(r.received_date) },
                        { key: 'major_category', label: 'Category', render: (r) => categoryLabel(r.major_category) },
                        { key: 'minor_category', label: 'Subtype', render: (r) => categoryLabel(r.minor_category) },
                        { key: 'problem_status', label: 'Problem', render: (r) => <StatusTag value={r.problem_status} /> },
                        { key: 'status_description', label: 'Status note', render: (r) => <span className="clamp" title={r.status_description ?? ''}>{r.status_description ?? '—'}</span> },
                      ]}
                    />
                  )}
                  {complaintRows.length > 0 ? (
                    <>
                      <Pager offset={complaintOffset} limit={complaintLimit}
                        count={complaintRows.slice(complaintOffset, complaintOffset + complaintLimit).length}
                        total={complaintRows.length} unit="problems"
                        onChange={(o) => setFilters({ c_offset: String(o) })}
                        pageSizes={PAGE_SIZES} onLimitChange={(n) => setFilters({ c_limit: String(n), c_offset: '0' })} />
                    </>
                  ) : null}
                </div>
              )}
            </AsyncBlock>
          </section>

          {/* ---------- Violation history ---------- */}
          <section className="section" aria-labelledby="violations-title">
            <div className="section-head">
              <h2 id="violations-title" className="section-title">Violation history</h2>
              <p className="small muted">All imported violations, including older ones still open. Newest inspection first.</p>
            </div>
            <div className="row profile-vfilters">
              <div className="row" role="group" aria-label="Violation class">
                {['C', 'B', 'A', 'I'].map((c) => (
                  <label key={c} className="chip" title={CLASS_HELP[c]}>
                    <input type="checkbox" checked={selectedClasses.includes(c)} onChange={() => toggleClass(c)} />
                    Class {c}
                  </label>
                ))}
              </div>
              <div className="segmented" role="group" aria-label="Violation status">
                {[{ v: '', l: 'All' }, { v: 'Open', l: 'Open' }, { v: 'Close', l: 'Closed' }].map((o) => (
                  <button key={o.l} type="button" aria-pressed={filters.v_status === o.v}
                    onClick={() => setFilters({ v_status: o.v, v_offset: '0' })}>{o.l}</button>
                ))}
              </div>
            </div>
            <p className="xs muted">Class C is immediately hazardous, B is hazardous, A is non-hazardous, I is an information order. No class selected shows all.</p>
            <AsyncBlock state={violations} empty={(rows) => rows.length === 0 && violationOffset === 0} emptyText="No violations match these filters.">
              {(allRows) => {
                const rows = serverPage(allRows, violationLimit, violationOffset);
                return (
                <div className="stack">
                  <DataTable
                    caption="Violation history"
                    rowKey={(r) => r.violation_id}
                    rows={rows}
                    columns={[
                      { key: 'inspection_date', label: 'Inspected', numeric: true, render: (r) => date(r.inspection_date) },
                      { key: 'violation_class', label: 'Class', render: (r) => <ClassTag value={r.violation_class} /> },
                      { key: 'nov_description', label: 'Description', render: (r) => <span className="clamp" title={r.nov_description ?? ''}>{r.nov_description ?? '—'}</span> },
                      { key: 'violation_status', label: 'Status', render: (r) => <StatusTag value={r.violation_status} /> },
                      { key: 'current_status', label: 'Latest action', render: (r) => (
                        <span className="small">{r.current_status ? titleCase(r.current_status) : '—'}<br /><span className="xs muted num">{date(r.current_status_date)}</span></span>
                      ) },
                    ]}
                  />
                  <Pager offset={violationOffset} limit={violationLimit} count={rows.length} unit="violations"
                    total={totalOf(allRows) ?? (allRows.length > violationLimit ? allRows.length : null)}
                    onChange={(o) => setFilters({ v_offset: String(o) })}
                    pageSizes={PAGE_SIZES} onLimitChange={(n) => setFilters({ v_limit: String(n), v_offset: '0' })} />
                </div>
                );
              }}
            </AsyncBlock>
          </section>
          <Disclaimer />
        </div>

        {/* ---------- Sticky summary panel ---------- */}
        <aside className="profile-aside">
          <div className="panel profile-summary">
            <div className="profile-lead">
              <p className="eyebrow">Open violations</p>
              <p className={`figure${openCount > 0 ? '' : ' faint'}`}>{count(b.open_violations)}</p>
              <p className="small muted">of <span className="num">{count(b.total_violations)}</span> total in the imported snapshot</p>
            </div>
            <SaveButton buildingId={b.building_id} block />
            <div className="profile-links">
              {b.zip ? <Link to={`/neighborhood?zip=${b.zip}`}>See how ZIP {b.zip} ranks</Link> : null}
              <Link to="/saved">Compare saved buildings</Link>
            </div>

            <section className="profile-reliability" aria-labelledby="reliability-title">
              <h2 id="reliability-title" className="profile-panel-title">Record reliability</h2>
              {trendFull.loading && !trendFull.data ? <p className="loading">Checking…</p> : flags.length === 0 ? (
                <p className="small muted">No coverage issues found. Checks: apartment count, location, record status, complaint gaps of {GAP_MONTHS}+ months, and violation records.</p>
              ) : (
                <ul className="reliability">
                  {flags.map((f) => (
                    <li key={f.title}>
                      <strong className="small">{f.title}</strong>
                      <p className="xs muted">{f.body}</p>
                    </li>
                  ))}
                </ul>
              )}
              {trendFull.error ? <Notice tone="error">Complaint coverage check unavailable: {trendFull.error.message}</Notice> : null}
            </section>
          </div>
        </aside>
      </div>
    </div>
  );
}

function BackLink() {
  const navigate = useNavigate();
  const canGoBack = typeof window !== 'undefined' && window.history.state?.idx > 0;
  return (
    <p className="backlink">
      {canGoBack ? (
        <button type="button" className="btn btn-ghost" onClick={() => navigate(-1)}><BackIcon /> Back to results</button>
      ) : (
        <Link className="btn btn-ghost" to="/"><BackIcon /> Search buildings</Link>
      )}
    </p>
  );
}
