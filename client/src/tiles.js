// Web-Mercator tile math for the card location thumbnails.
// Uses the same OpenStreetMap tile server as the main map.

export const TILE_SIZE = 256;
export const TILE_URL = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;

// Fractional tile coordinates of a point at zoom z.
export function tileXY(lat, lng, z) {
  const n = 2 ** z;
  const x = ((lng + 180) / 360) * n;
  const rad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  return { x, y };
}

// A 3×2 tile grid that covers at least ±256px horizontally and ±128px vertically
// around the point. Returns the tiles plus the point's pixel position in the grid.
export function thumbnailGrid(lat, lng, z = 17) {
  const { x, y } = tileXY(lat, lng, z);
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  const fx = x - tx;
  const fy = y - ty;
  const top = fy < 0.5 ? ty - 1 : ty; // pick the neighbouring row closest to the point
  const tiles = [];
  for (let row = 0; row < 2; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      tiles.push({ x: tx - 1 + col, y: top + row, left: col * TILE_SIZE, top: row * TILE_SIZE, url: TILE_URL(z, tx - 1 + col, top + row) });
    }
  }
  return {
    tiles,
    pointX: TILE_SIZE + fx * TILE_SIZE,
    pointY: (ty - top) * TILE_SIZE + fy * TILE_SIZE,
    width: 3 * TILE_SIZE,
    height: 2 * TILE_SIZE,
  };
}
