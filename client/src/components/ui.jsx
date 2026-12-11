import { useId } from 'react';
import { useSaved } from '../saved.js';
import { BOROUGHS, DATA_END, DATA_START } from '../api.js';
import { titleCase, percentile as formatPercentile } from '../format.js';
import { HeartIcon } from './icons.jsx';
import './ui.css';

export function Field({ label, hint, children }) {
  const id = useId();
  const child = typeof children === 'function' ? children(id) : children;
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>{label}</label>
      {child}
      {hint ? <span className="field-hint">{hint}</span> : null}
    </div>
  );
}

export function TextInput({ label, hint, value, onChange, placeholder, inputMode, maxLength, invalid, numeric }) {
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <input
          id={id}
          className={`input${numeric ? ' num' : ''}`}
          value={value}
          placeholder={placeholder}
          inputMode={inputMode}
          maxLength={maxLength}
          aria-invalid={invalid ? 'true' : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

export function SelectInput({ label, hint, value, onChange, options, placeholder }) {
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <select id={id} className="select" value={value} onChange={(e) => onChange(e.target.value)}>
          {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
          {options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      )}
    </Field>
  );
}

export const boroughOptions = BOROUGHS.map((b) => ({ value: b, label: titleCase(b) }));

export function BoroughSelect({ value, onChange, placeholder = 'All boroughs', label = 'Borough' }) {
  return <SelectInput label={label} value={value} onChange={onChange} options={boroughOptions} placeholder={placeholder} />;
}

export function DateInput({ label, value, onChange }) {
  return (
    <Field label={label}>
      {(id) => (
        <input id={id} type="date" className="input num" value={value} min={DATA_START} max={DATA_END}
          onChange={(e) => onChange(e.target.value)} />
      )}
    </Field>
  );
}

export function DateRange({ start, end, onChange }) {
  return (
    <>
      <DateInput label="From" value={start} onChange={(v) => onChange({ start: v, end })} />
      <DateInput label="To" value={end} onChange={(v) => onChange({ start, end: v })} />
    </>
  );
}

export function Notice({ children, tone }) {
  const cls = tone === 'error' ? 'notice notice-error' : tone === 'caveat' ? 'notice notice-caveat' : 'notice';
  return <div className={cls} role={tone === 'error' ? 'alert' : undefined}>{children}</div>;
}

// Standard loading / error / empty handling for one async block.
export function AsyncBlock({ state, empty, emptyText = 'No records match.', children }) {
  if (state.error) return <Notice tone="error">{state.error.message}</Notice>;
  if (state.loading && !state.data) return <p className="loading">Loading…</p>;
  if (!state.data) return null;
  if (empty?.(state.data)) return <Notice>{emptyText}</Notice>;
  return (
    <div className={state.loading ? 'is-refreshing' : undefined} aria-busy={state.loading || undefined}>
      {children(state.data)}
    </div>
  );
}

// Rows-per-page choices shared by every table.
export const PAGE_SIZES = [10, 25, 50, 100];
export const DEFAULT_PAGE_SIZE = 10;
export const pageSize = (v) => (PAGE_SIZES.includes(Number(v)) ? Number(v) : DEFAULT_PAGE_SIZE);
// A server page should hold at most `limit` rows; if an older API ignored the
// limit and sent everything, page through it here instead.
export function serverPage(rows, limit, offset) {
  return rows.length > limit ? rows.slice(offset, offset + limit) : rows;
}

// Total row count for a table: from the API's total_count column when present,
// otherwise unknown (null).
export function totalOf(rows) {
  const n = rows?.length ? Number(rows[0].total_count) : NaN;
  return Number.isFinite(n) ? n : null;
}

// total (optional) adds "of N" and the page count.
// pageSizes + onLimitChange (optional) add a "Show N per page" dropdown;
// changing it goes back to the first page.
export function Pager({ offset, limit, count, onChange, unit = 'rows', pageSizes, onLimitChange, hasNext, total }) {
  const page = Math.floor(offset / limit) + 1;
  const known = total !== null && total !== undefined;
  const pages = known ? Math.max(1, Math.ceil(total / limit)) : null;
  const next = hasNext !== undefined ? hasNext : known ? offset + count < total : count >= limit;
  const sizeId = useId();
  return (
    <div className="pager">
      <span>
        {count === 0 ? `No ${unit}` : `${unit[0].toUpperCase() + unit.slice(1)} ${(offset + 1).toLocaleString()}–${(offset + count).toLocaleString()}`}
        {known ? <> of <strong className="num pager-total">{total.toLocaleString()}</strong></> : null}
        {' · '}page {page}{known ? ` of ${pages.toLocaleString()}` : ''}
      </span>
      <span className="row">
        {pageSizes && onLimitChange ? (
          <span className="pager-size">
            <label htmlFor={sizeId}>Show</label>
            <select id={sizeId} className="select select-sm" value={limit}
              onChange={(e) => onLimitChange(Number(e.target.value))}>
              {pageSizes.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <span>per page</span>
          </span>
        ) : null}
        <button type="button" className="btn btn-secondary btn-sm" disabled={offset === 0}
          onClick={() => onChange(Math.max(0, offset - limit))}>Previous</button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={!next}
          onClick={() => onChange(offset + limit)}>Next</button>
      </span>
    </div>
  );
}

export function ClassTag({ value }) {
  const v = String(value ?? '').toUpperCase();
  const cls = v === 'C' ? 'tag tag-c' : v === 'B' ? 'tag tag-b' : 'tag';
  return <span className={cls} title={CLASS_HELP[v]}>Class {v || '?'}</span>;
}

export const CLASS_HELP = {
  A: 'Class A: non-hazardous',
  B: 'Class B: hazardous',
  C: 'Class C: immediately hazardous',
  I: 'Class I: information order',
};

export function StatusTag({ value }) {
  const open = String(value ?? '').toUpperCase().startsWith('OPEN');
  return <span className={open ? 'tag tag-open' : 'tag'}>{open ? 'Open' : 'Closed'}</span>;
}

export function SaveButton({ buildingId, size, block }) {
  const { isSaved, toggle } = useSaved();
  const saved = isSaved(buildingId);
  return (
    <button type="button"
      className={`btn save-btn ${saved ? 'btn-secondary is-saved' : 'btn-primary'}${size === 'sm' ? ' btn-sm' : ''}${block ? ' btn-block' : ''}`}
      aria-pressed={saved} onClick={() => toggle(buildingId)}>
      <HeartIcon filled={saved} />
      {saved ? 'Saved' : 'Save building'}
    </button>
  );
}

// Thin horizontal meter for a 0..1 percentile (higher = worse rate).
export function PercentileMeter({ value, label }) {
  if (value === null || value === undefined) return <span className="muted">—</span>;
  const pct = Math.max(0, Math.min(1, Number(value))) * 100;
  return (
    <div className="pmeter" role="img" aria-label={`${label ?? 'Percentile'}: ${formatPercentile(value)} percentile`}>
      <div className="pmeter-track">
        <div className="pmeter-tick" style={{ left: '50%' }} />
        <div className="pmeter-dot" style={{ left: `${pct}%` }} />
      </div>
      <span className="num pmeter-value">{formatPercentile(value)}</span>
    </div>
  );
}
