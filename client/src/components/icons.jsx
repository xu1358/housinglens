// Simple inline icons (24px grid, stroke = currentColor). No icon library.
const base = {
  width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
};

export const SearchIcon = (p) => (
  <svg {...base} {...p}><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></svg>
);
export const AreaIcon = (p) => (
  <svg {...base} {...p}><path d="M3 20V9l5-4 5 4v11" /><path d="M13 20V12l4-3 4 3v8" /><path d="M2 20h20" /></svg>
);
export const HeartIcon = ({ filled, ...p }) => (
  <svg {...base} {...p} fill={filled ? 'currentColor' : 'none'}>
    <path d="M12 20s-7.5-4.6-9.2-9.3C1.7 7.6 3.8 4.5 7 4.5c2 0 3.6 1.1 5 3 1.4-1.9 3-3 5-3 3.2 0 5.3 3.1 4.2 6.2C19.5 15.4 12 20 12 20z" />
  </svg>
);
export const ChevronDown = (p) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...p}><path d="M4 6l4 4 4-4" /></svg>
);
export const CloseIcon = (p) => (
  <svg {...base} width="18" height="18" {...p}><path d="M6 6l12 12M18 6L6 18" /></svg>
);
export const DrawIcon = (p) => (
  <svg {...base} width="18" height="18" {...p}><path d="M4 18l3-10 9-4 4 9-8 6z" /><circle cx="4" cy="18" r="1.4" fill="currentColor" /></svg>
);
export const BackIcon = (p) => (
  <svg {...base} width="18" height="18" {...p}><path d="M15 5l-7 7 7 7" /></svg>
);
export const MapIcon = (p) => (
  <svg {...base} width="18" height="18" {...p}><path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2z" /><path d="M9 4v14M15 6v14" /></svg>
);
export const ListIcon = (p) => (
  <svg {...base} width="18" height="18" {...p}><path d="M8 6h13M8 12h13M8 18h13" /><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01" strokeWidth="2.5" /></svg>
);
