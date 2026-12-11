import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown } from './icons.jsx';
import './Popover.css';

// Only one popover is open at a time across the page.
const OPEN_EVENT = 'housinglens:popover-open';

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
          className={`popover-panel popover-${align}`} style={{ width }}>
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
