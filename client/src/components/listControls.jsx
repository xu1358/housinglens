import Popover from './Popover.jsx';
import './listControls.css';

// Numbered pagination. The API returns no totals, so pages run up to the
// current page, plus one more when the current page is full.
export function Pagination({ page, pageSize, rowCount, onChange }) {
  const hasNext = rowCount === pageSize;
  const last = hasNext ? page + 1 : page;
  const first = Math.max(1, last - 6);
  const pages = [];
  for (let p = first; p <= last; p += 1) pages.push(p);
  if (page === 1 && !hasNext) return null;
  return (
    <nav className="pagination" aria-label="Result pages">
      <button type="button" className="page-item" disabled={page === 1} onClick={() => onChange(page - 1)} aria-label="Previous page">‹</button>
      {first > 1 ? <span className="page-gap" aria-hidden="true">…</span> : null}
      {pages.map((p) => (
        <button key={p} type="button" className={`page-item${p === page ? ' is-current' : ''}`}
          aria-current={p === page ? 'page' : undefined} onClick={() => onChange(p)}>{p}</button>
      ))}
      <button type="button" className="page-item" disabled={!hasNext} onClick={() => onChange(page + 1)} aria-label="Next page">›</button>
    </nav>
  );
}

// "Sort: …" text-button menu. Sorting applies to the rows on the current page.
export function SortMenu({ value, options, onChange }) {
  const current = options.find((o) => o.value === value) ?? options[0];
  return (
    <div className="sortmenu">
      <Popover label={<span>Sort: {current.label}</span>} title="Sort this page" width={260} align="right">
        {({ close }) => (
          <div className="option-list" role="radiogroup" aria-label="Sort order">
            {options.map((o) => (
              <label key={o.value} className="check">
                <input type="radio" name="sort" checked={o.value === current.value}
                  onChange={() => { onChange(o.value); close(); }} />
                {o.label}
              </label>
            ))}
            <p className="xs muted">Sorting reorders the results on this page.</p>
          </div>
        )}
      </Popover>
    </div>
  );
}
