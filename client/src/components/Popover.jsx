import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown } from './icons.jsx';
import './Popover.css';

// Only one popover is open at a time across the page.
const OPEN_EVENT = 'housinglens:popover-open';
const EDGE = 12; // minimum gap between a panel and the window edge (px)
const GAP = 8;   // gap between the trigger and the panel (px)

// Where the panel fits: slide it sideways to stay inside the window, and open it
// above the trigger when there is more room there than below.
// prevDx is the shift already applied, so measuring never has to touch the DOM.
function fitPanel(panel, trigger, prevDx) {
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const rect = panel.getBoundingClientRect();
  const left = rect.left - prevDx;
  const right = rect.right - prevDx;
  let dx = 0;
  if (right > vw - EDGE) dx = vw - EDGE - right;
  if (left + dx < EDGE) dx = EDGE - left;
  const t = trigger.getBoundingClientRect();
  const below = vh - t.bottom - GAP - EDGE;
  const above = t.top - GAP - EDGE;
  const up = panel.scrollHeight > below && above > below;
  return { dx: Math.round(dx), up, maxHeight: Math.max(160, Math.floor(up ? above : below)) };
}

/**
 * Filter-bar trigger + dialog panel.
 * - children: panel content, or a function receiving { close }
 * - onApply: renders the footer's primary button; called before closing
 * - onReset: renders a "Reset" text button in the footer
 * - active: trigger shows the selected (applied) state
 */
export default function Popover({
  label, title, children, active = false, disabled = false, width = 320, align = 'left',
  onApply, applyLabel = 'Show results', applyDisabled = false, onReset, resetLabel = 'Reset', onOpen,
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrapRef = useRef(null);
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const [fit, setFit] = useState(null);

  // Measure before paint so the panel never flashes off-screen; refit on resize and scroll.
  useLayoutEffect(() => {
    if (!open) { setFit(null); return undefined; }
    let dx = 0;
    const refit = () => {
      if (!panelRef.current || !triggerRef.current) return;
      const next = fitPanel(panelRef.current, triggerRef.current, dx);
      dx = next.dx;
      setFit((prev) => (prev && prev.dx === next.dx && prev.up === next.up && prev.maxHeight === next.maxHeight ? prev : next));
    };
    refit();
    window.addEventListener('resize', refit);
    window.addEventListener('scroll', refit, true);
    return () => {
      window.removeEventListener('resize', refit);
      window.removeEventListener('scroll', refit, true);
    };
  }, [open]);

  const close = (returnFocus = true) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  };

  useEffect(() => {
    const onOther = (event) => { if (event.detail !== id) setOpen(false); };
    window.addEventListener(OPEN_EVENT, onOther);
    return () => window.removeEventListener(OPEN_EVENT, onOther);
  }, [id]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => { if (event.key === 'Escape') { event.stopPropagation(); close(); } };
    const onPointer = (event) => { if (!wrapRef.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointer);
    // move focus into the panel
    const first = panelRef.current?.querySelector('input, select, button, [tabindex]:not([tabindex="-1"])');
    first?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const toggle = () => {
    if (!open) {
      window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: id }));
      onOpen?.();
    }
    setOpen((o) => !o);
  };

  return (
    <div className="popover" ref={wrapRef}>
      <button ref={triggerRef} type="button" className={`trigger${active ? ' is-active' : ''}`}
        aria-expanded={open} aria-controls={`${id}-panel`} aria-haspopup="dialog" disabled={disabled} onClick={toggle}>
        {label}
        <ChevronDown />
      </button>
      {open ? (
        <div ref={panelRef} id={`${id}-panel`} role="dialog" aria-label={title ?? (typeof label === 'string' ? label : undefined)}
          className={`popover-panel popover-${align}${fit?.up ? ' is-up' : ''}`}
          style={{
            width,
            transform: fit?.dx ? `translateX(${fit.dx}px)` : undefined,
            maxHeight: fit ? `min(${fit.maxHeight}px, 640px)` : undefined,
          }}>
          {title ? <h2 className="popover-title">{title}</h2> : null}
          <div className="popover-body">
            {typeof children === 'function' ? children({ close }) : children}
          </div>
          {onApply || onReset ? (
            <div className="popover-footer">
              {onReset ? <button type="button" className="btn btn-ghost" onClick={onReset}>{resetLabel}</button> : null}
              {onApply ? (
                <button type="button" className="btn btn-primary btn-lg popover-apply" disabled={applyDisabled}
                  onClick={() => { onApply(); close(); }}>
                  {applyLabel}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
