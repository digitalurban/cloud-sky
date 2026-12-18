/**
 * Turns Met Office radar files into the radar panel's map grid, off the main thread so the 3D sky stays smooth.
 * In: { id, keys, zoom, originX, originY, span, size }. Out: one { id, key, grid } per key, or { id, key, error }.
 * Grid values: 0 dry, 1 outside radar coverage, otherwise rain intensity 0..255.
 */
import { loadFrame, parseFrame } from './metoffice-radar.mjs';
import { rainRateToIntensity } from './radar.mjs';

function cellLookup(frame, { zoom, originX, originY, span, size }) {
  const n = 2 ** zoom;
  const step = span / size;
  const lons = Float64Array.from({ length: size }, (_, i) => ((originX + (i + 0.5) * step) / n) * 360 - 180);
  const cells = new Int32Array(size * size);
  for (let y = 0, i = 0; y < size; y++) {
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (originY + (y + 0.5) * step)) / n))) * 180) / Math.PI;
    for (let x = 0; x < size; x++, i++) cells[i] = frame.indexAt(lons[x], lat);
  }
  return cells;
}

self.onmessage = async ({ data: job }) => {
  let cells = null;
  for (const key of job.keys) {
    try {
      const frame = parseFrame(await loadFrame(key));
      cells ??= cellLookup(frame, job); // every file shares one layout
      const grid = new Uint8Array(cells.length);
      for (let i = 0; i < cells.length; i++) {
        const mmh = cells[i] < 0 ? NaN : frame.rate[cells[i]];
        if (Number.isNaN(mmh)) grid[i] = 1;
        else if (mmh >= 0.1) grid[i] = Math.ceil(rainRateToIntensity(mmh) * 255);
      }
      self.postMessage({ id: job.id, key, grid }, [grid.buffer]);
    } catch (err) {
      self.postMessage({ id: job.id, key, error: String(err?.message || err) });
    }
  }
};
