import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, DATA_END, DATA_START } from '../api.js';
import { useAsync } from '../hooks.js';
import { useSaved } from '../saved.js';
import { address, place, count, rate, date } from '../format.js';
import { Notice, Pager, PercentileMeter, PAGE_SIZES, DEFAULT_PAGE_SIZE } from '../components/ui.jsx';
import BuildingCard, { SkeletonCard } from '../components/BuildingCard.jsx';
import Popover from '../components/Popover.jsx';
import { Disclaimer } from '../components/AppShell.jsx';
import './Saved.css';

const MAX_COMPARE = 4;
// The comparison shows one group of measures at a time to keep the table short.
const VIEWS = [
  { value: 'record', label: 'Building record' },
  { value: 'peers', label: 'Size peers' },
  { value: 'zip', label: 'Whole ZIP' },
];
const TOLERANCES = [
  { value: '0.1', label: '±10% apartments' },
  { value: '0.25', label: '±25% apartments' },
  { value: '0.5', label: '±50% apartments' },
];

// Resolve one request per item; failures stay attached to their item instead of failing the whole page.
async function settle(items, load) {
  const results = await Promise.allSettled(items.map(load));
  return Object.fromEntries(items.map((item, i) => [
    item,
    results[i].status === 'fulfilled' ? { data: results[i].value } : { error: results[i].reason },
  ]));
}

export default function Saved() {
  const { ids, remove } = useSaved();
  const [compare, setCompare] = useState(() => ids.slice(0, MAX_COMPARE));
  const [tolerance, setTolerance] = useState('0.25');
  const [range, setRange] = useState({ start: DATA_START, end: DATA_END });
  const [applied, setApplied] = useState({ tolerance: '0.25', start: DATA_START, end: DATA_END });
  const [view, setView] = useState('peers');
  const [listOffset, setListOffset] = useState(0);
  const [listLimit, setListLimit] = useState(DEFAULT_PAGE_SIZE);

  // drop buildings from the comparison when they are unsaved
  useEffect(() => setCompare((c) => c.filter((id) => ids.includes(id))), [ids]);
  // stay on a page that still has buildings after one is removed
  useEffect(() => {
    if (listOffset > 0 && listOffset >= ids.length) setListOffset(Math.max(0, (Math.ceil(ids.length / listLimit) - 1) * listLimit));
  }, [ids.length, listOffset, listLimit]);

  // ---------- Q2 for every saved building ----------
  const profiles = useAsync((signal) => settle(ids, (id) => api.building(id, signal)), [ids.join(',')], ids.length > 0);

  // ---------- Q12 for the compared buildings ----------
  const peers = useAsync(
    (signal) => settle(compare, (id) => api.peers(id, {
      tolerance: applied.tolerance, start_date: applied.start, end_date: applied.end,
    }, signal)),
    [compare.join(','), applied.tolerance, applied.start, applied.end],
    compare.length > 0,
  );

  // ---------- Q10 once per ZIP among the compared buildings ----------
  const compareZips = useMemo(() => {
    const zips = compare.map((id) => profiles.data?.[id]?.data?.zip).filter(Boolean);
    return [...new Set(zips)].sort();
  }, [compare, profiles.data]);
  const benchmarks = useAsync(
    (signal) => settle(compareZips, (zip) => api.zipBenchmarksAll(zip, signal)),
    [compareZips.join(',')],
    compareZips.length > 0,
  );

  const toggleCompare = (id) => {
    setCompare((c) => (c.includes(id) ? c.filter((x) => x !== id) : c.length >= MAX_COMPARE ? c : [...c, id]));
  };


  if (!ids.length) {
    return (
      <div className="page">
        <div className="page-head">
          <p className="eyebrow">Saved buildings &amp; comparison</p>
          <h1 className="page-title">No saved buildings yet</h1>
        </div>
        <div className="guide card saved-guide">
          <ol className="guide-steps">
            <li><strong>Find buildings.</strong> Search an address or ZIP code on the <Link to="/">Search</Link> page.</li>
            <li><strong>Save them.</strong> Tap the heart on a result card or use <em>Save building</em> on a profile.</li>
            <li><strong>Compare.</strong> Come back here to compare up to {MAX_COMPARE} buildings against similar-size buildings in their ZIP code.</li>
          </ol>
          <p className="xs muted">Saved buildings are kept in this browser only.</p>
        </div>
      </div>
    );
  }

  const profileOf = (id) => profiles.data?.[id]?.data ?? null;
  const benchmarkOf = (id) => {
    const zip = profileOf(id)?.zip;
    const entry = zip ? benchmarks.data?.[zip] : null;
    if (!entry) return { state: benchmarks.loading ? 'loading' : 'missing' };
    if (entry.error) return { state: 'error', message: entry.error.message };
    const row = entry.data.find((r) => r.building_id === id);
    return row ? { state: 'ok', row } : { state: 'excluded' };
  };
  const peerOf = (id) => peers.data?.[id] ?? null;

  return (
    <div className="page">
      <div className="page-head">
        <p className="eyebrow">Saved buildings &amp; comparison</p>
        <h1 className="page-title">Saved buildings</h1>
        <p className="lede">Pick up to {MAX_COMPARE} buildings to compare side by side against peers in their ZIP code.</p>
      </div>

      {/* ---------- Saved list ---------- */}
      <section className="stack" aria-label="Saved buildings">
        <div className="row-between">
          <h2 className="results-count">
            {ids.length} saved · {compare.length} selected to compare
          </h2>
          {compare.length >= MAX_COMPARE ? <p className="xs muted">Up to {MAX_COMPARE} buildings can be compared at once.</p> : null}
        </div>
        <div className="saved-grid">
          {ids.slice(listOffset, listOffset + listLimit).map((id) => {
            const entry = profiles.data?.[id];
            const b = entry?.data;
            const checked = compare.includes(id);
            if (!b) {
              return entry?.error ? (
                <div key={id} className="card saved-missing">
                  <p className="small"><span className="num">Building {id}</span>: {entry.error.message}</p>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(id)}>Remove</button>
                </div>
              ) : <SkeletonCard key={id} />;
            }
            return (
              <BuildingCard key={id} building={b} variant="saved" lat={b.latitude} lng={b.longitude} headingLevel={3}
                badges={Number(b.open_violations) > 0 ? [{ key: 'open', label: `${count(b.open_violations)} open violations` }] : []}
                footer={(
                  <label className="chip">
                    <input type="checkbox" checked={checked} disabled={!checked && compare.length >= MAX_COMPARE}
                      onChange={() => toggleCompare(id)} />
                    {checked ? 'Comparing' : 'Compare'}
                  </label>
                )}
              />
            );
          })}
        </div>
        <Pager offset={listOffset} limit={listLimit} count={ids.slice(listOffset, listOffset + listLimit).length}
          total={ids.length} unit="buildings" onChange={setListOffset}
          pageSizes={PAGE_SIZES} onLimitChange={(n) => { setListLimit(n); setListOffset(0); }} />
      </section>

      {/* ---------- Comparison ---------- */}
      <section className="section saved-compare" aria-labelledby="compare-title">
        <div className="row-between">
          <div className="section-head">
            <h2 id="compare-title" className="section-title">Comparison</h2>
            <p className="small muted">Percentiles run from 0 to 100; higher means a worse rate than more of the group. The tick marks the median.</p>
          </div>
          <div className="row">
            <Popover label={TOLERANCES.find((t) => t.value === applied.tolerance)?.label.replace(' apartments', '')}
              title="Peer group size" active={applied.tolerance !== '0.25'} width={300} align="right"
              onOpen={() => setTolerance(applied.tolerance)}
              onApply={() => setApplied((a) => ({ ...a, tolerance }))}>
              <p className="xs muted">Peers are active buildings in the same ZIP code with a similar apartment count.</p>
              <div className="option-list" role="radiogroup" aria-label="Peer size range">
                {TOLERANCES.map((t) => (
                  <label key={t.value} className="check">
                    <input type="radio" name="tolerance" checked={tolerance === t.value} onChange={() => setTolerance(t.value)} />
                    {t.label}
                  </label>
                ))}
              </div>
            </Popover>
            <Popover label={applied.start === DATA_START && applied.end === DATA_END ? 'Dates: 2023–2025' : `${applied.start.slice(0, 7)} to ${applied.end.slice(0, 7)}`}
              title="Date range" active={applied.start !== DATA_START || applied.end !== DATA_END} width={340} align="right"
              onOpen={() => setRange({ start: applied.start, end: applied.end })}
              applyDisabled={range.start > range.end}
              onApply={() => setApplied((a) => ({ ...a, start: range.start, end: range.end }))}
              onReset={() => setRange({ start: DATA_START, end: DATA_END })}>
              <p className="xs muted">Applies to the size-peer benchmark.</p>
              <div className="fields-2">
                <div className="field">
                  <label className="field-label" htmlFor="s-from">From</label>
                  <input id="s-from" type="date" className="input num" min={DATA_START} max={DATA_END} value={range.start}
                    onChange={(e) => setRange((r) => ({ ...r, start: e.target.value }))} />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="s-to">To</label>
                  <input id="s-to" type="date" className="input num" min={DATA_START} max={DATA_END} value={range.end}
                    onChange={(e) => setRange((r) => ({ ...r, end: e.target.value }))} />
                </div>
              </div>
            </Popover>
          </div>
        </div>

        {compare.length === 0 ? (
          <Notice>Choose <strong>Compare</strong> on two or more saved buildings above to see them side by side.</Notice>
        ) : (
          <div className="stack">
          <div className="segmented" role="group" aria-label="Measures to compare">
            {VIEWS.map((v) => (
              <button key={v.value} type="button" aria-pressed={view === v.value} onClick={() => setView(v.value)}>{v.label}</button>
            ))}
          </div>
          <div className="table-wrap">
            <table className="table compare">
              <caption className="visually-hidden">Side-by-side comparison</caption>
              <thead>
                <tr>
                  <th scope="col" className="compare-metric"><span className="visually-hidden">Measure</span></th>
                  {compare.map((id) => {
                    const b = profileOf(id);
                    return (
                      <th key={id} scope="col" className="compare-col">
                        {b ? <Link to={`/building/${id}`} className="compare-name">{address(b)}</Link> : <span className="num">Building {id}</span>}
                        <span className="compare-place">{b ? place(b) : ''}</span>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {view === 'record' ? (<>
                <GroupRow span={compare.length} title="Building record" note="All imported violations" />
                <MetricRow label="Apartments" ids={compare} render={(id) => {
                  const b = profileOf(id);
                  return b ? (b.apartments === null ? <span className="muted">Not recorded</span> : count(b.apartments)) : '…';
                }} />
                <MetricRow label="Total violations" ids={compare} render={(id) => count(profileOf(id)?.total_violations)} />
                <MetricRow label="Open violations" ids={compare} render={(id) => count(profileOf(id)?.open_violations)} />
                </>) : null}

                {view === 'peers' ? (<>

                <GroupRow span={compare.length} title="Size peers in the same ZIP"
                  note={`${TOLERANCES.find((t) => t.value === applied.tolerance)?.label}, ${date(applied.start)} – ${date(applied.end)}`} />
                {peers.error ? (
                  <tr><td colSpan={compare.length + 1}><Notice tone="error">{peers.error.message}</Notice></td></tr>
                ) : (
                  <>
                    <MetricRow label="Peer group" ids={compare} render={(id) => peerCell(peerOf(id), peers.loading, (p) => (
                      <><span className="num">{count(p.peer_count)}</span> buildings<br /><span className="xs muted num">{count(p.peer_min_apartments)}–{count(p.peer_max_apartments)} apts</span></>
                    ))} />
                    <MetricRow label="Complaints" ids={compare} render={(id) => peerCell(peerOf(id), peers.loading, (p) => count(p.complaints))} />
                    <MetricRow label="Complaints per 100 apts" ids={compare} render={(id) => peerCell(peerOf(id), peers.loading, (p) => (
                      <><span className="num">{rate(p.complaints_per_100_apts)}</span><span className="xs muted"> · peer median <span className="num">{rate(p.peer_median_complaints_per_100_apts)}</span></span></>
                    ))} />
                    <MetricRow label="Complaint percentile" ids={compare} render={(id) => peerCell(peerOf(id), peers.loading, (p) => (
                      <PercentileMeter value={p.complaint_percentile} label="Complaint rate percentile among size peers" />
                    ))} />
                    <MetricRow label="Class B/C violations" ids={compare} render={(id) => peerCell(peerOf(id), peers.loading, (p) => count(p.bc_violations))} />
                    <MetricRow label="B/C per 100 apts" ids={compare} render={(id) => peerCell(peerOf(id), peers.loading, (p) => (
                      <><span className="num">{rate(p.bc_per_100_apts)}</span><span className="xs muted"> · peer median <span className="num">{rate(p.peer_median_bc_per_100_apts)}</span></span></>
                    ))} />
                    <MetricRow label="B/C percentile" ids={compare} render={(id) => peerCell(peerOf(id), peers.loading, (p) => (
                      <PercentileMeter value={p.bc_percentile} label="Class B/C rate percentile among size peers" />
                    ))} />
                  </>
                )}
                </>) : null}

                {view === 'zip' ? (<>
                <GroupRow span={compare.length} title="All buildings in the ZIP" note="All imported records, not limited by the dates above" />
                <MetricRow label="Complaints per 100 apts" ids={compare} render={(id) => benchCell(benchmarkOf(id), (r) => rate(r.complaint_rate))} />
                <MetricRow label="Complaint percentile" ids={compare} render={(id) => benchCell(benchmarkOf(id), (r) => (
                  <PercentileMeter value={r.complaint_percentile} label="Complaint rate percentile within the ZIP" />
                ))} />
                <MetricRow label="B/C per 100 apts" ids={compare} render={(id) => benchCell(benchmarkOf(id), (r) => rate(r.bc_rate))} />
                <MetricRow label="B/C percentile" ids={compare} render={(id) => benchCell(benchmarkOf(id), (r) => (
                  <PercentileMeter value={r.bc_percentile} label="Class B/C rate percentile within the ZIP" />
                ))} />
                </>) : null}
              </tbody>
            </table>
          </div>
          </div>
        )}
      </section>
      <Disclaimer />
    </div>
  );
}

function GroupRow({ span, title, note }) {
  return (
    <tr className="compare-group">
      <th scope="rowgroup" colSpan={span + 1}>
        {title}<span className="muted"> · {note}</span>
      </th>
    </tr>
  );
}

function MetricRow({ label, ids, render }) {
  return (
    <tr>
      <th scope="row" className="compare-metric">{label}</th>
      {ids.map((id) => <td key={id} className="num compare-cell">{render(id)}</td>)}
    </tr>
  );
}

function peerCell(entry, loading, render) {
  if (!entry) return loading ? <span className="muted">…</span> : <span className="muted">—</span>;
  if (entry.error) {
    return <span className="xs muted">Not available: {entry.error.status === 404 ? 'no apartment count recorded' : entry.error.message}</span>;
  }
  return render(entry.data);
}

function benchCell(entry, render) {
  if (entry.state === 'loading') return <span className="muted">…</span>;
  if (entry.state === 'error') return <span className="xs muted">Not available: {entry.message}</span>;
  if (entry.state === 'excluded') return <span className="xs muted">Not ranked: needs an active record with an apartment count</span>;
  if (entry.state === 'missing') return <span className="xs muted">Not available: no ZIP recorded</span>;
  return render(entry.row);
}
