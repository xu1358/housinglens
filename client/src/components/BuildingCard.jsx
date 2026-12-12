import { memo } from 'react';
import { Link } from 'react-router-dom';
import { useSaved } from '../saved.js';
import { thumbnailGrid } from '../tiles.js';
import { address, count, titleCase } from '../format.js';
import { HeartIcon } from './icons.jsx';
import './BuildingCard.css';

// Grayscale location thumbnail: OSM tiles around the building, pin at the center.
const Thumbnail = memo(function Thumbnail({ lat, lng }) {
  if (lat === null || lat === undefined || lng === null || lng === undefined) {
    return <div className="bcard-thumb bcard-thumb-empty"><span>Location not recorded</span></div>;
  }
  const grid = thumbnailGrid(Number(lat), Number(lng));
  return (
    <div className="bcard-thumb" aria-hidden="true">
      <div className="bcard-tiles"
        style={{ width: grid.width, height: grid.height, left: `calc(50% - ${grid.pointX}px)`, top: `calc(50% - ${grid.pointY}px)` }}>
        {grid.tiles.map((t) => (
          <img key={`${t.x}-${t.y}`} src={t.url} alt="" loading="lazy" decoding="async" draggable="false"
            width="256" height="256" style={{ left: t.left, top: t.top }} />
        ))}
      </div>
      <span className="bcard-pin" />
    </div>
  );
});

function Facts({ items }) {
  return (
    <ul className="bcard-facts">
      {items.filter(Boolean).map((item) => <li key={item.key}>{item.node}</li>)}
    </ul>
  );
}

/**
 * Building result card.
 * variant: 'search' | 'shortlist' | 'saved'
 * building: Q1 / Q2 / Q8 row (Q8 rows carry lat/lng added by the page)
 */
export default function BuildingCard({
  building: b, variant = 'search', lat, lng, highlighted, onHover, badges = [], footer, headingLevel = 3,
}) {
  const { isSaved, toggle } = useSaved();
  const saved = isSaved(b.building_id);
  const Heading = `h${headingLevel}`;
  const allBadges = [...badges];
  if (lat === null || lat === undefined) allBadges.push({ key: 'unmapped', label: 'Not mapped' });
  if (b.apartments === null || b.apartments === undefined || Number(b.apartments) <= 0) {
    allBadges.push({ key: 'noapts', label: 'No apartment count' });
  }

  const apts = b.apartments === null || b.apartments === undefined ? null : count(b.apartments);
  const placeFacts = [
    apts !== null ? { key: 'apts', node: <><b className="num">{apts}</b> apts</> } : { key: 'apts', node: 'Apts not recorded' },
    b.boro ? { key: 'boro', node: titleCase(b.boro) } : null,
    b.zip ? { key: 'zip', node: <span className="num">{b.zip}</span> } : null,
  ];

  return (
    <article className={`bcard${highlighted ? ' is-highlighted' : ''}`}
      onMouseEnter={onHover ? () => onHover(b.building_id) : undefined}
      onMouseLeave={onHover ? () => onHover(null) : undefined}>
      <Link to={`/building/${b.building_id}`} className="bcard-link" aria-label={`Open profile: ${address(b)}`} />
      <Thumbnail lat={lat} lng={lng} />
      {allBadges.length ? (
        <div className="bcard-badges">
          {allBadges.slice(0, 2).map((badge) => (
            <span key={badge.key} className={`badge${badge.tone ? ` badge-${badge.tone}` : ''}`}>{badge.label}</span>
          ))}
        </div>
      ) : null}
      <button type="button" className={`bcard-heart${saved ? ' is-saved' : ''}`} aria-pressed={saved}
        aria-label={saved ? `Remove ${address(b)} from saved` : `Save ${address(b)}`}
        onClick={() => toggle(b.building_id)}>
        <HeartIcon filled={saved} />
      </button>

      <div className="bcard-body">
        {variant === 'shortlist' ? (
          <>
            <Heading className="bcard-headline">
              <span className="num">{count(b.complaints_in_selected_categories)}</span>
              <span className="bcard-headline-unit"> complaints in the 3 categories</span>
            </Heading>
            <Facts items={[
              { key: 'h', node: <>Heat <b className="num">{rate1(b.heat_per_100_apts)}</b></> },
              { key: 'p', node: <>Plumbing <b className="num">{rate1(b.plumbing_per_100_apts)}</b></> },
              { key: 's', node: <>Safety <b className="num">{rate1(b.safety_per_100_apts)}</b></> },
            ]} />
            <p className="bcard-sub">per 100 apartments</p>
            <address className="bcard-address">{address(b)}</address>
            <Facts items={placeFacts} />
          </>
        ) : (
          <>
            <Heading className="bcard-headline bcard-headline-address">{address(b)}</Heading>
            <Facts items={placeFacts} />
            <p className="bcard-meta">Building <span className="num">{b.building_id}</span></p>
          </>
        )}
        {footer ? <div className="bcard-footer">{footer}</div> : null}
      </div>
    </article>
  );
}

function rate1(value) {
  if (value === null || value === undefined) return '—';
  return Number(value).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function SkeletonCard() {
  return (
    <div className="bcard bcard-skeleton" aria-hidden="true">
      <div className="bcard-thumb skeleton" style={{ borderRadius: 0 }} />
      <div className="bcard-body">
        <div className="skeleton" style={{ height: 22, width: '70%' }} />
        <div className="skeleton" style={{ height: 14, width: '55%' }} />
        <div className="skeleton" style={{ height: 12, width: '35%' }} />
      </div>
    </div>
  );
}
