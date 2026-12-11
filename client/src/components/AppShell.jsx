import { NavLink, Outlet } from 'react-router-dom';
import { useSaved } from '../saved.js';
import { SearchIcon, AreaIcon, HeartIcon } from './icons.jsx';
import './AppShell.css';

const RAIL = [
  { to: '/', label: 'Search', Icon: SearchIcon, end: true },
  { to: '/neighborhood', label: 'Areas', Icon: AreaIcon, title: 'Neighborhood ranking and trends' },
  { to: '/saved', label: 'Saved', Icon: HeartIcon },
];

export default function AppShell() {
  const { ids } = useSaved();
  return (
    <div className="shell">
      <a className="skip-link" href="#main">Skip to main content</a>
      <header className="shell-header">
        <NavLink to="/" className="wordmark" aria-label="HousingLens home">HousingLens</NavLink>
        <p className="shell-coverage">Public NYC HPD records · 2023–2025</p>
      </header>
      <nav className="rail" aria-label="Primary">
        <ul>
          {RAIL.map(({ to, label, Icon, end, title }) => (
            <li key={to}>
              <NavLink to={to} end={end} className="rail-link" title={title}>
                <span className="rail-icon">
                  <Icon />
                  {to === '/saved' && ids.length > 0 ? (
                    <span className="rail-count num" aria-label={`${ids.length} saved`}>{ids.length}</span>
                  ) : null}
                </span>
                <span>{label}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <main id="main" className="shell-main" tabIndex={-1}>
        <Outlet />
      </main>
    </div>
  );
}

// Disclaimer shown at the bottom of list and detail views.
export function Disclaimer() {
  return (
    <p className="disclaimer">
      HousingLens describes public NYC HPD complaint, problem and violation records and their coverage (2023–2025,
      plus older violations still open in the imported snapshot). It does not certify any building as safe and does
      not show rental availability.
    </p>
  );
}
