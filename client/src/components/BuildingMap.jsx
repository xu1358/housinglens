import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MapContainer, TileLayer, CircleMarker, Marker, Popup, useMap, useMapEvents } from 'react-leaflet';
import L from './leafletSetup.js';
import 'leaflet-draw';
import './BuildingMap.css';

// Canvas paths can't take CSS classes; these match --text-2 / --surface in tokens.css.
const CONTEXT_STYLE = { fillColor: '#535364', fillOpacity: 0.45, color: '#FFFFFF', weight: 1, opacity: 1 };

export const NYC_VIEW = { lat: 40.7128, lng: -73.95, zoom: 11 };
export const PILL_ZOOM = 15;

// Ray-casting point-in-polygon on [lat, lng] vertices.
function pointInPolygon(lat, lng, vertices) {
  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const [yi, xi] = vertices[i];
    const [yj, xj] = vertices[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function boundsParams(b) {
  return {
    min_lat: b.getSouth().toFixed(6), max_lat: b.getNorth().toFixed(6),
    min_lng: b.getWest().toFixed(6), max_lng: b.getEast().toFixed(6),
  };
}

function shapeFromLayer(layer) {
  const ring = layer.getLatLngs()[0].map((p) => [p.lat, p.lng]);
  return {
    bounds: boundsParams(layer.getBounds()),
    contains: (lat, lng) => lat !== null && lng !== null && pointInPolygon(lat, lng, ring),
  };
}

const SHAPE_STYLE = { color: '#0041d9', weight: 2, fillColor: '#0041d9', fillOpacity: 0.06 };

// Drawing is started from page buttons (drawSignal / clearSignal), not a map toolbar.
function DrawController({ drawSignal, clearSignal, onShapeChange }) {
  const map = useMap();
  const groupRef = useRef(null);
  const handlerRef = useRef(null);
  const callbackRef = useRef(onShapeChange);
  callbackRef.current = onShapeChange;

  useEffect(() => {
    const group = new L.FeatureGroup();
    groupRef.current = group;
    map.addLayer(group);
    const onCreated = (event) => {
      group.clearLayers();
      group.addLayer(event.layer);
      callbackRef.current?.(shapeFromLayer(event.layer));
    };
    map.on(L.Draw.Event.CREATED, onCreated);
    return () => {
      map.off(L.Draw.Event.CREATED, onCreated);
      handlerRef.current?.disable();
      map.removeLayer(group);
    };
  }, [map]);

  useEffect(() => {
    if (!drawSignal) return;
    handlerRef.current?.disable();
    const handler = new L.Draw.Polygon(map, { allowIntersection: false, showArea: false, shapeOptions: SHAPE_STYLE });
    handlerRef.current = handler;
    handler.enable();
  }, [drawSignal, map]);

  useEffect(() => {
    if (!clearSignal) return;
    handlerRef.current?.disable();
    groupRef.current?.clearLayers();
  }, [clearSignal]);

  return null;
}

// Reports user-driven view changes (debounced). Programmatic fits are ignored.
function ViewWatcher({ onViewChange, onZoom, programmaticRef }) {
  const timer = useRef(null);
  const map = useMapEvents({
    moveend: () => {
      onZoom(map.getZoom());
      if (programmaticRef.current) { programmaticRef.current = false; return; }
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        const c = map.getCenter();
        onViewChange?.({ bounds: map.getBounds(), zoom: map.getZoom(), center: { lat: c.lat, lng: c.lng } });
      }, 300);
    },
  });
  useEffect(() => () => clearTimeout(timer.current), []);
  return null;
}

function FitToPoints({ points, fitKey, programmaticRef }) {
  const map = useMap();
  useEffect(() => {
    if (!fitKey) return;
    const located = points.filter((p) => p.lat !== null && p.lng !== null);
    if (!located.length) return;
    programmaticRef.current = true;
    // if the view does not actually change, no moveend fires; release the flag anyway
    const release = setTimeout(() => { programmaticRef.current = false; }, 900);
    if (located.length === 1) {
      map.setView([located[0].lat, located[0].lng], Math.max(map.getZoom(), 17));
    } else {
      map.fitBounds(L.latLngBounds(located.map((p) => [p.lat, p.lng])), { padding: [40, 40], maxZoom: 17 });
    }
    return () => clearTimeout(release);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, map]);
  return null;
}

function ZoomControl() {
  const map = useMap();
  useEffect(() => {
    const control = L.control.zoom({ position: 'bottomright' });
    control.addTo(map);
    return () => control.remove();
  }, [map]);
  return null;
}

function MarkerPopup({ p }) {
  return (
    <Popup closeButton={false} offset={[0, -6]} autoPan={false}>
      <div className="bmap-popup">
        <strong>{p.title}</strong>
        <span className="muted">{p.subtitle}</span>
        <Link to={`/building/${p.id}`}>Open profile</Link>
      </div>
    </Popup>
  );
}

/**
 * points: [{ id, lat, lng, title, subtitle, tone, pill }]
 *   tone: 'primary' | 'ramp-1'..'ramp-4'; pill: short text shown as a label pill at close zoom
 */
export default function BuildingMap({
  points, highlightedId, onHover, onSelect, onShapeChange, onViewChange,
  drawSignal, clearSignal, fitKey, initialView = NYC_VIEW, legend, children,
}) {
  const [zoom, setZoom] = useState(initialView.zoom);
  const programmaticRef = useRef(false);
  const showPills = zoom >= PILL_ZOOM;
  // Thousands of gray context dots draw on one canvas instead of one SVG node each.
  const canvas = useMemo(() => L.canvas({ padding: 0.3 }), []);

  return (
    <div className="bmap">
      <MapContainer center={[initialView.lat, initialView.lng]} zoom={initialView.zoom} minZoom={10} maxZoom={19}
        className="bmap-canvas" zoomControl={false}>
        {/* OpenStreetMap standard tiles: no API key. Desaturated in BuildingMap.css. */}
        <TileLayer
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          maxZoom={19}
        />
        <ZoomControl />
        <DrawController drawSignal={drawSignal} clearSignal={clearSignal} onShapeChange={onShapeChange} />
        <ViewWatcher onViewChange={onViewChange} onZoom={setZoom} programmaticRef={programmaticRef} />
        <FitToPoints points={points} fitKey={fitKey} programmaticRef={programmaticRef} />
        {points.filter((p) => p.lat !== null && p.lng !== null).map((p) => {
          const hot = p.id === highlightedId;
          const handlers = {
            click: () => onSelect?.(p.id),
            mouseover: () => onHover?.(p.id),
            mouseout: () => onHover?.(null),
          };
          if (showPills && p.pill !== undefined) {
            const icon = L.divIcon({
              className: 'bpill-wrap',
              html: `<span class="bpill bpill-${p.tone ?? 'primary'}${hot ? ' is-hot' : ''}">${p.pill}</span>`,
              iconSize: null,
            });
            return (
              <Marker key={`${p.id}-pill-${hot}-${p.pill}`} position={[p.lat, p.lng]} icon={icon} eventHandlers={handlers}
                zIndexOffset={hot ? 1000 : 0} title={p.title}>
                <MarkerPopup p={p} />
              </Marker>
            );
          }
          if (p.tone === 'context' && !hot) {
            return (
              <CircleMarker key={`${p.id}-context`} center={[p.lat, p.lng]} radius={3.5} renderer={canvas}
                pathOptions={CONTEXT_STYLE} eventHandlers={{ click: handlers.click }}>
                <MarkerPopup p={p} />
              </CircleMarker>
            );
          }
          return (
            <CircleMarker key={`${p.id}-${p.tone}-${hot}`} center={[p.lat, p.lng]}
              radius={hot ? 8 : p.tone === 'context' ? 3.5 : 5}
              pathOptions={{ className: `bmarker bmarker-${p.tone ?? 'primary'}${hot ? ' is-hot' : ''}` }}
              eventHandlers={handlers}>
              <MarkerPopup p={p} />
            </CircleMarker>
          );
        })}
      </MapContainer>
      {children}
      {legend ? <div className="bmap-legend">{legend}</div> : null}
    </div>
  );
}
