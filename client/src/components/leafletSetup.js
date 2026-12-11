// leaflet-draw is a plain script that expects a global `L`. This module must be
// imported before 'leaflet-draw' so the global exists when that script runs.
import L from 'leaflet';

window.L = L;

export default L;
