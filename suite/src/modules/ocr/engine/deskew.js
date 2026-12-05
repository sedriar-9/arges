// Deskew a passport image before OCR.
//
// This is the browser adapter around the page-geometry code ported from
// VeriDoc (preprocess/*.js — transpiled from its TypeScript, algorithms
// unchanged). VeriDoc runs those on `sharp` buffers on a server; here the same
// functions run on a canvas, so nothing leaves the browser.
//
// Why it earns its place: on the quality sweep the extension scored 9/9 on a
// square-on scan, 6/9 on the same page rotated 3.5 degrees and 2/9 at 8
// degrees — a phone photo held slightly crooked loses the surname, the given
// name and the place of birth outright, because a tilted MRZ never lines up
// with the horizontal band the reader looks for. Straightening the page first
// is the single cheapest fix for that, and it costs one small grayscale pass.

import { estimateSkewFromGray } from './preprocess/skew.js';
import { otsuThreshold } from './preprocess/raster.js';

/** Analysis resolution — enough structure to see text lines, cheap to sweep. */
const ANALYSIS_MAX_DIM = 900;

/**
 * Rotate only when the estimate is both meaningful and trusted.
 *
 * Below half a degree the rotation costs a resample and buys nothing, and a
 * low-confidence estimate on a sparse page is worse than leaving it alone —
 * the estimator itself says so, which is what `confidence` is for.
 */
const MIN_DEGREES = 0.5;
const MIN_CONFIDENCE = 0.30;

/** Past this the page is not skewed, it is rotated; that is a different fix. */
const MAX_DEGREES = 15;

/** Downsample a canvas to a grayscale buffer in the shape the estimator wants. */
export function grayFromCanvas(canvas, maxDim = ANALYSIS_MAX_DIM) {
  const scale = Math.min(1, maxDim / Math.max(canvas.width, canvas.height));
  const w = Math.max(1, Math.round(canvas.width * scale));
  const h = Math.max(1, Math.round(canvas.height * scale));

  let src = canvas;
  if (scale < 1) {
    const small = document.createElement('canvas');
    small.width = w; small.height = h;
    const g = small.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(canvas, 0, 0, w, h);
    src = small;
  }

  const rgba = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const data = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < data.length; i += 1, p += 4) {
    // Rec. 601 luma, the same weighting sharp uses for its grayscale.
    data[i] = (rgba[p] * 299 + rgba[p + 1] * 587 + rgba[p + 2] * 114) / 1000;
  }
  return { data, width: w, height: h, sourceWidth: canvas.width, sourceHeight: canvas.height, scale };
}

/** Rotate a canvas about its centre, growing it so no content is clipped. */
export function rotateCanvas(canvas, degrees) {
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
  const w = Math.ceil(canvas.width * cos + canvas.height * sin);
  const h = Math.ceil(canvas.width * sin + canvas.height * cos);

  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const g = out.getContext('2d', { willReadFrequently: true });
  // White, not transparent: the binarisers downstream treat alpha 0 as black
  // and would invent a border of ink all the way round the page.
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.translate(w / 2, h / 2);
  g.rotate(rad);
  g.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return out;
}

/**
 * Straighten a page if it is measurably crooked.
 *
 * Returns the original canvas untouched when there is nothing worth doing, so
 * callers can use the result unconditionally.
 */
// Text-line projection search. For every candidate angle, project the ink of
// the page onto the vertical axis; when the angle matches the text lines the
// profile turns into sharp peaks (lines) and gaps, so the energy of its
// derivative peaks. Robust to a dark photo background, which only adds a
// constant. Returns the angle to ROTATE BY (degrees, canvas convention) and
// how much sharper that angle is than leaving the page alone.
export function estimateSkewByLines(canvas, maxDeg = 8, step = 0.25) {
  const g = grayFromCanvas(canvas, 900);
  const { data, width: w, height: h } = g;
  // Local-mean ink mask via an integral image.
  const W = w + 1, I = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) { let rs = 0; for (let x = 0; x < w; x++) { rs += data[y * w + x]; I[(y + 1) * W + x + 1] = I[y * W + x + 1] + rs; } }
  const r = 12;
  const xs = [], ys = [];
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x += 2) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const mean = (I[(y1 + 1) * W + x1 + 1] - I[y0 * W + x1 + 1] - I[(y1 + 1) * W + x0] + I[y0 * W + x0]) / area;
      if (data[y * w + x] < mean * 0.82) { xs.push(x - w / 2); ys.push(y - h / 2); }
    }
  }
  if (xs.length < 500) return { degrees: 0, ratio: 1 };
  const H = Math.ceil(Math.hypot(w, h)) + 2;
  const prof = new Float32Array(H);
  const energy = (deg) => {
    const t = deg * Math.PI / 180, c = Math.cos(t), sn = Math.sin(t);
    prof.fill(0);
    for (let i = 0; i < xs.length; i++) {
      const yy = (xs[i] * sn + ys[i] * c + H / 2) | 0;
      if (yy >= 0 && yy < H) prof[yy]++;
    }
    let e = 0;
    for (let i = 1; i < H; i++) { const d = prof[i] - prof[i - 1]; e += d * d; }
    return e;
  };
  let best = 0, bestE = -1;
  const e0 = energy(0);
  for (let a = -maxDeg; a <= maxDeg + 1e-9; a += step) { const e = energy(a); if (e > bestE) { bestE = e; best = a; } }
  for (let a = best - step; a <= best + step + 1e-9; a += step / 5) { const e = energy(a); if (e > bestE) { bestE = e; best = a; } }
  return { degrees: best, ratio: bestE / Math.max(1, e0) };
}

export function deskewCanvas(canvas) {
  let estimate;
  try {
    estimate = estimateSkewFromGray(grayFromCanvas(canvas));
  } catch (e) {
    console.warn('ARGES OCR: skew estimation failed, using the page as-is:', e.message);
    estimate = { degrees: 0, confidence: 0, method: 'failed' };
  }
  // Second opinion from the text lines themselves. The estimator above was
  // measured missing a 3° phone tilt outright (it locked on to the frame);
  // the line-projection search does not.
  try {
    const lines = estimateSkewByLines(canvas);
    if (Math.abs(lines.degrees) >= MIN_DEGREES && lines.ratio >= 1.15 &&
        Math.abs(lines.degrees - (-estimate.degrees)) > 0.5) {
      return { canvas: rotateCanvas(canvas, lines.degrees), applied: lines.degrees,
               estimate: { degrees: -lines.degrees, confidence: Math.min(1, lines.ratio - 1), method: 'text lines' } };
    }
  } catch (e) { /* keep the first estimate */ }

  const { degrees, confidence, method } = estimate;
  const worth = Math.abs(degrees) >= MIN_DEGREES &&
                Math.abs(degrees) <= MAX_DEGREES &&
                confidence >= MIN_CONFIDENCE;

  if (!worth) {
    return { canvas, applied: 0, estimate };
  }

  return { canvas: rotateCanvas(canvas, -degrees), applied: -degrees, estimate };
}

// ── Content crop ──────────────────────────────────────────────────────────
// A passport photocopied onto A4 fills a third of the page; the rest is white.
// Rendering the sheet at a fixed width then leaves the MRZ letters a few
// pixels tall. Find where the ink actually is, so callers can re-render or
// crop to that region.

export function contentBox(canvas) {
  const g = grayFromCanvas(canvas, 600);
  // Ink is DARK. Otsu alone splits a beige page from its white margins and
  // calls the whole page ink (or worse, calls the page "background" and the
  // margins "ink"); capping the threshold keeps only real print. A photo on
  // a dark background then counts as all ink and is simply left uncropped.
  const thr = Math.min(otsuThreshold(g.data), 110);
  const { width: w, height: h, data } = g;
  const rows = new Uint32Array(h), cols = new Uint32Array(w);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (data[y * w + x] < thr) { rows[y]++; cols[x]++; }
  }
  // Trim only genuinely empty margins. A column of MRZ fillers ("<<<<<") has
  // very little ink, so any threshold above "a couple of pixels" cuts the
  // zone's tail off; a stray speck merely means less cropping, which is safe.
  const rowMin = 2, colMin = 2;
  let top = 0, bot = h - 1, left = 0, right = w - 1;
  while (top < h && rows[top] < rowMin) top++;
  while (bot > top && rows[bot] < rowMin) bot--;
  while (left < w && cols[left] < colMin) left++;
  while (right > left && cols[right] < colMin) right--;
  if (top >= bot || left >= right) return { x: 0, y: 0, w: 1, h: 1 };
  return { x: left / w, y: top / h, w: (right - left + 1) / w, h: (bot - top + 1) / h };
}

/** Crop to the ink when it fills clearly less than the page. */
export function autoCropContent(canvas, minFill = 0.72) {
  const b = contentBox(canvas);
  if (b.w * b.h >= minFill) return { canvas, box: b, cropped: false };
  const m = 0.03;
  const x0 = Math.max(0, Math.floor((b.x - m) * canvas.width));
  const y0 = Math.max(0, Math.floor((b.y - m) * canvas.height));
  const x1 = Math.min(canvas.width, Math.ceil((b.x + b.w + m) * canvas.width));
  const y1 = Math.min(canvas.height, Math.ceil((b.y + b.h + m) * canvas.height));
  const out = document.createElement('canvas');
  out.width = x1 - x0; out.height = y1 - y0;
  out.getContext('2d', { willReadFrequently: true }).drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return { canvas: out, box: b, cropped: true };
}
