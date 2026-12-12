import { useMemo, useState } from 'react';

// columns: [{ key, label, align: 'right', render(row), sortValue(row), sortable, title }]
// Sorting is client-side over the rows passed in.
export default function DataTable({ columns, rows, rowKey, onRowClick, selectedKey, initialSort, caption }) {
  const [sort, setSort] = useState(initialSort ?? null); // { key, dir: 'asc' | 'desc' }

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return rows;
    const value = col.sortValue ?? ((row) => row[col.key]);
    const factor = sort.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      if (va === vb) return 0;
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      return (typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb))) * factor;
    });
  }, [rows, sort, columns]);

  const toggleSort = (key) => {
    setSort((prev) => (prev?.key === key ? { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: 'desc' }));
  };

  return (
    <div className="table-wrap">
      <table className="table">
        {caption ? <caption className="visually-hidden">{caption}</caption> : null}
        <thead>
          <tr>
            {columns.map((col) => {
              const active = sort?.key === col.key;
              const ariaSort = active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none';
              return (
                <th key={col.key} className={col.align === 'right' ? 'r' : undefined} title={col.title}
                  aria-sort={col.sortable ? ariaSort : undefined} scope="col">
                  {col.sortable ? (
                    <button type="button" className="sort-btn" aria-sort={ariaSort} onClick={() => toggleSort(col.key)}>
                      {col.label}
                      <span className="sort-mark" aria-hidden="true">{active ? (sort.dir === 'asc' ? '↑' : '↓') : ''}</span>
                    </button>
                  ) : col.label}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => {
            const key = rowKey(row);
            const classes = [onRowClick ? 'is-clickable' : '', selectedKey === key ? 'is-selected' : ''].filter(Boolean).join(' ');
            return (
              <tr key={key} className={classes || undefined} onClick={onRowClick ? () => onRowClick(row) : undefined}>
                {columns.map((col) => (
                  <td key={col.key} className={[col.align === 'right' ? 'r' : '', col.numeric ? 'num' : ''].filter(Boolean).join(' ') || undefined}>
                    {col.render ? col.render(row) : row[col.key] ?? '—'}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
