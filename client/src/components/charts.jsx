import { useId, useMemo, useState } from 'react';
import { month as formatMonth, count as formatCount } from '../format.js';
import './charts.css';

function niceMax(value) {
  if (value <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(value));
  const f = value / exp;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return nice * exp;
}

// Monthly line chart. points: [{ month: 'YYYY-MM', value: number }]
// series: optional extra lines [{ key, label, color, points }]
export function MonthlyChart({ series, height = 200, label, formatValue = formatCount }) {
  const titleId = useId();
  const [hover, setHover] = useState(null);
  const width = 720;
  const pad = { top: 12, right: 12, bottom: 24, left: 40 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  const months = series[0]?.points.map((p) => p.month) ?? [];
  const max = useMemo(
    () => niceMax(Math.max(0, ...series.flatMap((s) => s.points.map((p) => p.value ?? 0)))),
    [series],
  );
  const x = (i) => pad.left + (months.length <= 1 ? innerW / 2 : (i / (months.length - 1)) * innerW);
  const y = (v) => pad.top + innerH - (v / max) * innerH;

  if (!months.length) return null;

  const yTicks = [0, max / 2, max];
  const xTicks = months.map((m, i) => ({ m, i })).filter(({ m }, idx) => m.endsWith('-01') || idx === 0);

  const onMove = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width) * width;
    const i = Math.round(((px - pad.left) / innerW) * (months.length - 1));
    setHover(Math.max(0, Math.min(months.length - 1, i)));
  };

  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId}
        onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        <title id={titleId}>{label}</title>
        {yTicks.map((t) => (
          <g key={t}>
            <line className="chart-grid" x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} />
            <text className="chart-axis" x={pad.left - 8} y={y(t)} dy="0.32em" textAnchor="end">{formatValue(t)}</text>
          </g>
        ))}
        {xTicks.map(({ m, i }) => (
          <text key={m} className="chart-axis" x={x(i)} y={height - 6} textAnchor={i === 0 ? 'start' : 'middle'}>
            {m.endsWith('-01') ? m.slice(0, 4) : formatMonth(m)}
          </text>
        ))}
        {series.map((s) => (
          <polyline key={s.key} className="chart-line" style={{ stroke: s.color }}
            points={s.points.map((p, i) => `${x(i)},${y(p.value ?? 0)}`).join(' ')} />
        ))}
        {hover !== null ? (
          <g>
            <line className="chart-cursor" x1={x(hover)} x2={x(hover)} y1={pad.top} y2={pad.top + innerH} />
            {series.map((s) => (
              <circle key={s.key} cx={x(hover)} cy={y(s.points[hover]?.value ?? 0)} r="3.5" style={{ fill: s.color }} className="chart-dot" />
            ))}
          </g>
        ) : null}
      </svg>
      <figcaption className="chart-readout" aria-live="polite">
        {hover !== null ? (
          <>
            <span className="muted">{formatMonth(months[hover])}</span>
            {series.map((s) => (
              <span key={s.key} className="chart-readout-item">
                <span className="chart-swatch" style={{ background: s.color }} />
                {s.label} <span className="num">{s.points[hover]?.value === null ? '—' : formatValue(s.points[hover]?.value ?? 0)}</span>
              </span>
            ))}
          </>
        ) : (
          <>
            {series.map((s) => (
              <span key={s.key} className="chart-readout-item">
                <span className="chart-swatch" style={{ background: s.color }} />{s.label}
              </span>
            ))}
            <span className="muted">Hover for monthly values</span>
          </>
        )}
      </figcaption>
    </figure>
  );
}

// Horizontal bar list. items: [{ key, label, value, meta }]
export function BarList({ items, formatValue = formatCount, color = 'var(--primary)' }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul className="barlist">
      {items.map((item) => (
        <li key={item.key} className="barlist-row">
          <div className="barlist-label">
            <span>{item.label}</span>
            {item.meta ? <span className="muted xs">{item.meta}</span> : null}
          </div>
          <div className="barlist-bar" aria-hidden="true">
            <span style={{ width: `${(item.value / max) * 100}%`, background: color }} />
          </div>
          <span className="num barlist-value">{formatValue(item.value)}</span>
        </li>
      ))}
    </ul>
  );
}
