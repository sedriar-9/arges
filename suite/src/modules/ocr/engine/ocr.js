// ARGES — offline passport OCR (adapted from IVAC Autofiller Pro v4.8) for scanned/photographed passports.
//
// Everything runs locally via tesseract.js (bundled in ocr/). No passport image
// or extracted data ever leaves the browser.
//
// Performance notes, learned the hard way: tesseract.js runs in WebAssembly and
// is roughly 5-20x slower than native tesseract, so image size dominates
// runtime. Two rules follow from that:
//   1. Never hand the engine a big image. Every band is capped by a pixel
//      budget, so a 3000px-tall PDF page costs the same as a phone photo.
//   2. Do not brute-force crops. Locate the MRZ band from a row ink-density
//      profile first, so the normal case is ONE small OCR pass.
// Every await is also time-boxed — a stall must surface as an error, never as
// a spinner that runs forever.

import { createWorker } from 'tesseract.js';
import { parseMRZ, mrzScore, mrzCheckDigit } from './mrz.js';
import { deskewCanvas, rotateCanvas, autoCropContent, contentBox } from './deskew.js';
import { sauvola } from './preprocess/enhance.js';

const MRZ_WHITELIST = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<';
const TEXT_WHITELIST = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789/.,-' ";

// Hand Tesseract at most this many pixels. ~1.4MP keeps a pass near 1-3s in WASM.
const MAX_OCR_PIXELS = 1400000;
const MAX_OCR_WIDTH  = 2000;
const PRINTED_OCR_PIXELS = 2400000;  // one pass over small printed labels

const WORKER_INIT_TIMEOUT = 60000;  // engine load: 8MB of wasm + traineddata
const RECOGNIZE_TIMEOUT   = 25000;  // a single OCR pass
const TOTAL_BUDGET        = 45000;  // whole read, across all attempts

// tesseract.js 7.0 (core + worker in ocr/). Output selection is explicit in
// v6+: blocks (word geometry) must be asked for, or only text comes back.
const OCR_DIR = 'ocr';
const RECOG_OUT = { text: true, blocks: true };
let _workerPromise = null;

// ── Diagnostics ───────────────────────────────────────────────────────────
// Every read appends plain-text notes here; readPassport attaches the finished
// report to its result as `_diag`. The editor's "Copy diagnostics" button
// copies that text. It contains the passport TEXT that was read, never the
// image, so it can be pasted for support without sharing the scan.
let DIAG = [];
export function diagReset(label) {
  DIAG = [`ARGES OCR DIAGNOSTICS — ${label}`,
          `Extension ${typeof chrome !== 'undefined' && chrome.runtime ? chrome.runtime.getManifest().version : '?'}   ${new Date().toISOString()}`, ''];
}
export function diag(line) { DIAG.push(line); }
export function diagText() { return DIAG.join('\n'); }

// tesseract.js is bundled (npm), with its worker, core and language files
// served from the extension's own /ocr folder.
export function ocrAvailable() {
  return true;
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
    })
  ]);
}

async function getWorker(onProgress) {
  if (_workerPromise) return _workerPromise;
  if (!ocrAvailable()) throw new Error('OCR engine not loaded (ocr/tesseract.min.js missing).');
  _workerPromise = withTimeout((async () => {
    const worker = await createWorker('eng', 1, {
      workerPath: chrome.runtime.getURL(OCR_DIR + '/worker.min.js'),
      corePath: chrome.runtime.getURL(OCR_DIR + '/tesseract-core-simd-lstm.wasm.js'),
      langPath: chrome.runtime.getURL(OCR_DIR),
      workerBlobURL: false,   // MV3 forbids blob: workers
      cacheMethod: 'none',    // read the bundled files; no copy in IndexedDB
      gzip: false,            // we ship the raw .traineddata
      logger: (m) => {
        if (m.status === 'recognizing text' && onProgress) onProgress(m.progress);
      },
      // Keep engine chatter out of Chrome's extension error log; anything that
      // actually matters is surfaced through our own thrown errors.
      errorHandler: (e) => console.debug('ARGES OCR (engine):', e)
    });
    await worker.setParameters({
      tessedit_char_whitelist: MRZ_WHITELIST,
      tessedit_pageseg_mode: '6',
      preserve_interword_spaces: '0',
      classify_bln_numeric_mode: '0',
      // Send engine diagnostics to nowhere instead of stderr, which Emscripten
      // forwards to console and Chrome then lists as extension errors.
      debug_file: '/dev/null'
    });
    return worker;
  })(), WORKER_INIT_TIMEOUT, 'OCR engine startup').catch((e) => {
    _workerPromise = null;   // allow a retry on the next call
    throw e;
  });
  return _workerPromise;
}

// A second engine instance carrying a model trained ONLY on machine-readable
// zones (OCR-B, the 37-character MRZ alphabet). The general English model
// reads the "<" fillers as K, S, X, E or L, which corrupts names; this one
// was measured to read them correctly. BSD-3 licensed (DoubangoTelecom
// tesseractMRZ, tessdata_fast). Falls back silently to the English model.
let _mrzWorkerPromise = null;
async function getMrzWorker() {
  if (_mrzWorkerPromise) return _mrzWorkerPromise;
  if (!ocrAvailable()) throw new Error('OCR engine not loaded');
  _mrzWorkerPromise = withTimeout((async () => {
    const worker = await createWorker('mrz', 1, {
      workerPath: chrome.runtime.getURL(OCR_DIR + '/worker.min.js'),
      corePath: chrome.runtime.getURL(OCR_DIR + '/tesseract-core-simd-lstm.wasm.js'),
      langPath: chrome.runtime.getURL(OCR_DIR),
      workerBlobURL: false, gzip: false, cacheMethod: 'none',
      errorHandler: (e) => console.debug('ARGES OCR (mrz engine):', e)
    });
    await worker.setParameters({
      tessedit_char_whitelist: MRZ_WHITELIST,
      tessedit_pageseg_mode: '6',
      debug_file: '/dev/null'
    });
    return worker;
  })(), WORKER_INIT_TIMEOUT, 'MRZ engine startup').catch((e) => {
    _mrzWorkerPromise = null;
    throw e;
  });
  return _mrzWorkerPromise;
}

// Load the engine ahead of time so the click-to-result wait is short.
export function warmupOCR() {
  if (!ocrAvailable() || _workerPromise) return;
  getWorker().catch((e) => console.warn('ARGES OCR: warmup failed:', e));
  getMrzWorker().catch((e) => console.warn('ARGES OCR: MRZ model warmup failed:', e));
}

export async function terminateOCR() {
  const p = _workerPromise;
  _workerPromise = null;
  const q = _mrzWorkerPromise;
  _mrzWorkerPromise = null;
  if (q) { try { (await q).terminate(); } catch (e) { /* gone */ } }
  if (!p) return;
  try { (await p).terminate(); } catch (e) { /* already gone */ }
}

// ── Image loading ─────────────────────────────────────────────────────────
export async function fileToCanvas(file) {
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d', { willReadFrequently: true }).drawImage(bmp, 0, 0);
  bmp.close && bmp.close();
  return c;
}

// pdf.js TRANSFERS (detaches) the buffer it is given, so a second read of the
// same ArrayBuffer silently yields nothing. Always hand it a copy, and prefer
// opening the document once and rendering every page from that one handle.
export async function openPDF(getDocument, arrayBuffer) {
  return getDocument({ data: new Uint8Array(arrayBuffer.slice(0)) }).promise;
}

export async function renderPdfPage(pdf, pageNo = 1, targetWidth = 1700) {
  const page = await pdf.getPage(Math.min(pageNo, pdf.numPages));
  const base = page.getViewport({ scale: 1 });
  const scale = Math.max(1.5, Math.min(5, targetWidth / base.width));
  const viewport = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.ceil(viewport.width); c.height = Math.ceil(viewport.height);
  await page.render({ canvasContext: c.getContext('2d', { willReadFrequently: true }), viewport }).promise;
  return { canvas: c, numPages: pdf.numPages };
}

// Render a PDF page to canvas at a resolution high enough for OCR but no more.
export async function pdfPageToCanvas(getDocument, arrayBuffer, pageNo = 1, targetWidth = 1700) {
  const pdf = await openPDF(getDocument, arrayBuffer);
  const page = await pdf.getPage(Math.min(pageNo, pdf.numPages));
  const base = page.getViewport({ scale: 1 });
  const scale = Math.max(1.5, Math.min(5, targetWidth / base.width));
  const viewport = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.ceil(viewport.width); c.height = Math.ceil(viewport.height);
  await page.render({ canvasContext: c.getContext('2d', { willReadFrequently: true }), viewport }).promise;
  return { canvas: c, numPages: pdf.numPages };
}

// ── Pixel operations ──────────────────────────────────────────────────────
function toGray(img) {
  const g = new Float32Array(img.width * img.height);
  const d = img.data;
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    g[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  }
  return g;
}

function otsuThreshold(gray) {
  const hist = new Array(256).fill(0);
  for (let i = 0; i < gray.length; i++) hist[Math.min(255, Math.max(0, gray[i] | 0))]++;
  const total = gray.length;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; thr = i; }
  }
  return thr;
}

// Local mean thresholding via integral image — O(1) per pixel regardless of
// window size. Essential for phone photos with shadows, where one global
// threshold erases half the MRZ.
function adaptiveMask(gray, w, h, k = 0.12) {
  const win = Math.max(15, (Math.floor(Math.min(w, h) * 0.15) | 1));
  const W = w + 1;
  const I = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let rs = 0;
    for (let x = 0; x < w; x++) {
      rs += gray[y * w + x];
      I[(y + 1) * W + (x + 1)] = I[y * W + (x + 1)] + rs;
    }
  }
  const out = new Uint8Array(w * h);   // 1 = ink
  const r = win >> 1;
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum = I[(y1 + 1) * W + (x1 + 1)] - I[y0 * W + (x1 + 1)]
                - I[(y1 + 1) * W + x0] + I[y0 * W + x0];
      out[y * w + x] = gray[y * w + x] < (sum / area) * (1 - k) ? 1 : 0;
    }
  }
  return out;
}

function scaledGray(src, targetW) {
  const s = Math.min(1, targetW / src.width);
  const w = Math.max(50, Math.round(src.width * s));
  const h = Math.max(50, Math.round(src.height * s));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, w, h);
  return { gray: toGray(ctx.getImageData(0, 0, w, h)), w, h };
}

// ── MRZ band location ─────────────────────────────────────────────────────
// The MRZ is two lines of dense, full-width monospace text near the bottom.
// A per-row ink-density profile finds it far more reliably (and far more
// cheaply) than OCRing a ladder of guessed crops.
export function findMRZBand(src) {
  try {
    const { gray, w, h } = scaledGray(src, 600);
    const ink = adaptiveMask(gray, w, h, 0.12);

    // Ink density alone is not enough: a scan of two passport pages has a solid
    // dark seam between them that is denser than any text. Text is
    // distinguished by how often it switches between ink and paper along a row.
    // The MRZ — 44 narrow monospace glyphs across the full width, twice — has
    // the highest transition count anywhere on a passport.
    const inkFrac = new Float32Array(h);
    const trans = new Float32Array(h);
    for (let y = 0; y < h; y++) {
      let n = 0, t = 0, prev = 0;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const v = ink[row + x];
        n += v;
        if (v !== prev) { t++; prev = v; }
      }
      inkFrac[y] = n / w;
      trans[y] = t;
    }

    const minTrans = Math.max(12, w * 0.03);
    // A solid bar is ~100% ink; text sits well below that.
    const isTextRow = (y) => inkFrac[y] >= 0.05 && inkFrac[y] <= 0.65 && trans[y] >= minTrans;

    const runs = [];
    let start = null;
    for (let y = 0; y < h; y++) {
      if (isTextRow(y) && start === null) start = y;
      else if (!isTextRow(y) && start !== null) { runs.push([start, y]); start = null; }
    }
    if (start !== null) runs.push([start, h]);

    // Merge only across the narrow gap between the two MRZ lines.
    const gap = Math.max(2, h * 0.015);
    const merged = [];
    for (const [a, b] of runs) {
      if (merged.length && a - merged[merged.length - 1][1] <= gap) merged[merged.length - 1][1] = b;
      else merged.push([a, b]);
    }

    let best = null, bestScore = -1;
    for (const [a, b] of merged) {
      const ht = (b - a) / h;
      if (ht < 0.008 || ht > 0.14) continue;
      let mt = 0;
      for (let y = a; y < b; y++) mt += trans[y];
      mt /= Math.max(1, b - a);
      const centre = ((a + b) / 2) / h;
      // Transition density identifies the MRZ; position breaks ties, since the
      // MRZ is always the lowest such band on the page.
      const score = mt * (0.6 + 0.4 * centre);
      if (score > bestScore) { bestScore = score; best = [a, b]; }
    }
    if (!best) return null;

    // The MRZ is TWO lines. If only one was captured (the gap between them can
    // exceed the merge threshold), pull in a neighbouring run of comparable
    // transition density — that is its partner line, not body text.
    const meanTrans = ([a, b]) => {
      let t = 0; for (let y = a; y < b; y++) t += trans[y];
      return t / Math.max(1, b - a);
    };
    const bestTrans = meanTrans(best);
    for (const r of merged) {
      if (r === best) continue;
      const near = (r[1] <= best[0] && best[0] - r[1] <= h * 0.045)
                || (r[0] >= best[1] && r[0] - best[1] <= h * 0.045);
      if (near && meanTrans(r) >= bestTrans * 0.45) {
        best = [Math.min(best[0], r[0]), Math.max(best[1], r[1])];
        break;
      }
    }

    let [a, b] = best;
    const maxGrow = Math.max(2, Math.round(h * 0.012));
    let grown = 0;
    while (a > 0 && isTextRow(a - 1) && grown < maxGrow) { a--; grown++; }
    grown = 0;
    while (b < h && isTextRow(b) && grown < maxGrow) { b++; grown++; }

    let top = a / h, bot = b / h;
    const pad = Math.max((bot - top) * 0.40, 0.010);
    top = Math.max(0, top - pad); bot = Math.min(1, bot + pad);
    if (bot - top < 0.045) {
      const need = 0.045 - (bot - top);
      top = Math.max(0, top - need * 0.7); bot = Math.min(1, bot + need * 0.3);
    }
    if (bot - top > 0.18) top = Math.max(0, bot - 0.18);
    return { top, bot, score: bestScore };
  } catch (e) {
    console.warn('ARGES OCR: band detection failed, using fixed crops:', e);
    return null;
  }
}

// Colour-aware ink extraction. Every Bangladeshi passport page is printed on
// a pink/green guilloche; the personal data are printed in near-black. A pixel
// is ink when it is (a) clearly darker than the LOCAL paper (the brightest
// tenth of its neighbourhood, so shadows and uneven scans do not matter) and
// (b) roughly neutral in colour — the security pattern is tinted, the print
// is not. Measured on real scans this removes the background almost
// completely, where adaptive/Otsu thresholds turned it into speckle.
function inkClean(img, w, h, k = 0.62, satMax = 80) {
  const d = img.data;
  const lum = new Float32Array(w * h);
  const sat = new Uint8Array(w * h);
  for (let i = 0, p = 0; p < lum.length; i += 4, p++) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    lum[p] = 0.299 * r + 0.587 * g + 0.114 * b;
    sat[p] = Math.max(r, g, b) - Math.min(r, g, b);
  }
  const tile = Math.max(24, Math.round(Math.min(w, h) / 24));
  const tw = Math.max(1, Math.ceil(w / tile)), th = Math.max(1, Math.ceil(h / tile));
  const bg = new Float32Array(tw * th);
  const hist = new Uint32Array(256);
  for (let ty = 0; ty < th; ty++) {
    for (let tx = 0; tx < tw; tx++) {
      hist.fill(0);
      const x0 = tx * tile, y0 = ty * tile, x1 = Math.min(w, x0 + tile), y1 = Math.min(h, y0 + tile);
      let n = 0;
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { hist[lum[y * w + x] | 0]++; n++; }
      let acc = 0, v = 255;
      const target = n * 0.10;
      for (let q = 255; q >= 0; q--) { acc += hist[q]; if (acc >= target) { v = q; break; } }
      bg[ty * tw + tx] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    const fy = Math.min(th - 1, Math.max(0, y / tile - 0.5));
    const ty0 = Math.floor(fy), ty1 = Math.min(th - 1, ty0 + 1), wy = fy - ty0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(tw - 1, Math.max(0, x / tile - 0.5));
      const tx0 = Math.floor(fx), tx1 = Math.min(tw - 1, tx0 + 1), wx = fx - tx0;
      const b = (bg[ty0 * tw + tx0] * (1 - wx) + bg[ty0 * tw + tx1] * wx) * (1 - wy)
              + (bg[ty1 * tw + tx0] * (1 - wx) + bg[ty1 * tw + tx1] * wx) * wy;
      const p = y * w + x, i = p * 4;
      const ink = lum[p] < b * k && sat[p] < satMax;
      const v = ink ? 0 : 255;
      d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
    }
  }
}

// Crop a horizontal band, scale it INTO THE PIXEL BUDGET, and binarize.
function prepBand(src, topFrac, botFrac, method, rotateDeg = 0, maxPixels = MAX_OCR_PIXELS) {
  const sy = Math.floor(src.height * topFrac);
  const sh = Math.max(8, Math.floor(src.height * (botFrac - topFrac)));

  // Scale is bounded by both width and total pixels. This is what stops a
  // 3000px-tall PDF page from costing 15s per pass.
  let scale = Math.min(MAX_OCR_WIDTH / src.width, Math.sqrt(maxPixels / (src.width * sh)));
  scale = Math.max(0.2, Math.min(scale, 3));

  const w = Math.max(32, Math.round(src.width * scale));
  const h = Math.max(16, Math.round(sh * scale));

  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);

  if (rotateDeg) {
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(rotateDeg * Math.PI / 180);
    ctx.translate(-w / 2, -h / 2);
    ctx.drawImage(src, 0, sy, src.width, sh, 0, 0, w, h);
    ctx.restore();
  } else {
    ctx.drawImage(src, 0, sy, src.width, sh, 0, 0, w, h);
  }

  const img = ctx.getImageData(0, 0, w, h);
  if (method === 'ink') {
    inkClean(img, w, h);
    ctx.putImageData(img, 0, 0);
    return c;
  }
  const gray = toGray(img);
  let mask;
  if (method === 'gray') {
    // No binarisation: Tesseract thresholds internally, and on a page with a
    // fine security pattern (every Bangladeshi data page) a local threshold
    // turns the pattern into speckle that drowns the print.
    const d = img.data;
    for (let p = 0, i = 0; p < gray.length; p++, i += 4) { d[i] = d[i + 1] = d[i + 2] = gray[p]; d[i + 3] = 255; }
    ctx.putImageData(img, 0, 0);
    return c;
  }
  if (method === 'sauvola') {
    // Sauvola's local threshold uses the local standard deviation, so a
    // fine, low-contrast security pattern stays background while the
    // high-contrast print is kept. Ported from VeriDoc.
    const bin = sauvola(gray, w, h, 41, 0.34);
    mask = new Uint8Array(w * h);
    for (let i = 0; i < bin.length; i++) mask[i] = bin[i] === 0 ? 1 : 0;
  } else if (method === 'dark') {
    // Global cut for print on a pale patterned page: only truly dark pixels.
    const t = Math.min(otsuThreshold(gray), 105);
    mask = new Uint8Array(w * h);
    for (let i = 0; i < gray.length; i++) mask[i] = gray[i] < t ? 1 : 0;
  } else if (method === 'adaptive') {
    mask = adaptiveMask(gray, w, h, 0.15);
  } else {
    const t = otsuThreshold(gray);
    mask = new Uint8Array(w * h);
    for (let i = 0; i < gray.length; i++) mask[i] = gray[i] < t ? 1 : 0;
  }

  const d = img.data;
  for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
    const v = mask[p] ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

// ── Main entry: read a passport MRZ from a canvas ─────────────────────────
export async function readMRZFromCanvas(canvas, opts = {}) {
  const onStatus = opts.onStatus || (() => {});
  const started = Date.now();

  onStatus('Starting OCR engine…');
  let worker;
  try {
    worker = await getWorker(opts.onProgress);
  } catch (e) {
    throw new Error('Could not start the OCR engine: ' + e.message
      + '. Try reloading the extension at chrome://extensions.');
  }

  // Locate the MRZ first; the detected band becomes the primary attempt.
  onStatus('Locating passport code…');
  const band = findMRZBand(canvas);
  if (band) void 0

  const attempts = [];
  if (band) {
    attempts.push({ top: band.top, bot: band.bot, method: 'ink', deg: 0, label: 'detected band (MRZ model)', model: 'mrz' });
    attempts.push({ top: band.top, bot: band.bot, method: 'adaptive', deg: 0, label: 'detected band (MRZ model, adaptive)', model: 'mrz' });
    attempts.push({ top: band.top, bot: band.bot, method: 'adaptive', deg: 0, label: 'detected band' });
    attempts.push({ top: band.top, bot: band.bot, method: 'otsu', deg: 0, label: 'detected band (otsu)' });
  }
  // Fallbacks for when detection misses (heavy borders, unusual layouts).
  // A quick pass (used for orientation retries) keeps only the cheap ones.
  if (opts.quick) {
    attempts.push({ top: 0.66, bot: 1.00, method: 'adaptive', deg: 0, label: 'bottom 34%' });
    attempts.push({ top: 0.35, bot: 0.65, method: 'adaptive', deg: 0, label: 'middle 30%' });
  } else {
    attempts.push({ top: 0.76, bot: 1.00, method: 'adaptive', deg: 0, label: 'bottom 24%' });
    attempts.push({ top: 0.66, bot: 1.00, method: 'adaptive', deg: 0, label: 'bottom 34%' });
    attempts.push({ top: 0.55, bot: 1.00, method: 'adaptive', deg: 0, label: 'bottom 45%' });
    // A two-page scan may carry the data page on TOP, which puts the MRZ in
    // the middle of the image; a cropped photo may put it anywhere.
    attempts.push({ top: 0.35, bot: 0.65, method: 'adaptive', deg: 0, label: 'middle 30%' });
    attempts.push({ top: 0.20, bot: 0.55, method: 'adaptive', deg: 0, label: 'upper-middle 35%' });
    if (band) {
      attempts.push({ top: band.top, bot: band.bot, method: 'adaptive', deg: -3, label: 'detected band -3°' });
      attempts.push({ top: band.top, bot: band.bot, method: 'adaptive', deg: 3, label: 'detected band +3°' });
    }
  }

  let best = null, bestScore = -1, bestLabel = '';
  const l1all = [];   // every reading of line 1, for the name check later
  for (let i = 0; i < attempts.length; i++) {
    if (Date.now() - started > TOTAL_BUDGET) {
      console.warn('ARGES OCR: time budget exhausted, returning best so far');
      break;
    }
    const a = attempts[i];
    onStatus(`Reading passport… ${i + 1}/${attempts.length}`);
    let text = '';
    try {
      const prepped = prepBand(canvas, a.top, a.bot, a.method, a.deg);
      let w = worker;
      if (a.model === 'mrz') {
        a.done = true;
        try { w = await getMrzWorker(); } catch (e) { diag(`MRZ model unavailable: ${e.message}`); continue; }
      }
      const res = await withTimeout(w.recognize(prepped, {}, RECOG_OUT), RECOGNIZE_TIMEOUT, `OCR pass ${i + 1}`);
      text = (res && res.data && res.data.text) || '';
    } catch (e) {
      console.warn('ARGES OCR: attempt failed', a.label, e.message);
      if (/timed out/.test(e.message)) {
        // A timed-out worker is left mid-job and cannot be reused.
        await terminateOCR();
        break;
      }
      continue;
    }
    const parsed = parseMRZ(text);
    const score = mrzScore(parsed);
    diag(`MRZ attempt "${a.label}": score ${score}${parsed.ok ? '' : ' (no valid zone)'}${parsed.confident ? ' confident' : ''}${(parsed.unverified || []).length ? ' unverified=' + parsed.unverified.join(',') : ''}`);
    if (parsed.l1raw || parsed.l1) diag(`   L1 raw : ${parsed.l1raw || parsed.l1}`);
    if (parsed.l2) diag(`   L2     : ${parsed.l2}`);
    if (!parsed.l2) diag(`   text   : ${text.replace(/\s+/g, ' ').trim().slice(0, 120)}`);
    if (parsed.l1raw || parsed.l1) { const l = parsed.l1raw || parsed.l1; if (!l1all.includes(l)) l1all.push(l); }
    if (score > bestScore) { bestScore = score; best = parsed; bestLabel = a.label; best.band = { top: a.top, bot: a.bot, fromAttempt: true }; }
    // Stop only when line 2 is fully verified AND line 1 gave us a name.
    // Line 2 alone satisfies every check digit, so without the name condition
    // this exited on the first pass and never tried a variant that could read
    // the lighter first line — leaving surname and given name empty.
    if (parsed.ok && parsed.confident && parsed.surname && parsed.compositeValid) break;
  }

  // The band detector can miss on a photo; then only the coarse slices ran,
  // and only with the general model. Locate the zone inside the slice that
  // worked and read it again with the MRZ model.
  if (best && best.band && best.band.fromAttempt && !opts.quick &&
      !(best.ok && best.confident && best.surname && best.compositeValid && !(best.corrected || []).length) &&
      Date.now() - started < TOTAL_BUDGET && !/^detected band/.test(bestLabel)) {
    const rb = refineBand(canvas, best.band);
    for (const method of ['ink', 'adaptive']) {
      try {
        const w = await getMrzWorker();
        const prepped = prepBand(canvas, rb.top, rb.bot, method, 0);
        const res = await withTimeout(w.recognize(prepped, {}, RECOG_OUT), RECOGNIZE_TIMEOUT, 'MRZ refine');
        const parsed = parseMRZ((res && res.data && res.data.text) || '');
        const score = mrzScore(parsed);
        diag(`MRZ attempt "refined band (MRZ model, ${method})": score ${score}${parsed.confident ? ' confident' : ''}`);
        if (parsed.l1raw || parsed.l1) { diag(`   L1 raw : ${parsed.l1raw || parsed.l1}`); const l = parsed.l1raw || parsed.l1; if (!l1all.includes(l)) l1all.push(l); }
        if (parsed.l2) diag(`   L2     : ${parsed.l2}`);
        if (score > bestScore) { bestScore = score; best = parsed; bestLabel = `refined band (MRZ model, ${method})`; best.band = { top: rb.top, bot: rb.bot }; }
      } catch (e) { diag(`MRZ refine failed: ${e.message}`); break; }
    }
  }
  if (best) { best.attempt = bestLabel; best.score = bestScore; best.ms = Date.now() - started; best.l1all = l1all; }
  if (best) diag(`MRZ chosen: "${bestLabel}" → surname="${best.surname || ''}" given="${best.givenName || ''}" passNo=${best.passNo || ''} dob=${best.dob || ''} exp=${best.passExpire || ''} sex=${best.gender || ''}${(best.corrected || []).length ? ' corrected=' + best.corrected.join(',') : ''}`);
  else diag('MRZ: nothing usable in any attempt');
  return best;
}

// ── Printed fields ────────────────────────────────────────────────────────
// The MRZ carries only: names, passport number, nationality, date of birth,
// sex and expiry. Everything else the visa form wants — place of birth, date
// and place of issue, parents' names, national ID, address — is printed text
// only, with no checksum. So this pass is best-effort and clearly flagged.

const MONTHS = { JAN:'01', FEB:'02', MAR:'03', APR:'04', MAY:'05', JUN:'06',
                 JUL:'07', AUG:'08', SEP:'09', OCT:'10', NOV:'11', DEC:'12' };

// Bangladeshi passport issuing offices, used to recognise "Authority" values
// that OCR mangles or that appear without a usable label.
const BD_ISSUE_OFFICES = [
  'DHAKA','AGARGAON','JATRABARI','UTTARA','GAZIPUR','NARAYANGANJ','MANIKGANJ',
  'MUNSHIGANJ','NARSINGDI','KISHOREGANJ','TANGAIL','FARIDPUR','MADARIPUR',
  'GOPALGANJ','RAJBARI','SHARIATPUR','CHATTOGRAM','CHITTAGONG','COXSBAZAR',
  'CUMILLA','COMILLA','NOAKHALI','FENI','LAKSHMIPUR','BRAHMANBARIA',
  'CHANDPUR','KHAGRACHHARI','RANGAMATI','BANDARBAN','SYLHET','MOULVIBAZAR',
  'HABIGANJ','SUNAMGANJ','RAJSHAHI','BOGURA','BOGRA','PABNA','SIRAJGANJ',
  'NATORE','NAOGAON','JOYPURHAT','CHAPAINAWABGANJ','RANGPUR','DINAJPUR',
  'THAKURGAON','PANCHAGARH','NILPHAMARI','LALMONIRHAT','KURIGRAM','GAIBANDHA',
  'KHULNA','JASHORE','JESSORE','SATKHIRA','BAGERHAT','NARAIL','MAGURA',
  'JHENAIDAH','KUSHTIA','CHUADANGA','MEHERPUR','BARISAL','BARISHAL','BHOLA',
  'PATUAKHALI','PIROJPUR','JHALOKATI','BARGUNA','MYMENSINGH','JAMALPUR',
  'SHERPUR','NETROKONA','DIP'
];

// Cities where Bangladeshi missions issue passports, plus common places of
// birth abroad. Together with the districts these form the closed vocabulary a
// place value must belong to.
const BD_MISSIONS = [
  'JEDDAH','RIYADH','MAKKAH','MADINAH','DUBAI','ABU DHABI','SHARJAH','DOHA','KUWAIT',
  'MUSCAT','MANAMA','BAHRAIN','AMMAN','BEIRUT','CAIRO','TRIPOLI','KHARTOUM',
  'KUALA LUMPUR','SINGAPORE','BANGKOK','YANGON','KATHMANDU','COLOMBO','MALE',
  'ISLAMABAD','KARACHI','NEW DELHI','DELHI','KOLKATA','AGARTALA','MUMBAI','CHENNAI',
  'BEIJING','TOKYO','SEOUL','HONG KONG','LONDON','MANCHESTER','BIRMINGHAM','ROME',
  'MILAN','PARIS','BERLIN','MADRID','ATHENS','LISBON','MOSCOW','ANKARA','ISTANBUL',
  'NEW YORK','WASHINGTON','LOS ANGELES','TORONTO','OTTAWA','CANBERRA','SYDNEY',
  'PRETORIA','JOHANNESBURG','NAIROBI','BRUSSELS','STOCKHOLM','GENEVA','VIENNA'
];

const KNOWN_PLACES = new Set([...BD_ISSUE_OFFICES, ...BD_MISSIONS]);


// ── Word geometry ─────────────────────────────────────────────────────────
// A passport data page is laid out in COLUMNS. Reading it line-by-line splices
// the columns together ("BGD NARAYANGANJ" for place of birth), so values are
// instead matched by position: a value must sit in the same column as its
// label, which we know from the word bounding boxes Tesseract returns.

function wordsFromResult(data) {
  const out = [];
  const blocks = data && data.blocks;
  if (!Array.isArray(blocks)) return out;
  for (const b of blocks) {
    for (const p of (b.paragraphs || [])) {
      for (const l of (p.lines || [])) {
        for (const w of (l.words || [])) {
          const t = w && w.text && w.text.trim();
          if (t && w.bbox) out.push({ text: t, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 });
        }
      }
    }
  }
  return out;
}

function groupLines(words) {
  const sorted = words.slice().sort((a, b) => (a.y0 - b.y0) || (a.x0 - b.x0));
  const lines = [];
  for (const w of sorted) {
    const wh = Math.max(1, w.y1 - w.y0);
    let placed = false;
    for (const L of lines) {
      const overlap = Math.min(L.y1, w.y1) - Math.max(L.y0, w.y0);
      if (overlap > 0.45 * Math.min(wh, L.y1 - L.y0)) {
        L.words.push(w); L.y0 = Math.min(L.y0, w.y0); L.y1 = Math.max(L.y1, w.y1);
        placed = true; break;
      }
    }
    if (!placed) lines.push({ y0: w.y0, y1: w.y1, words: [w] });
  }
  lines.forEach(L => L.words.sort((a, b) => a.x0 - b.x0));
  return lines.sort((a, b) => a.y0 - b.y0);
}

// Locate a label, returning where it sits so the value can be column-matched.
// Walk left from the matched word while gaps stay small. A wide gap means a
// column boundary, so this yields the left edge of the label GROUP — including
// a bilingual prefix like "জন্মস্থান/" that the value is aligned with.
function columnLeftEdge(ws, idx) {
  let g = idx;
  while (g > 0) {
    const gap = ws[g].x0 - ws[g - 1].x1;
    const h = Math.max(1, ws[g].y1 - ws[g].y0);
    if (gap > h * 1.2) break;
    g--;
  }
  return ws[g].x0;
}

function findLabel(lines, patterns) {
  for (let li = 0; li < lines.length; li++) {
    const ws = lines[li].words;
    for (let i = 0; i < ws.length; i++) {
      for (let j = i; j < Math.min(ws.length, i + 5); j++) {
        const rest = ws.slice(i + 1, j + 1).map(w => w.text).join(' ');
        const first = ws[i].text;
        // Variants of the FIRST word only: bilingual labels arrive as
        // "<bangla>/Place", and leading punctuation is common OCR noise.
        const firstVariants = [first];
        const slash = first.lastIndexOf('/');
        if (slash >= 0 && slash < first.length - 1) firstVariants.push(first.slice(slash + 1));
        const stripped = first.replace(/^[^A-Za-z0-9]+/, '');
        if (stripped && stripped !== first) firstVariants.push(stripped);

        for (const fv of firstVariants) {
          const phrase = rest ? fv + ' ' + rest : fv;
          for (const p of patterns) {
            const m = phrase.match(p);
            if (m) {
              // A text run often carries the label and its value together.
              const inlineRest = phrase.slice(m.index + m[0].length)
                .replace(/^[:\-–—.\s|\/]+/, '').trim();
              return { lineIdx: li, x0: columnLeftEdge(ws, i), tail: ws.slice(j + 1), inlineRest };
            }
          }
        }
      }
    }
  }
  return null;
}

function valueForLabel(lines, hit, pageW, spanFrac = 0.45) {
  if (hit.inlineRest && hit.inlineRest.length >= 2) return hit.inlineRest;
  // The anchor is the label group's true left edge, so only a small slack is
  // needed for ragged alignment. A wide window here is what previously pulled
  // in the neighbouring column's text.
  const tol = pageW * 0.03;
  const span = pageW * spanFrac; // a data-page column is never wider than 45%
  const inColumn = (w) => w.x0 >= hit.x0 - tol && w.x0 <= hit.x0 + span;
  // Value on the same line, to the right of the label.
  let v = trimAtCaption(hit.tail.filter(inColumn).map(w => w.text)).join(' ').trim();
  if (v.length >= 2) return v;
  // Otherwise the line(s) directly beneath, same column only — and only while
  // they remain vertically close, so a distant row cannot be mistaken for the
  // value of this label.
  const src = lines[hit.lineIdx];
  const lineH = Math.max(1, src.y1 - src.y0);
  for (let k = hit.lineIdx + 1; k < Math.min(lines.length, hit.lineIdx + 4); k++) {
    if (lines[k].y0 - src.y1 > lineH * 2.5) break;
    const cand = trimAtCaption(lines[k].words.filter(inColumn).map(w => w.text)).join(' ').trim();
    if (cand.length >= 2) return cand;
  }
  // A few layouts caption the value from underneath, so look up one line too.
  if (hit.lineIdx > 0) {
    const above = lines[hit.lineIdx - 1].words.filter(inColumn).map(w => w.text).join(' ').trim();
    if (above.length >= 2) return above;
  }
  return '';
}

// Reduce an authority value like "DIP/DHAKA" to the office name the visa form
// expects, and rescue a mangled one by matching a known office.
function normaliseIssuePlace(v) {
  if (!v) return '';
  const up = v.toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const office of BD_ISSUE_OFFICES) {
    if (office !== 'DIP' && new RegExp('\\b' + office + '\\b').test(up)) return office;
  }
  const stripped = up.replace(/\bDIP\b/g, '').trim();
  return stripped.length >= 2 && stripped.length <= 30 ? stripped : '';
}


// Place names come from a known, closed vocabulary (Bangladeshi districts and
// passport offices), so a near-miss like "NARAYANGAN" can be snapped back to
// "NARAYANGANJ" — the same principle as using the MRZ check digits, applied to
// a field that has none. Only an unambiguous best match is accepted.
function editDistance(a, b) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 3) return 99;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

function snapToKnownPlace(value) {
  if (!value) return '';
  const v = value.toUpperCase().trim();
  if (KNOWN_PLACES.has(v)) return v;
  // OCR often leaves noise around the real word ("aw .. GOPALGANJ").
  const contained = firstKnownPlace(v);
  if (contained) return contained;
  const limit = v.length >= 8 ? 2 : v.length >= 5 ? 1 : 0;
  if (!limit) return value;
  let best = null, bestD = 99, ties = 0;
  for (const office of KNOWN_PLACES) {
    if (office === 'DIP') continue;
    const d = editDistance(v, office);
    if (d < bestD) { bestD = d; best = office; ties = 1; }
    else if (d === bestD) ties++;
  }
  if (best && bestD <= limit && ties === 1) {
    if (best !== v) void 0
    return best;
  }
  return value;
}


// Text of the lines around any line matching `re`. Scoping a fallback to its
// own label's neighbourhood is what stops one field stealing another's value.
function lineText(L) {
  return (L.words || []).map(w => w.text).join(' ');
}

function linesNear(lines, re, radius = 1) {
  if (!Array.isArray(lines)) return '';
  const picked = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (!re.test(lineText(lines[i]))) continue;
    for (let k = Math.max(0, i - radius); k <= Math.min(lines.length - 1, i + radius); k++) picked.add(k);
  }
  return [...picked].sort((a, b) => a - b).map(i => lineText(lines[i])).join('\n');
}

// A district near a label, taking the label's row before its neighbours and
// snapping a token one edit away from a district ("NARAYANGAN"). Tokens that
// follow "DIP/" are the issuing authority and are never a birthplace.
function placeNearLabel(lines, re) {
  if (!Array.isArray(lines)) return '';
  for (let i = 0; i < lines.length; i++) {
    if (!re.test(lineText(lines[i]))) continue;
    for (const k of [i, i + 1, i - 1]) {
      if (k < 0 || k >= lines.length) continue;
      const txt = lineText(lines[k]).toUpperCase().replace(/D[I1L]P\s*[\/\\]?\s*[A-Z]+/g, ' ');
      for (const tok of txt.split(/[^A-Z]+/).filter(t => t.length >= 4)) {
        const sn = snapToKnownPlace(tok);
        if (KNOWN_PLACES.has(sn)) return sn;
      }
    }
  }
  return '';
}

// The first known Bangladeshi district/office named in a piece of text.
function firstKnownPlace(text, exclude) {
  const up = String(text || '').toUpperCase();
  let best = '', bestAt = Infinity;
  for (const office of KNOWN_PLACES) {
    if (office === 'DIP' || (exclude && office === exclude)) continue;
    // Right boundary only: the authority is frequently glued to neighbouring
    // characters ("DIP/DHAKA" read as "OFIDHAKA").
    const m = up.match(new RegExp(office + '(?![A-Z])'));
    if (m && m.index < bestAt) { bestAt = m.index; best = office; }
  }
  return best;
}


// On a poor scan a label can match the wrong row, so a value must also LOOK
// like what the field can hold. Anything unrecognisable is dropped: an empty
// box the user fills in is far better than junk they have to notice and delete.

// Words that mean we are looking at an address, not a person or a place name.
const ADDRESS_WORDS = /\b(ROAD|RD|WARD|HOUSE|HOLDING|VILLAGE|BLOCK|SECTOR|LANE|STREET|AVENUE|SADAR|POST|P\.?O|THANA|UPAZILA|DISTRICT|FLAT|FLOOR|APT)\b/i;

// Convenience wrapper: blank out anything that is only label vocabulary.
function rejectLabels(v) { return looksLikeLabel(v) ? '' : v; }

// Place names are a CLOSED vocabulary — Bangladeshi districts plus the cities
// where its missions issue passports. Anything outside it is OCR noise, so it
// is dropped. That is what rejects "EART", "NX", ". H- AR" and
// "CRARCARERORS DATE"; a blank the user fills in beats a wrong value they must
// notice and delete.
function plausiblePlace(v) {
  if (looksLikeLabel(v)) return '';
  const t = String(v || '').replace(/[^A-Za-z ]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
  if (!t) return '';
  if (KNOWN_PLACES.has(t)) return t;
  if (ADDRESS_WORDS.test(t)) return '';
  // Perhaps a known place is sitting inside surrounding OCR noise.
  const inner = firstKnownPlace(t);
  return inner || '';
}

function plausiblePersonName(v) {
  if (looksLikeLabel(v)) return '';
  const t = String(v || '').replace(/\s+/g, ' ').trim().toUpperCase();
  if (!t) return '';
  if (!/^[A-Z][A-Z .'-]*$/.test(t)) return '';         // digits or symbols: not a name
  if (ADDRESS_WORDS.test(t)) return '';                // an address line, not a name
  const words = t.split(' ').filter(Boolean);
  if (words.length < 2 || words.length > 5) return '';
  if (words.some(w => w.length < 2)) return '';
  if (t.length < 5 || t.length > 50) return '';
  if (BD_ISSUE_OFFICES.includes(words[words.length - 1])) return '';  // a place, not a person
  return t;
}

// Common tokens of Bangladeshi names. On a low-resolution scan OCR produces
// "HOGSAIN", "AX TER", "MO SABBIR": one character off a word that appears on
// a large share of all passports. A token within one edit of a lexicon word
// (two for long words) is snapped to it; anything else is left exactly as
// read, because an unusual name must never be "corrected" into a common one.
const BD_NAME_LEXICON = new Set([
  'MD','MOHAMMAD','MOHAMMED','MUHAMMAD','MOHD','ABDUL','ABDULLAH','ABDUR','ABUL','ABU',
  'HOSSAIN','HOSSEN','HUSSAIN','HOSAIN','RAHMAN','RAHIM','ISLAM','AHMED','AHMAD','AHAMED',
  'AKTER','AKTHER','AKHTER','BEGUM','KHATUN','KHATOON','SULTANA','JAHAN','PARVIN','PARVEEN',
  'NAHAR','BANU','BIBI','RANI','KHANAM','AKTAR','UDDIN','UDDEN','ALAM','HAQUE','HOQUE','HAQ',
  'HUQ','KARIM','KABIR','KHAN','MIA','MIAH','MIYA','SHEIKH','SHAIKH','SK','CHOWDHURY',
  'CHOUDHURY','TALUKDER','SARKER','SARKAR','SIKDER','SHIKDER','HOWLADER','MOLLAH','MOLLA',
  'MONDAL','MANDAL','BISWAS','DAS','ROY','SAHA','GHOSH','PAUL','DEBNATH','BARUA','SEN','DEY',
  'CHAKMA','MARMA','ALI','HASAN','HASSAN','HOSEN','JAMAL','KAMAL','NURUL','NUR','NOOR',
  'SHAH','SAYED','SYED','SIDDIQUE','SIDDIQUI','SIDDIK','MAHMUD','MAHMOOD','MASUD','MASUM',
  'RASHID','RASHED','RUBEL','SOHEL','SUMON','SUMAN','SHAMIM','SHAHIN','SHAHIDUL','SHAHID',
  'SAIFUL','SAIF','RAFIQUL','RAFIQ','RAFIK','ANWAR','ANOWAR','ANISUR','ANIS','AMINUL','AMIN',
  'AZIZ','AZIZUL','AZAD','AZAM','AZIM','AZMIR','BABUL','BABU','BADAL','BADSHA','BASHAR',
  'BELAL','BILLAL','BILAL','DELOWAR','DELWAR','ENAMUL','EMDAD','FARUK','FARUQUE','FARUQ',
  'FARIDA','FARHANA','FATEMA','FATIMA','FERDOUS','FIROZ','FIROJ','GOLAM','GHULAM','HABIB',
  'HABIBUR','HAFIZ','HAFIZUR','HANIF','HARUN','HELAL','HEL','IBRAHIM','IDRIS','IMRAN',
  'IQBAL','ISMAIL','JAHANGIR','JAHID','JAKIR','JALAL','JAMIL','JASHIM','JASIM','JEWEL',
  'JOSNA','JOSHNA','JUEL','KAWSAR','KAUSAR','KAMRUL','KAMRUN','KAMRUNNAHAR','KHALEDA',
  'KHALEQUE','KHALIL','KHOKON','LATIF','LAILA','LUTFOR','LUTFUR','MAHBUB','MAHBUBUR',
  'MAJID','MALEK','MANIK','MANNAN','MARUF','MASUDA','MATIN','MATIUR','MIZAN','MIZANUR',
  'MOKLES','MOKSED','MOMIN','MOMOTAZ','MONIR','MONIRA','MONIRUL','MONIRUZZAMAN','MORSHED',
  'MOSHARRAF','MOSTAFA','MOSTAFIZUR','MOTALEB','MUKUL','MUNNA','MUSA','NAJMUL','NAZMUL',
  'NASIR','NASRIN','NAYEEM','NAIM','NAZRUL','NAZMA','NILUFA','NIZAM','NOMAN','OSMAN',
  'PARUL','RABEYA','RABIUL','RAFIQUE','RAJIB','RAKIB','RAKIBUL','RANA','RASEL','RASHEDA',
  'RATAN','RAZZAK','REZAUL','REZA','RIPON','RIAZ','ROKEYA','ROKSANA','RUHUL','RUMA','RUNA',
  'SABBIR','SABINA','SADEK','SADIQ','SAIDUL','SAJIB','SAJJAD','SALAM','SALAUDDIN','SALEH',
  'SALMA','SAMAD','SAMSUL','SHAMSUL','SHAMSUN','SANJANA','SANJIDA','SATTAR','SELIM','SELINA',
  'SHAFIQ','SHAFIQUL','SHAHADAT','SHAHANA','SHAHIDA','SHAHJAHAN','SHAHNAZ','SHAHRIAR',
  'SHAKIL','SHAMSUDDIN','SHARIF','SHARMIN','SHEFALI','SHILPI','SHIRIN','SHOHEL','SIRAJ',
  'SIRAJUL','SOHAG','SUFIA','SUMAIYA','SUMI','TAHMINA','TAJUL','TANIA','TANVIR','TARIQ',
  'TARIQUL','TASLIMA','TITU','TOFAZZAL','TUHIN','ZAHIR','ZAHIRUL','ZAKIR','ZAMAN','ZANNAT',
  'JANNAT','JANNATUL','ZIA','ZIAUR','ZILLUR','EITTY','ITY','HAWLADER','MAHMUDA','KUDDUS','OHIDUZZAMAN','MASUMA','HELA','HELAL','RUPA','RUBI','RUBINA','SHANTA','SHILA','SUMAYA','SUMAIA','NUSRAT','TANIA','TANJILA','MITU','MOUSUMI','ROKSANA','SALEHA','HALIMA','HASINA','HAMIDA','JAHANARA','KOHINOOR','LUTFA','MAJEDA','MALEKA','MANJURA','MARIUM','MARIAM','MORIUM','NAJMA','NARGIS','NASIMA','RAHIMA','RAZIA','RESHMA','RUKHSANA','SABIHA','SAHERA','SAKINA','SAMSUN','SHAHIDA','SHAMSUNNAHAR','TAHERA','WAHIDA','ZOHRA','ZAKIA','FAHIMA','FAHMIDA','NADIA','NAZIA','SHARMILA','SHIRINA'
]);

// Remove a damaged leading label ("Neme", "Nane", "Mame:") and stray marks
// from the front of a value line, leaving the name itself.
function stripLeadingLabel(text) {
  const toks = String(text || '').split(/\s+/).filter(Boolean);
  while (toks.length) {
    const t = toks[0].toUpperCase().replace(/[^A-Z]/g, '');
    if (!t) { toks.shift(); continue; }                                  // punctuation / digits
    if (t.length <= 5 && editDistanceFull(t, 'NAME') <= 1) { toks.shift(); continue; }
    break;
  }
  return toks.join(' ');
}

// Letter pairs Tesseract mixes up on small print (read -> intended).
const OCR_CONFUSABLE = new Set([
  'IL','LI','IT','TI','I1','1I','O0','0O','OD','DO','OQ','QO','OC','CO','OG','GO','S5','5S','SG','GS',
  'SB','BS','EF','FE','EB','BE','HN','NH','HM','MH','HK','KH','A4','4A','B8','8B','BR','RB','BD','DB',
  'CG','GC','CE','EC','TF','FT','TL','LT','UV','VU','UY','YU','KX','XK','Z2','2Z','PR','RP','PF','FP',
  'WV','VW','NM','MN','RK','KR','YV','VY','YT','TY','G6','6G','ZZ','JI','IJ','JL','LJ','MW','WM','AR','RA','EL','LE'
]);

// Snap a single token to the lexicon when it is unambiguously one edit away.
function snapNameToken(tok) {
  if (BD_NAME_LEXICON.has(tok)) return tok;
  if (tok.length < 4) return tok;
  const limit = tok.length >= 8 ? 2 : 1;
  let best = null, bestD = 99, ties = 0;
  for (const w of BD_NAME_LEXICON) {
    // Same length only: OCR confuses letters, it rarely adds or drops one,
    // and "MAHMUDA" must never be shortened to "MAHMUD" (nor HAWLADER moved
    // to HOWLADER by an edit that merely swaps a real spelling for another).
    if (w.length !== tok.length) continue;
    // …and the differing letters must be ones OCR actually confuses. RASHIDA
    // and RASHEDA are both real names one letter apart; I and E are not an
    // OCR confusion, so that pair is never snapped either way.
    let d = 0;
    for (let i = 0; i < w.length && d <= limit; i++) {
      if (w[i] === tok[i]) continue;
      if (!OCR_CONFUSABLE.has(tok[i] + w[i])) { d = 99; break; }
      d++;
    }
    if (d < bestD) { bestD = d; best = w; ties = 1; }
    else if (d === bestD) ties++;
  }
  return (best && bestD <= limit && ties === 1) ? best : tok;
}

// Snap every token of a name; also re-join a word OCR split in two
// ("AX TER" -> "AKTER") when the joined form is a lexicon word.
export function snapNameToLexicon(name) {
  const toks = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!toks.length) return '';
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (i + 1 < toks.length && (t.length <= 3 || toks[i + 1].length <= 3)) {
      const joined = t + toks[i + 1];
      const snapped = snapNameToken(joined);
      if (BD_NAME_LEXICON.has(snapped) && !BD_NAME_LEXICON.has(t) && !BD_NAME_LEXICON.has(toks[i + 1])) {
        out.push(snapped); i++; continue;
      }
    }
    out.push(snapNameToken(t));
  }
  // "MO" is not a name; it is how "MD" reads when the D loses its stem. The
  // same goes for the other honorific prefixes that open most Bangladeshi
  // names: a first word one slip away from one of them IS that prefix.
  if (out.length > 1) {
    const PREFIX = { MD: ['MO', 'MB', 'MAD', 'MG', 'ND', 'M0', 'MDD', 'HD', 'MP'], MST: ['MSI', 'MSF', 'NST', 'MSL'],
                     SYED: ['SYFE', 'SYFD', 'SYFP', 'SVED', 'SYEO', 'SYFO', 'SYEP', 'SYFPD', 'SYEB'] };
    for (const [canon, variants] of Object.entries(PREFIX)) if (variants.includes(out[0])) { out[0] = canon; break; }
  }
  return out.join(' ');
}

// How many of a name's tokens are known words — a cheap "does this read like
// a real Bangladeshi name" signal for choosing between two readings.
function lexiconHits(name) {
  return String(name || '').split(/\s+/).filter(t => BD_NAME_LEXICON.has(t)).length;
}

// How clean does a name look? Used to choose between the printed reading and
// the MRZ reading, neither of which carries a checksum.
function nameQuality(n) {
  const t = String(n || '').trim();
  if (!t) return -1;
  let s = 10;
  if (!/^[A-Z][A-Z .'-]*$/.test(t)) s -= 5;
  const toks = t.split(/\s+/).filter(Boolean);
  for (const tok of toks) {
    if (tok.length <= 2) s -= 2;                                   // stray fragment
    if (/(.)\1\1/.test(tok)) s -= 3;                               // "KKK"
    if ([...tok].every(c => 'KXCELRMWVS'.includes(c))) s -= 3;     // misread filler
    // Three consonants in a row is rare in real names but typical of OCR noise
    // ("WRSITIETS", "STS"). Y is treated as a vowel.
    if (/[^AEIOUY]{3}/.test(tok)) s -= 4;
  }
  if (toks.length > 5) s -= 2;
  if (t.length < 2 || t.length > 40) s -= 3;
  s += Math.min(3, lexiconHits(t));                                 // reads like a real name
  return s;
}

// Structural test for a usable name. This is what stops values such as
// "WRIVET G-M RA NAYEEM NATIONAL ATA . OO" — noise from the neighbouring
// column plus the next caption — from ever reaching the form.
export function strictNameOk(v) {
  const t = String(v || '').trim();
  if (!t || t.length > 40) return false;
  const toks = t.split(/\s+/).filter(Boolean);
  if (!toks.length || toks.length > 4) return false;
  let hasReal = false;
  for (const tok of toks) {
    if (!/^[A-Z][A-Z.'-]*$/.test(tok)) return false;
    if (tok.length > 20) return false;
    if (LABEL_VOCAB.has(tok) || STOP_WORDS.has(tok)) return false;
    if (tok.length >= 3) hasReal = true;
  }
  // A trailing place name means we bled into the issuing-authority column.
  if (toks.length > 1 && KNOWN_PLACES.has(toks[toks.length - 1])) return false;
  for (const tok of toks) {
  }
  return hasReal;
}

// Prefer the printed name when it is at least as clean as the MRZ one. The MRZ
// name is unverifiable (no check digit covers line 1) and is where the chevron
// filler damage happens, while the printed name is larger, cleaner type.
// Full Levenshtein, no early-out. `editDistance` above returns 99 when the
// lengths differ by more than 3 — right for label matching, wrong for names,
// where a filler run misread as "X K" legitimately adds several characters.
function editDistanceFull(a, b) {
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

// Drop the short filler-lookalike fragments ("X", "K", "SS") an MRZ name
// picks up when `<` is misread, so the comparison is between the real words.
function coreNameTokens(n) {
  return n.split(/\s+/).filter(Boolean)
    .filter(t => !(t.length <= 2 && [...t].every(c => 'KXCELRMWVS'.includes(c))));
}

function sameNameIsh(a, b) {
  const ta = coreNameTokens(a), tb = coreNameTokens(b);
  if (ta.some(t => t.length >= 3 && tb.includes(t))) return true;   // shares a word
  const x = ta.join(''), y = tb.join('');
  const d = editDistanceFull(x, y);
  return d / Math.max(x.length, y.length, 1) <= 0.4;                // a near miss
}

export function pickBestName(mrzName, printedName, kind = 'givenName') {
  const m = String(mrzName || '').trim();
  let p = String(printedName || '').trim();
  if (p && !strictNameOk(p)) p = '';      // malformed printed reading: discard
  if (!p) return m;
  // With nothing from the MRZ (a holder with no given name reads as an empty
  // field), a printed value stands alone and must look like a real name —
  // the Bangla caption under an empty "Given Name" box OCRs as "BTPSWS".
  if (!m) return nameQuality(p) >= 8 ? p : '';
  if (m.replace(/\s+/g, '') === p.replace(/\s+/g, '')) return m;
  // The MRZ surname sits before the "<<" separator and is rarely damaged by
  // filler misreads, whereas a printed "Name" label can be the reverse page's
  // FULL name. So the printed surname may fix characters, never add words:
  // "EITTY" must not become "SUMAIYA AKTER EITTY".
  // …and the same holds for given names: a printed reading with MORE words
  // than the MRZ is the reverse page's full name, not a cleaner given name.
  {
    const mt = coreNameTokens(m), pt = coreNameTokens(p);
    if (pt.length > mt.length) return m;
  }
  // Both readings are well-formed but name a different person: the printed
  // label matched the wrong row. The MRZ is positionally anchored, so it wins.
  if (!sameNameIsh(m, p)) return m;
  return nameQuality(p) >= nameQuality(m) ? p : m;
}


// On a poor scan OCR damages the LABEL as well as the value: "Father's Name"
// arrives as "Father's Neme", "Given Name" as "Gren Name", "Surname" as
// "Surnatie". Exact patterns cannot match those, so each label also has a
// canonical spelling matched by edit distance as a second pass.
const LABEL_CANON = {
  surname:     ['SURNAME', 'FAMILY NAME'],
  givenName:   ['GIVEN NAME', 'GIVEN NAMES'],
  fthrname:    ['FATHERS NAME', 'FATHER NAME'],
  mother_name: ['MOTHERS NAME', 'MOTHER NAME'],
  spouse_name: ['SPOUSES NAME', 'SPOUSE NAME'],
  pobTown:     ['PLACE OF BIRTH'],
  passPlace:   ['PLACE OF ISSUE', 'ISSUING AUTHORITY'],
  passDate:    ['DATE OF ISSUE'],
  pincode:     ['POSTAL CODE', 'POST CODE'],
  pres_add1:   ['PERMANENT ADDRESS', 'PRESENT ADDRESS']
};

// Labels can be near-anagrams: a damaged "Father's Neme" is 3 edits from
// "MOTHERS NAME" and would otherwise be claimed as the mother's field. So a
// fuzzy hit only counts if the requested label is the BEST match across every
// label we know — the phrase is assigned to whichever field it resembles most.
function bestCanonMatch(norm) {
  let bestKey = null, bestDist = Infinity;
  for (const [key, list] of Object.entries(LABEL_CANON)) {
    for (const canon of list) {
      if (Math.abs(norm.length - canon.length) > 3) continue;
      const d = editDistance(norm, canon);
      if (d < bestDist) { bestDist = d; bestKey = key; }
    }
  }
  return { bestKey, bestDist };
}

function findLabelFuzzy(lines, canonicals, key) {
  if (!canonicals || !canonicals.length) return null;
  for (let li = 0; li < lines.length; li++) {
    const ws = lines[li].words;
    for (let i = 0; i < ws.length; i++) {
      for (let j = i; j < Math.min(ws.length, i + 5); j++) {
        const norm = ws.slice(i, j + 1).map(w => w.text).join(' ')
          .replace(/[^A-Za-z ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
        if (norm.length < 4) continue;
        const { bestKey, bestDist } = bestCanonMatch(norm);
        if (bestKey !== key) continue;                 // it belongs to another field
        const limit = Math.min(3, Math.max(1, Math.round(norm.length / 4)));
        if (bestDist <= limit) {
          return { lineIdx: li, x0: columnLeftEdge(ws, i), tail: ws.slice(j + 1), inlineRest: '' };
        }
      }
    }
  }
  return null;
}


// Vocabulary that only ever appears as a caption on a passport. If every word
// of a candidate value comes from here, we picked up a neighbouring column's
// LABEL rather than a value, and must discard it.
const LABEL_VOCAB = new Set(['AUTHORITY','ISSUING','ISSUE','ISSUED','SURNAME','GIVEN','NAME','NAMES',
  'PLACE','BIRTH','DATE','EXPIRY','NATIONALITY','SEX','GENDER','TYPE','COUNTRY','CODE','PASSPORT',
  'NUMBER','PERSONAL','PREVIOUS','HOLDER','SIGNATURE','ADDRESS','FATHER','FATHERS','MOTHER','MOTHERS',
  'SPOUSE','SPOUSES','EMERGENCY','CONTACT','CONTECT','RELATIONSHIP','TELEPHONE','PHONE','POSTAL','ZIP',
  'LEGAL','GUARDIAN','GUARDIANS','OF','NO','REPUBLIC','PEOPLES','BANGLADESH','PERSONAL.','DATA']);

// Captions that never occur inside a value, so they mark where one ends.
// Deliberately excludes NAME / NO / OF / DATE, which do appear inside values
// (for example "WARD NO 8" in an address).
const STOP_WORDS = new Set(['NATIONALITY','NATIONAL','SEX','GENDER','EXPIRY','ISSUE','ISSUING',
  'AUTHORITY','SURNAME','BIRTH','PASSPORT','PERSONAL','PREVIOUS','HOLDER','SIGNATURE','TYPE',
  'COUNTRY','CODE','EMERGENCY','RELATIONSHIP','TELEPHONE','GUARDIAN','GUARDIANS']);

function trimAtCaption(words) {
  const out = [];
  for (const w of words) {
    const bare = String(w).toUpperCase().replace(/[^A-Z]/g, '');
    if (bare && STOP_WORDS.has(bare)) break;
    out.push(w);
  }
  return out;
}

function looksLikeLabel(v) {
  const words = String(v || '').toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  return words.every(w => LABEL_VOCAB.has(w));
}

function normLine(l) {
  return l.replace(/\s+/g, ' ').trim();
}

function parseLooseDate(s) {
  if (!s) return '';
  let m = s.match(/(\d{1,2})\s*[\/\-. ]\s*([A-Za-z]{3})[A-Za-z]*\s*[\/\-. ]?\s*(\d{4})/);
  if (m) {
    const mo = MONTHS[m[2].toUpperCase()];
    const dd = +m[1];
    // Validate the day here too. Without this a misread "88 DEC 2005" was
    // accepted and became a bogus date of issue.
    if (mo && dd >= 1 && dd <= 31) return `${m[1].padStart(2,'0')}/${mo}/${m[3]}`;
  }
  m = s.match(/(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{4})/);
  if (m) {
    const dd = +m[1], mm = +m[2];
    if (dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12) {
      return `${m[1].padStart(2,'0')}/${m[2].padStart(2,'0')}/${m[3]}`;
    }
  }
  return '';
}

// Every date on the page, in reading order.
function allDates(text) {
  const out = [];
  const re = /(\d{1,2})\s*[\/\-. ]\s*([A-Za-z]{3}[A-Za-z]*|\d{1,2})\s*[\/\-. ]?\s*(\d{4})/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const d = parseLooseDate(m[0]);
    if (d) out.push({ date: d, index: m.index });
  }
  return out;
}

function toDateObj(d) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d || '');
  return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null;
}

// Find a labelled value: same line after the label, else the following line.

// `hints` supplies the checksum-verified MRZ dates, which let us identify the
// issue date by elimination even when its label is unreadable.
// Label patterns are written to survive OCR dropping the apostrophe, so
// "Father's Name", "Fathers Name" and "Father s Name" all match.
const LABELS = {
  passNo: [/^PASSPORT\s*N(O|UMBER)/i, /^PASSPORT\s*NO\b/i, /^DOCUMENT\s*N(O|UMBER)/i],
  // 'I' is routinely read as '1' or 'l', so spell those variants out.
  pobTown: [/^PLACE\s*OF\s*B[I1L]RTH/i, /^B[I1L]RTH\s*PLACE/i,
            /^TOWN\s*\/?\s*C[I1L]TY\s*OF\s*B[I1L]RTH/i, /^LIEU\s*DE\s*NAISSANCE/i,
            /^PLACE\s*OF\s*B/i],
  passPlace: [/^PLACE\s*OF\s*[I1L]SSUE/i, /^[I1L]SSU[I1L]NG\s*AUTHOR[I1L]TY/i,
              /^AUTHOR[I1L]TY/i, /^AUTOR[I1L]TE/i, /^[I1L]SSU[I1L]NG\s*OFF[I1L]CE/i, /^[I1L]SSU[I1L]NG/i,
              /^[I1L]SSUED\s*AT/i, /^OFF[I1L]CE\s*OF\s*[I1L]SSUE/i, /^PASSPORT\s*OFF[I1L]CE/i],
  passDate: [/^DATE\s*OF\s*[I1L]SSUE/i, /^[I1L]SSUE\s*DATE/i, /^DATE\s*D.?\s*EM[I1L]SS[I1L]ON/i,
             /^[I1L]SSUED\s*ON/i, /^DATE\s*[I1L]SSUED/i],
  surname: [/^SURNAME/i, /^FAM[I1L]LY\s*NAME/i],
  givenName: [/^G[I1L]VEN\s*NAMES?/i, /^F[I1L]RST\s*NAMES?/i],
  pincode: [/^POSTAL\s*CODE/i, /^POST\s*CODE/i, /^Z[I1L]P\s*CODE/i, /^Z[I1L]P/i, /^P[I1L]N\s*CODE/i],
  fthrname: [/^FATHER\s*'?\s*S?\s*NAME/i, /^NAME\s*OF\s*FATHER/i],
  mother_name: [/^MOTHER\s*'?\s*S?\s*NAME/i, /^NAME\s*OF\s*MOTHER/i],
  spouse_name: [/^SPOUSE\s*'?\s*S?\s*NAME/i, /^NAME\s*OF\s*SPOUSE/i],
  citizenId: [/^PERSONAL\s*NO/i, /^NATIONAL\s*ID/i, /^NID/i, /^CITIZENSHIP\s*NO/i],
  pres_add1: [/^PERMANENT\s*ADDRESS/i, /^PRESENT\s*ADDRESS/i, /^ADDRESS$/i]
};

const cleanName = (v) => v
  .replace(/[^A-Za-z .\-]/g, ' ')
  .replace(/\b([A-Za-z])-([A-Za-z])\b/g, '$1 $2')   // "G-M" is the initials "G M"
  .replace(/\s+/g, ' ').trim().toUpperCase();
const cleanPlace = (v) => v.replace(/[^A-Za-z .\-]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
const cleanAddr = (v) => v.replace(/\s+/g, ' ').trim().toUpperCase();

// `lines` may carry word geometry (preferred) or be plain text lines.
export function extractPrintedFields({ lines, pageW, text, hints = {} }) {
  const joined = String(text || '');
  const out = { passDate:'', passPlace:'', pobTown:'', fthrname:'', mother_name:'',
                spouse_name:'', citizenId:'', pres_add1:'', pincode:'', mobile:'',
                surname:'', givenName:'', passNo:'', notes:[] };

  const geo = Array.isArray(lines) && lines.length && lines[0].words;
  const locate = (key) => (geo
    ? (findLabel(lines, LABELS[key]) || findLabelFuzzy(lines, LABEL_CANON[key], key))
    : null);

  const grab = (key) => {
    const hit = locate(key);
    return hit ? valueForLabel(lines, hit, pageW || 1000) : '';
  };

  // Addresses wrap. Collect continuation lines that sit in the same column and
  // do not themselves look like the next label.
  const grabMulti = (key, extra) => {
    const hit = locate(key);
    if (!hit) return '';
    // An address runs across the whole reverse page, and the postcode sits at
    // its far right ("DAULATPUR - 1860,"); the normal column window cut it off.
    const parts = [valueForLabel(lines, hit, pageW || 1000, 0.85)];
    if (!parts[0]) return '';
    const tol = (pageW || 1000) * 0.04, span = (pageW || 1000) * 0.85;
    const allLabels = Object.values(LABELS).flat();
    for (let k = hit.lineIdx + 1; k < Math.min(lines.length, hit.lineIdx + 1 + extra + 1); k++) {
      const txt = lines[k].words
        .filter(w => w.x0 >= hit.x0 - tol && w.x0 <= hit.x0 + span)
        .map(w => w.text).join(' ').trim();
      if (!txt || txt.length < 3) continue;
      if (allLabels.some(p => p.test(txt))) break;      // next field started
      // Bangladeshi passports follow the address with the emergency-contact
      // block; without this the address swallowed it.
      if (/EMERGENC|CONTACT|CONTECT|RELATIONSH|TELEPHON|PHONE|\bNAME\b/i.test(txt)) break;
      // With its label lost, the emergency contact's name is a bare line of
      // 2-4 words with no digit or comma — an address line is never that.
      if (!/[\d,]/.test(txt) && txt.split(' ').length >= 2 && plausiblePersonName(cleanName(txt))) break;
      if (parts.includes(txt)) continue;
      if (parts.join(' ').includes(txt)) continue;
      parts.push(txt);
    }
    // The printed address carries its own commas and wraps mid-phrase
    // ("GOPALGANJ / SADAR - 8100"), so a wrapped line joins with a space.
    return parts.filter(Boolean).join(' ');
  };

  out.surname     = rejectLabels(cleanName(grab('surname')).slice(0, 40));
  { const pn = (grab('passNo') || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); out.passNo = /^[A-Z]{1,2}\d{7,8}$/.test(pn) ? pn : ''; }
  out.givenName   = rejectLabels(cleanName(grab('givenName')).slice(0, 60));
  out.pobTown     = plausiblePlace(snapToKnownPlace(cleanPlace(grab('pobTown')).slice(0, 40)));
  out.passPlace   = plausiblePlace(snapToKnownPlace(normaliseIssuePlace(grab('passPlace'))));
  out.passDate    = parseLooseDate(grab('passDate'));
  out.fthrname    = plausiblePersonName(cleanName(grab('fthrname')).slice(0, 50));
  out.mother_name = plausiblePersonName(cleanName(grab('mother_name')).slice(0, 50));
  out.spouse_name = plausiblePersonName(cleanName(grab('spouse_name')).slice(0, 50));
  out.pres_add1   = cleanAddr(grabMulti('pres_add1', 2)).slice(0, 160);

  // Fallbacks are scoped to the neighbourhood of their own label. Searching
  // the whole page is what previously filed the BIRTH district as the place of
  // issue whenever the "Place of birth" label failed to match.
  if (!out.pobTown) {
    // Nearest first: the label's own row, then the row below, then above —
    // and never a district that follows "DIP/", which is the issuing office.
    const office = placeNearLabel(lines, /PLACE\s*OF\s*B|B[I1L]RTH\s*PLACE|OF\s*B[I1L]RTH/i)
                || placeNearLabel(lines, /B[I1L]RTH/i);
    if (office) { out.pobTown = office; out.notes.push('place of birth inferred'); }
  }
  if (!out.passPlace) {
    // Deliberately excludes "Date of issue" so a date line cannot drag in a
    // neighbouring district.
    // On Bangladeshi passports the authority is printed in the column beside
    // the date of issue, and its own label OCRs badly. Search that
    // neighbourhood, excluding the birth place so it cannot be reused.
    const near = linesNear(lines, /AUTHOR|AUTOR|[I1L]SSU|\bSUE\b|OF\s*SUE/i, 2);
    // Exclude whatever district sits by the birth label, even if the place of
    // birth itself failed validation — otherwise it lands here instead.
    const birthArea = firstKnownPlace(
      linesNear(lines, /PLACE\s*OF\s*B|B[I1L]RTH/i, 1));
    const office = firstKnownPlace(near, out.pobTown || birthArea);
    if (office) { out.passPlace = office; out.notes.push('place of issue inferred'); }
  }
  // Layout facts of the Bangladeshi data page, used when the labels are
  // unreadable: "Sex" and "Place of Birth" share a row (M NARAYANGANJ 959079),
  // and "Date of Issue" and "Issuing Authority" share the next (25 NOV 2024
  // DIP/DHAKA). A district on the sex row is the birthplace; an office on the
  // issue-date row is the authority. Nothing else on the page is consulted —
  // a district that merely appears somewhere (the address, say) is not evidence.
  if (geo) {
    const rowText = (L) => L.words.map(w => w.text).join(' ');
    if (!out.pobTown) {
      for (const L of lines) {
        const t = rowText(L).toUpperCase();
        if (!/^[^A-Z0-9]*[MF]\b/.test(t)) continue;
        const rest = t.replace(/^[^A-Z0-9]*[MF]\b/, '');
        let office = firstKnownPlace(rest);
        if (!office) {
          // "NARAYANGAN4": strip what OCR tacked on, then snap one token.
          for (const tok of rest.split(/\s+/)) {
            const b = tok.replace(/[^A-Z]/g, '');
            if (b.length < 5) continue;
            const sn = snapToKnownPlace(b);
            if (KNOWN_PLACES.has(sn) && sn !== 'DIP') { office = sn; break; }
          }
        }
        if (office) { out.pobTown = office; out.notes.push('place of birth taken from the sex row'); break; }
      }
    }
    if (!out.passPlace && out.passDate) {
      const [dd, mm, yy] = out.passDate.split('/');
      const monthName = Object.keys(MONTHS).find(k => MONTHS[k] === mm) || '';
      for (const L of lines) {
        const t = rowText(L).toUpperCase();
        if (!(t.includes(yy) && (t.includes(monthName) || t.includes(dd + ' ')))) continue;
        const rest = t.replace(/\d+/g, ' ').replace(monthName, ' ');
        const office = firstKnownPlace(rest, out.pobTown) || plausiblePlace(snapToKnownPlace(normaliseIssuePlace(rest.trim())));
        if (office && office !== out.pobTown) { out.passPlace = office; out.notes.push('place of issue taken from the issue-date row'); }
        break;
      }
    }
  }

  // Identify the issue date by elimination when its label is unreadable. The
  // MRZ already gives date of birth and expiry with verified check digits, so a
  // remaining date between them is the issue date. Bangladeshi passports run
  // 5 or 10 years, which confirms the choice.
  if (!out.passDate) {
    // First try any date printed beside an issue label. It must still fall
    // between birth and expiry, or a misread expiry gets accepted as the issue.
    const nearIssue = linesNear(lines, /DATE\s*OF\s*[I1L]SSUE|[I1L]SSUE\s*DATE|[I1L]SSU[I1L]NG|\bSUE\b/i, 1);
    const dobD0 = toDateObj(hints.dob), expD0 = toDateObj(hints.passExpire);
    for (const d of allDates(nearIssue)) {
      if (d.date === hints.dob || d.date === hints.passExpire) continue;
      const o = toDateObj(d.date);
      if (!o) continue;
      if (dobD0 && o <= dobD0) continue;
      if (expD0 && o >= expD0) continue;
      out.passDate = d.date; break;
    }
  }
  if (!out.passDate) {
    const dobD = toDateObj(hints.dob), expD = toDateObj(hints.passExpire);
    const uniq = [...new Set(allDates(joined).map(d => d.date))]
      .filter(d => d !== hints.dob && d !== hints.passExpire);
    const between = uniq.filter(d => {
      const o = toDateObj(d);
      return o && (!dobD || o > dobD) && (!expD || o < expD);
    });
    let pick = '';
    if (expD) {
      for (const d of between) {
        const o = toDateObj(d);
        for (const yrs of [10, 5]) {
          const t = new Date(o.getFullYear() + yrs, o.getMonth(), o.getDate());
          if (Math.abs(t - expD) < 3 * 24 * 3600 * 1000) { pick = d; break; }
        }
        if (pick) break;
      }
    }
    if (!pick && between.length === 1) pick = between[0];
    if (pick) { out.passDate = pick; out.notes.push('issue date inferred'); }
  }

  // The mother's label OCRs badly ("Mother's Name" read as "tomers Name"), but
  // on this document it is always the line below the father's, in the same
  // value column — so recover it positionally when the label cannot be matched.
  if (!out.mother_name && out.fthrname && geo) {
    const hit = locate('fthrname');
    if (hit) {
      const tol = (pageW || 1000) * 0.04, span = (pageW || 1000) * 0.35;
      const allLabels = Object.values(LABELS).flat();
      // Align on where the father's VALUE starts, not its label, so the
      // mangled label text on the next line is not swept up with it.
      const valueX = (hit.tail && hit.tail.length) ? hit.tail[0].x0 : hit.x0;
      for (let k = hit.lineIdx + 1; k < Math.min(lines.length, hit.lineIdx + 3); k++) {
        const inCol = lines[k].words.filter(w => w.x0 >= valueX - tol && w.x0 <= valueX + span);
        const txt = cleanName(inCol.map(w => w.text).join(' '));
        if (!txt || txt.length < 4 || txt.length > 50) continue;
        if (allLabels.some(p => p.test(txt))) continue;
        const parts = txt.split(' ').filter(Boolean);
        if (parts.length < 2 || parts.length > 5) continue;
        if (txt === out.fthrname) continue;
        const mn = plausiblePersonName(txt);
        if (!mn) continue;
        out.mother_name = mn;
        out.notes.push("mother's name read from the line below father's");
        break;
      }
    }
  }

  // The mirror case: mother found by label, father's label unreadable. The
  // father's name is always the line directly above the mother's.
  if (geo && !out.fthrname && out.mother_name) {
    const hit = locate('mother_name');
    if (hit && hit.lineIdx > 0) {
      const tol = (pageW || 1000) * 0.04, span = (pageW || 1000) * 0.35;
      const valueX = (hit.tail && hit.tail.length) ? hit.tail[0].x0 : hit.x0;
      const above = lines[hit.lineIdx - 1];
      const src = lines[hit.lineIdx];
      if (src.y0 - above.y1 < Math.max(1, src.y1 - src.y0) * 2.5) {
        const inCol = above.words.filter(w => w.x0 >= valueX - tol && w.x0 <= valueX + span);
        const txt = cleanName(inCol.map(w => w.text).join(' ').replace(/^.*\bNAME\s*:?/i, ''));
        const fn = txt && !looksLikeLabel(txt) ? plausiblePersonName(txt) : null;
        if (fn && fn !== out.mother_name) {
          out.fthrname = fn;
          out.notes.push("father's name read from the line above mother's");
        }
      }
    }
  }

  // On a poor scan the small bold labels of the reverse page vanish entirely,
  // leaving only the values. The layout of that page is fixed on every
  // Bangladeshi e-passport — Name, Father's Name, Mother's Name, Legal
  // Guardian, Permanent Address — so when both parents are missing, the two
  // name lines directly above the address label are mother (nearest) and
  // father (above it). Only the address label anchors this, so a data-page-only
  // image, which has no such label, is never touched.
  if (geo && !out.fthrname && !out.mother_name) {
    const hit = locate('pres_add1');
    if (hit) {
      const cands = [];
      for (let k = hit.lineIdx - 1; k >= 0 && cands.length < 3; k--) {
        const raw = lines[k].words.map(w => w.text).join(' ');
        if (/PERSONAL DATA|EMERGENCY/i.test(raw)) break;
        const txt = cleanName(raw.replace(/^.*\bNAME\s*:?/i, ''));
        if (!txt || txt.length < 4) continue;              // "-" (no guardian)
        if (looksLikeLabel(txt)) continue;
        const nm = plausiblePersonName(txt);
        if (nm) cands.push(nm);
      }
      if (cands.length >= 2) {
        out.mother_name = cands[0];
        out.fthrname = cands[1];
        out.notes.push("parents' names taken by position above the address (labels unreadable)");
      }
    }
  }

  // Emergency contact: when the relationship is SPOUSE the contact name IS the
  // spouse, which the visa form asks for and the passport never labels as such.
  if (!out.spouse_name && geo) {
    const lineText = (L) => L.words.map(w => w.text).join(' ');
    for (let i = 0; i < lines.length; i++) {
      const t = lineText(lines[i]);
      if (!/RELATION|[A-Z]+TIONSHIP/i.test(t)) continue;
      const rel = t.replace(/^.*?(RELATION\w*|[A-Z]+TIONSHIP)\s*:?/i, '').toUpperCase();
      if (!/\b(SPOUSE|WIFE|HUSBAND)\b/.test(rel)) break;
      for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
        const u = lineText(lines[k]);
        const mm = u.match(/\bNAME\s*:?\s*(.+)$/i);
        // The label is often lost on a poor scan; the value line still is not.
        const body = mm ? mm[1] : stripLeadingLabel(u);
        if (!mm && /EMERGENC|CONTACT|ADDRESS/i.test(u)) continue;
        // OCR tacks stray marks onto the end of the line ("MAHMUD -o").
        const nm = plausiblePersonName(cleanName(body).split(' ').filter(t => /^[A-Z]/.test(t)).join(' '));
        if (!nm) continue;
        if (nm && nm !== out.fthrname && nm !== out.mother_name) {
          out.spouse_name = nm;
          out.notes.push('spouse taken from emergency contact (relationship: spouse)');
        }
        break;
      }
      break;
    }
  }

  // Emergency contact as a second reading of a parent: when the relationship
  // is FATHER or MOTHER, the contact name is the same person printed a second
  // time, so the cleaner of the two readings wins.
  if (geo) {
    const lineText = (L) => L.words.map(w => w.text).join(' ');
    for (let i = 0; i < lines.length; i++) {
      const t = lineText(lines[i]);
      if (!/RELATION|[A-Z]+TIONSHIP/i.test(t)) continue;
      const rel = t.replace(/^.*?(RELATION\w*|[A-Z]+TIONSHIP)\s*:?/i, '').toUpperCase();
      const key = /\bFATHER\b/.test(rel) ? 'fthrname' : /\bMOTHER\b/.test(rel) ? 'mother_name' : null;
      if (!key) break;
      for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
        const u = lineText(lines[k]);
        if (/EMERGENC|CONTACT|ADDRESS/i.test(u) && !/\bNAME\b/i.test(u)) continue;
        const body = stripLeadingLabel(u.replace(/^.*\bNAME\s*:?/i, ''));
        const alt = plausiblePersonName(snapNameToLexicon(cleanName(body).split(' ').filter(x => /^[A-Z]/.test(x)).join(' ')));
        if (!alt) continue;
        out._alts = out._alts || {};
        (out._alts[key] = out._alts[key] || []).push(alt);
        const cur = out[key];
        if (!cur || (sameNameIsh(cur, alt) && nameQuality(alt) > nameQuality(cur))) {
          if (cur !== alt) out.notes.push(`${key} cross-checked against the emergency contact`);
          out[key] = alt;
        }
        break;
      }
      break;
    }
  }
  for (const k of ['fthrname', 'mother_name', 'spouse_name']) {
    if (out[k]) { const sn = snapNameToLexicon(out[k]); if (sn !== out[k]) { out.notes.push(`${k}: "${out[k]}" snapped to "${sn}"`); out[k] = sn; } }
  }

  // National ID: 10, 13 or 17 digits.
  const nidDigits = grab('citizenId').replace(/\D/g, '');
  if (/^(\d{10}|\d{13}|\d{17})$/.test(nidDigits)) out.citizenId = nidDigits;
  else {
    const m = joined.replace(/\s/g, '').match(/\b(\d{17}|\d{13}|\d{10})\b/);
    if (m) out.citizenId = m[1];
  }

  // Postal code: Bangladeshi codes are four digits and are usually appended to
  // the address ("DHANMONDI, DHAKA-1209") rather than carrying their own label.
  let pin = (grab('pincode') || '').replace(/\D/g, '');
  if (!/^\d{4}$/.test(pin)) {
    const m = (out.pres_add1 || '').match(/[-–—,\s](\d{4})(?!\d)/);
    pin = m ? m[1] : '';
  }
  out.pincode = /^\d{4}$/.test(pin) ? pin : '';
  // The form has its own postcode box, so lift it out of the address line.
  if (out.pincode) {
    out.pres_add1 = out.pres_add1.replace(new RegExp('\\s*[-–—]\\s*' + out.pincode + '(?!\\d)'), '');
  }
  out.pres_add1 = fixAddressTail(tidyAddress(out.pres_add1, out.pincode), grabMulti('pres_add1', 2), out.pincode);
  if (out.spouse_name && (out.spouse_name === out.fthrname || out.spouse_name === out.mother_name)) {
    out.notes.push(`spouse_name: "${out.spouse_name}" is the parent's name — dropped`); out.spouse_name = '';
  }
  // A value that is itself a label means the columns were misaligned.
  const LABELISH = /\b(NAME|ADDRESS|SPOUSE|FATHER|MOTHER|GUARDIAN|RELATIONSHIP|TELEPHONE|EMERGENCY|PERMANENT)\b/i;
  for (const k of ['fthrname', 'mother_name', 'spouse_name', 'pres_add1']) {
    if (out[k] && LABELISH.test(out[k]) && out[k].replace(new RegExp(LABELISH.source, 'gi'), '').replace(/[^A-Z]/gi, '').length < 6) {
      out.notes.push(`${k}: discarded "${out[k]}" (a label, not a value)`); out[k] = '';
    }
  }

  // The reverse page's "Name:" line is the holder's FULL name (given names
  // then surname) — a third independent reading of the name, used to confirm
  // or repair the MRZ.
  if (geo) {
    const lt = (L) => L.words.map(w => w.text).join(' ');
    for (let i = 0; i < lines.length; i++) {
      const t = lt(lines[i]);
      if (/FATHER|MOTHER|SPOUSE|GUARD|GIVEN|SURN|EMERGENC/i.test(t)) { if (/FATHER/i.test(t)) break; continue; }
      const m = t.match(/\bN[AO]M[EC]\b\W*(.+)$/i);
      if (!m) continue;
      const val = m[1].replace(/\b\S*\s*N[AO]M[EC]\b.*$/i, '');
      const nm = cleanName(val).split(' ').filter(x => /^[A-Z]{2,}$/.test(x)).join(' ');
      if (nm.split(' ').length >= 2 && nm.length >= 6) { out.fullName = nm; break; }
    }
  }

  // Second reading of the address: the emergency contact's address is very
  // often the same place, printed again. Kept as an alternate for the vote.
  out._alts = out._alts || {};
  if (geo) {
    const lt = (L) => L.words.map(w => w.text).join(' ');
    let start = -1;
    for (let i = 0; i < lines.length; i++) if (/EMERGENC/i.test(lt(lines[i]))) { start = i; break; }
    if (start >= 0) {
      for (let i = start + 1; i < Math.min(lines.length, start + 6); i++) {
        const t = lt(lines[i]);
        const m = t.match(/\bA[DO]{1,2}R?[EAR]S{1,2}\w*\W*(.*)$/i);
        if (!m || /PERMANENT|PRESENT/i.test(t)) continue;
        const parts = [m[1]];
        for (let k = i + 1; k < Math.min(lines.length, i + 3); k++) {
          const u = lt(lines[k]);
          if (/TELEPHON|PHONE|MOBILE|REPUBLIC|PASSPORT/i.test(u) || u.length < 3) break;
          parts.push(stripLeadingLabel(u));
        }
        let em = cleanAddr(parts.join(' ')).slice(0, 160);
        let emPin = (em.match(/[-–—,\s](\d{4})(?!\d)/) || [])[1] || '';
        if (emPin) em = em.replace(new RegExp('\\s*[-–—]\\s*' + emPin + '(?!\\d)'), '');
        em = fixAddressTail(tidyAddress(em, emPin || out.pincode), cleanAddr(parts.join(' ')), emPin || out.pincode);
        if (/^\d{4}$/.test(emPin)) out._alts.pincode = [emPin];
        if (em) out._alts.pres_add1 = [em];
        if (!out.pincode && /^\d{4}$/.test(emPin)) out.pincode = emPin;
        break;
      }
    }
  }

  // Bangladeshi mobiles are 1[3-9] + 8 digits. Match that core anywhere rather
  // than depending on a "+880" prefix, which OCR frequently mangles.
  // The number must stand on its own: "A158411026BGD…" in the MRZ contains
  // a valid-looking core too. Prefer the telephone line.
  const PHONE_RE = /(?<![A-Z0-9])[+4]?(?:880)?0?(1[3-9]\d{8})(?!\d)/;
  const squeeze = (l) => l.toUpperCase().replace(/(?<=\d)[\s\-()]+(?=\d)/g, '').replace(/([+])\s+(?=\d)/g, '$1');
  const phoneLines = joined.split(/\n/).filter(l => /TELEPH|PHONE|MOBILE|\bTEL\b|\+?880/i.test(l));
  let ph = null;
  for (const l of phoneLines) {
    // On the telephone line itself, any 10-15 digit run ending in a mobile
    // core is the number, whatever OCR made of the "+880" in front.
    for (const run of (squeeze(l).match(/\d{10,15}/g) || [])) {
      const m = run.match(/(1[3-9]\d{8})$/);
      if (m) { ph = m; break; }
    }
    if (ph) break;
  }
  // Elsewhere on the page a bare 10-digit run is far more likely the national
  // ID, so only a number written as a phone number (0… or +880…) counts.
  if (!ph) for (const l of joined.split(/\n/)) { ph = squeeze(l).match(/(?<![A-Z0-9])(?:\+?880|0)(1[3-9]\d{8})(?!\d)/); if (ph) break; }
  if (ph) out.mobile = '0' + ph[1];

  return out;
}

// Tidy an address line: drop comma-separated fragments that are OCR crumbs
// ("2", "."), snap a district one edit away from a known one ("NARAYANGANS"),
// and drop short all-caps crumbs that are not address words ("FMS", "L") —
// but only at the edges of a fragment. Inside one ("102 NO DC ROAD") a short
// token is real text.
const ADDR_SHORT_OK = new Set(['PO', 'PS', 'RD', 'NO', 'BAD', 'DIST', 'UPZ', 'SEC', 'BLK', 'FLR', 'GPO', 'VIL', 'CTG', 'NEW', 'OLD', 'BAG', 'PUR', 'GANJ']);
function tidyAddress(addr, pincode) {
  return String(addr || '').split(',').map(part => {
    const toks = part.trim().split(/\s+/).filter(Boolean);
    return toks.map((tok, idx) => {
      const bare = tok.replace(/[^A-Z0-9]/g, '');
      if (!bare) return '';
      if (pincode && bare === pincode) return '';
      if (/^[A-Z]{6,}$/.test(bare)) { const sn = snapToKnownPlace(bare); if (KNOWN_PLACES.has(sn)) return sn; }
      const edge = idx === 0 || idx === toks.length - 1;
      if (/^[A-Z]{1,3}$/.test(bare) && !ADDR_SHORT_OK.has(bare) && (edge || bare.length === 1)) return '';
      return tok.replace(/^[-–—.]+|[-–—.]+$/g, '');
    }).filter(Boolean).join(' ');
  })
    .filter(x => x && !(x.length <= 2 && !/^[A-Z]{2}$/.test(x)))
    .join(', ').replace(/\s+/g, ' ').trim();
}

// Bangladeshi passport addresses always END "… - <postcode>, <DISTRICT>".
// That structure fixes two OCR failures: junk read off the security print
// after the district ("NAOGAON ANE"), and the wrapped district line spliced
// into the middle ("NAGAR PANCHAGARH SHAKOYA, …").
const BD_DISTRICTS = new Set(BD_ISSUE_OFFICES.filter(x => !['AGARGAON', 'JATRABARI', 'UTTARA', 'DIP'].includes(x)));
function fixAddressTail(addr, rawAddr, pin) {
  let a = String(addr || '');
  if (!a) return a;
  const raw = String(rawAddr || '').toUpperCase();
  const tail = pin ? (raw.split(new RegExp(pin + '(?!\\d)'))[1] || '') : '';
  const districtOf = (t) => { const b = t.replace(/[^A-Z]/g, ''); if (b.length < 4) return ''; const sn = snapToKnownPlace(b); return BD_DISTRICTS.has(sn) ? sn : ''; };
  const tailTokens = tail.replace(/[^A-Z ]/g, ' ').trim().split(/\s+/).filter(Boolean);
  const tailDistrict = tailTokens.length ? districtOf(tailTokens[0]) : '';
  const toks = a.split(' ');
  // Last district in the address as read.
  let last = -1;
  for (let i = 0; i < toks.length; i++) if (districtOf(toks[i])) last = i;
  if (last < 0) return a;
  if (tailDistrict || last >= toks.length - 3) {
    // Everything after the final district is not address text.
    const after = toks.slice(last + 1).join(' ');
    if (after && !/\d{3,}/.test(after)) a = toks.slice(0, last + 1).join(' ');
    return a.replace(/[,\s]+$/, '');
  }
  if (pin && !tailDistrict && tail && tailTokens.length <= 3) {
    // District missing from after the postcode but present earlier as a lone
    // token: it is the wrapped final line, spliced in. Move it to the end and
    // drop the junk that took its place.
    const d = districtOf(toks[last]);
    const rest = toks.slice(0, last).concat(toks.slice(last + 1));
    const junk = new Set(tailTokens.filter(t => !districtOf(t)));
    while (rest.length && junk.has(rest[rest.length - 1].replace(/[^A-Z]/g, ''))) rest.pop();
    return (rest.join(' ').replace(/[,\s]+$/, '') + ', ' + d).replace(/\s+/g, ' ');
  }
  return a;
}

// Text-only entry point, kept for callers and tests without geometry.
export function parsePrintedFields(text, hints = {}) {
  const lines = String(text || '').split(/[\r\n]+/).map(normLine).filter(Boolean)
    .map(l => ({ words: l.split(/\s+/).map((t, i) => ({ text: t, x0: i * 10, x1: i * 10 + 9, y0: 0, y1: 10 })) }));
  return extractPrintedFields({ lines, pageW: 100000, text, hints });
}

// Read the printed (non-MRZ) part of a page. Best-effort; never throws.
// Fields the second binarisation is allowed to supply or improve.
const MERGE_KEYS = ['passDate', 'passPlace', 'pobTown', 'fthrname', 'mother_name', 'spouse_name',
                    'citizenId', 'pres_add1', 'pincode', 'mobile', 'surname', 'givenName', 'passNo'];

// Two binarisations, merged. A local threshold reads crisp print best but
// turns a fine security pattern into speckle; plain grayscale survives the
// pattern but loses faint print. Neither wins on every passport, so both run
// when the first leaves gaps, and each field takes the better reading.
export async function readPrintedFields(canvas, opts = {}) {
  if (opts.method) return readPrintedFieldsOnce(canvas, opts);
  if (!opts._collect) {
    const collect = [];
    const merged = await readPrintedFields(canvas, { ...opts, _collect: collect });
    // The reverse page on its own, at a higher resolution: in a two-page scan
    // the whole-crop pass shrinks its small print until words run together.
    const region = opts.region || { top: 0, bot: 0.92 };
    if (opts.bioTop > 0.12) {
      const top = Math.max(region.top || 0, opts.bioTop - 0.80 * (canvas.width / canvas.height));
      if (opts.bioTop - top > 0.10) {
        const rev = await readPrintedFieldsOnce(canvas, { ...opts, _collect: collect, method: 'ink',
          region: { top, bot: opts.bioTop + 0.01 }, bioTop: 0, maxPixels: 3200000,
          status: 'Reading the personal-data page…' });
        for (const k of VOTE_KEYS) if (!merged[k] && rev[k]) { merged[k] = rev[k]; merged.notes.push(`${k} from the personal-data page pass`); }
        if (!merged.pincode && rev.pincode) merged.pincode = rev.pincode;
        if (!merged.mobile && rev.mobile) merged.mobile = rev.mobile;
      }
    }
    voteFields(merged, collect);
    if (merged.pres_add1) merged.pres_add1 = polishAddress(merged.pres_add1, []);
    const nn = (v) => String(v || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (merged.spouse_name && (nn(merged.spouse_name) === nn(merged.fthrname) || nn(merged.spouse_name) === nn(merged.mother_name))) {
      merged.notes.push(`spouse_name: "${merged.spouse_name}" is the parent's name — dropped`); merged.spouse_name = '';
    }
    merged._agree = {};
    for (const k of ['fthrname', 'mother_name', 'spouse_name', 'pres_add1', 'pincode', 'mobile']) if (merged[k] && merged._agreeOf) merged._agree[k] = merged._agreeOf(k);
    delete merged._agreeOf;
    merged._fullNames = collect.map(p => p.fullName).filter(Boolean);
    merged._nameReadings = collect.filter(p => p.surname || p.givenName).map(p => [p.surname || '', p.givenName || '']);
    return merged;
  }
  const a = await readPrintedFieldsOnce(canvas, { ...opts, method: 'ink' });
  const gaps = ['surname', 'givenName', 'pobTown', 'passDate', 'passPlace', 'fthrname', 'mother_name', 'pres_add1']
    .filter(k => !a[k]);
  if (!gaps.length) return readDataPageAlone(canvas, opts, a);
  const g = await readPrintedFieldsOnce(canvas, { ...opts, method: 'gray', status: (opts.status || 'Reading printed details…') + ' (second pass)' });
  for (const k of MERGE_KEYS) {
    if (!g[k]) continue;
    if (!a[k]) { a[k] = g[k]; a.notes.push(`${k} from the grayscale pass`); continue; }
    if (['surname', 'givenName', 'fthrname', 'mother_name', 'spouse_name'].includes(k)
        && sameNameIsh(a[k], g[k]) && nameQuality(g[k]) > nameQuality(a[k])) {
      a.notes.push(`${k}: "${a[k]}" improved to "${g[k]}" by the grayscale pass`); a[k] = g[k];
    }
  }
  if (Array.isArray(g._dataLines)) a._dataLines = (a._dataLines || []).concat(g._dataLines);
  a._raw = (a._raw || '') + '\n' + (g._raw || '');
  return readDataPageAlone(canvas, opts, a);
}

// Every pass reads the family names and the address again, and the emergency
// contact repeats a parent (or the spouse) and usually the address. These are
// independent readings of the same printed text; the one most of them agree on
// is the answer. This is what removes one-off OCR slips ("BADRUZ ZAMAN" in one
// pass, "BADRUZZAMAN" in three).
const VOTE_KEYS = ['fthrname', 'mother_name', 'spouse_name', 'pres_add1'];
function voteFields(merged, passes) {
  const nrm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  merged._agreeOf = (k) => {
    const all = [];
    for (const p of passes) { if (p[k]) all.push(p[k]); for (const a of ((p._alts || {})[k] || [])) if (a) all.push(a); }
    const target = nrm(merged[k]).replace(/ /g, '');
    return { agree: all.filter(v => nrm(v).replace(/ /g, '') === target).length, total: all.length };
  };
  // Postcode and phone: plain majority over every reading (the emergency
  // contact's address carries the postcode a second time).
  for (const k of ['pincode', 'mobile']) {
    const vals = [];
    for (const p of passes) { if (p[k]) vals.push(p[k]); for (const a of ((p._alts || {})[k] || [])) if (a) vals.push(a); }
    if (vals.length < 2) continue;
    const cnt = new Map();
    for (const v of vals) cnt.set(v, (cnt.get(v) || 0) + 1 + (v === merged[k] ? 0.25 : 0));
    let pick = merged[k], bc = 0;
    for (const [v, n] of cnt) if (n > bc) { bc = n; pick = v; }
    if (pick && pick !== merged[k]) { merged.notes.push(`${k}: "${merged[k]}" → "${pick}" (majority of ${vals.length} readings)`); merged[k] = pick; }
  }
  for (const k of VOTE_KEYS) {
    const cur = merged[k];
    if (!cur) continue;
    const cands = [];
    for (const p of passes) {
      if (p[k]) cands.push(p[k]);
      for (const a of ((p._alts || {})[k] || [])) if (a) cands.push(a);
    }
    diag(`VOTE ${k}: current "${cur}" | readings: ${cands.map(c => `"${c}"`).join(' ; ')}`);
    if (cands.length < 2) continue;
    let pick = cur;
    if (k === 'pres_add1') {
      // Medoid: the reading closest to all the others. Readings that are not
      // the same address at all (a different line, garbage) are ignored.
      const pool = cands.filter(c => similarity(nrm(c), nrm(cur)) >= 0.6);
      if (pool.length >= 2) {
        let best = -Infinity;
        for (const c of pool) {
          let sc = 0;
          for (const o of pool) if (o !== c) sc += similarity(nrm(c), nrm(o));
          // A token no other reading has is a crumb when it is a single
          // character ("7", "o" from the security print); otherwise it is
          // text the others dropped ("DC").
          const others = pool.filter(o => o !== c).map(o => ' ' + nrm(o) + ' ');
          for (const t of nrm(c).split(' ')) if (t.length === 1 && !others.some(o => o.includes(' ' + t + ' '))) sc -= 0.5;
          sc += nrm(c).length * 1e-4;           // tie -> the fuller reading
          if (sc > best) { best = sc; pick = c; }
        }
        pick = polishAddress(pick, pool.filter(o => o !== pick));
      } else pick = polishAddress(pick, []);
    } else {
      // Names: cluster readings that are the same name give or take an OCR
      // slip ("SYFE BADRUZ ZAMAN" ~ "SYED BADRUZZAMAN"), take the biggest
      // cluster, then its most common exact spelling.
      const letters = (v) => nrm(v).replace(/ /g, '');
      const norm = cands.map(nrm);
      let bestCl = null, bestN = -1;
      for (const c of norm) {
        const cl = norm.filter(o => similarity(letters(o), letters(c)) >= 0.85);
        const n = cl.length + (cl.includes(nrm(cur)) ? 0.5 : 0);
        if (n > bestN) { bestN = n; bestCl = cl; }
      }
      if (!bestCl || (!bestCl.includes(nrm(cur)) && bestCl.length < 2)) continue;
      const counts = new Map();
      for (const v of bestCl) counts.set(v, (counts.get(v) || 0) + 1);
      let bc = -1;
      for (const [v, n] of counts) {
        const nn = n + (v === nrm(cur) ? 0.3 : 0) + nameQuality(v) * 0.01;
        if (nn > bc) { bc = nn; pick = v; }
      }
    }
    if (nrm(pick) !== nrm(cur)) {
      merged.notes.push(`${k}: "${cur}" → "${pick}" (agreed by ${cands.filter(c => nrm(c) === nrm(pick)).length} of ${cands.length} readings)`);
      merged[k] = pick;
    }
  }
}

// Token-level consensus over several readings of one address (ROVER-style):
// align every reading to the most central one, keep a token only if at least
// half of the readings have it, and insert a token the centre dropped when
// at least half of the others agree on it. Commas are kept as tokens.
function roverAddress(readings, nrm) {
  const toks = (v) => String(v).toUpperCase().replace(/,/g, ' , ').replace(/[^A-Z0-9, -]/g, ' ').split(/\s+/).filter(t => t && t !== '-');
  const R = readings.map(toks);
  const same = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && editDistanceFull(a, b) <= 1);
  // Centre = medoid.
  let ci = 0, bs = -1;
  for (let i = 0; i < R.length; i++) {
    let sc = 0;
    for (let j = 0; j < R.length; j++) if (i !== j) sc += similarity(nrm(readings[i]), nrm(readings[j]));
    if (sc > bs) { bs = sc; ci = i; }
  }
  const C = R[ci];
  const keep = C.map(() => 1);
  const ins = new Map();   // position in C -> Map(token -> count)
  for (let r = 0; r < R.length; r++) {
    if (r === ci) continue;
    const O = R[r];
    // LCS alignment
    const n = C.length, m = O.length;
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      L[i][j] = same(C[i], O[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (same(C[i], O[j])) { keep[i]++; i++; j++; }
      else if (L[i + 1][j] >= L[i][j + 1]) i++;
      else {
        const pos = i; const mm = ins.get(pos) || new Map(); mm.set(O[j], (mm.get(O[j]) || 0) + 1); ins.set(pos, mm); j++;
      }
    }
  }
  const need = Math.ceil(R.length / 2);
  const out = [];
  for (let i = 0; i <= C.length; i++) {
    const mm = ins.get(i);
    if (mm) for (const [t, c] of mm) if (c >= need && t !== ',') out.push(t);
    if (i < C.length && (keep[i] >= need || C[i] === ',')) out.push(C[i]);
  }
  return out.join(' ').replace(/\s+,/g, ',').replace(/,+/g, ',').replace(/^,|,$/g, '').replace(/\s+/g, ' ').trim();
}

// Word-level repairs to the chosen address using the other readings:
//  * a word the others print as two ("NODC" vs "NO DC") is split;
//  * a short letters-only word no other reading has ("EEE", "PENN") is junk
//    from the security print and dropped;
//  * a word that two or more other readings agree spell differently
//    ("NO-08" vs "NO-06" twice) takes their spelling;
//  * a district damaged in every reading ("CLAMILLA", "GOPAI GANJ") snaps.
function polishAddress(pick, others) {
  const T = (v) => String(v).toUpperCase().split(/\s+/).filter(Boolean);
  const bare = (t) => t.replace(/[^A-Z0-9]/g, '');
  const O = others.map(o => T(o).map(bare).filter(Boolean));
  const allO = new Set(O.flat());
  let toks = T(pick);
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i], b = bare(t);
    const trail = /,$/.test(t) ? ',' : '';
    if (!b) { out.push(t); continue; }
    // split a merged word
    let split = null;
    for (const o of O) for (let k = 0; k + 1 < o.length; k++) if (o[k] + o[k + 1] === b && !allO.has(b)) split = o[k] + ' ' + o[k + 1];
    if (split) { out.push(split + trail); continue; }
    // drop unsupported junk
    if (((O.length >= 2 && /^[A-Z]{2,4}$/.test(b)) || (O.length === 1 && /^[A-Z]{2,3}$/.test(b))) && !allO.has(b) && ![...allO].some(x => x.includes(b)) &&
        !ADDR_SHORT_OK.has(b) && !BD_DISTRICTS.has(b)) continue;
    // substitution consensus (same length, small edit)
    if (!allO.has(b) && O.length >= 2) {
      const votes = new Map();
      for (const o of O) for (const x of o) if (x.length === b.length && x !== b && editDistanceFull(x, b) === 1) { votes.set(x, (votes.get(x) || 0) + 1); }
      let bx = null, bn = 1;
      for (const [x, n] of votes) if (n > bn) { bn = n; bx = x; }
      if (bx) { out.push(t.replace(b, bx)); continue; }
    }
    out.push(t);
  }
  // district snapping, including two words OCR split ("GOPAI GANJ") — by
  // edit distance only; "AGRADIGUN NAOGAON" merely CONTAINS a district.
  const nearestDistrict = (w) => {
    const lim = w.length >= 8 ? 2 : w.length >= 6 ? 1 : 0;
    if (!lim) return '';
    let best = '', bd = 99, ties = 0;
    for (const d of BD_DISTRICTS) {
      if (Math.abs(d.length - w.length) > lim) continue;
      const e = editDistanceFull(w, d);
      if (e < bd) { bd = e; best = d; ties = 1; } else if (e === bd) ties++;
    }
    return bd <= lim && ties === 1 ? best : '';
  };
  const snapToKnownPlace = nearestDistrict;
  const res = [];
  for (let i = 0; i < out.length; i++) {
    const b = bare(out[i]);
    if (i + 1 < out.length && /^[A-Z]{3,}$/.test(b) && /^[A-Z]{3,}$/.test(bare(out[i + 1]))) {
      const j = snapToKnownPlace(b + bare(out[i + 1]));
      if (BD_DISTRICTS.has(j) && !BD_DISTRICTS.has(b)) { res.push(j + (/,$/.test(out[i + 1]) ? ',' : '')); i++; continue; }
    }
    if (/^[A-Z]{6,}$/.test(b) && !BD_DISTRICTS.has(b)) {
      const sn = snapToKnownPlace(b);
      if (BD_DISTRICTS.has(sn)) { res.push(out[i].replace(b, sn)); continue; }
    }
    res.push(out[i]);
  }
  return res.join(' ').replace(/\s+/g, ' ').trim();
}

function similarity(a, b) {
  if (!a && !b) return 1;
  const m = Math.max(a.length, b.length);
  return m ? 1 - editDistanceFull(a, b) / m : 1;
}

// On a two-page scan, read the data page on its own as well. Tesseract's
// column segmentation over the whole crop (reverse page + photo + patterned
// data page) routinely discards the data page as "image"; a pass over just
// that half, at its own scale, reads it. Identity fields come from here.
const IDENTITY_KEYS = ['surname', 'givenName', 'pobTown', 'passDate', 'passPlace', 'citizenId', 'passNo'];
async function readDataPageAlone(canvas, opts, merged) {
  const region = opts.region || { top: 0, bot: 0.92 };
  if (!(opts.bioTop > 0.05) || region.bot - opts.bioTop < 0.15) return merged;
  const sub = { ...opts, region: { top: opts.bioTop, bot: region.bot }, bioTop: 0,
                status: 'Reading the data page…' };
  const d = await readPrintedFieldsOnce(canvas, { ...sub, method: 'ink' });
  // Ladder of binarisations, each tried only while identity fields are still
  // missing: a global dark cut handles the patterned page best (measured), and
  // plain grayscale catches faint print the cut drops.
  for (const [method, label] of [['adaptive', 'second pass'], ['dark', 'third pass'], ['gray', 'fourth pass']]) {
    const missing = IDENTITY_KEYS.filter(k => !d[k]);
    if (!missing.length) break;
    const dx = await readPrintedFieldsOnce(canvas, { ...sub, method, status: `Reading the data page… (${label})` });
    for (const k of missing) if (dx[k]) d[k] = dx[k];
    if (Array.isArray(dx._dataLines)) d._dataLines = (d._dataLines || []).concat(dx._dataLines);
  }
  for (const k of IDENTITY_KEYS) {
    if (d[k] && d[k] !== merged[k]) { merged.notes.push(`${k}: data-page pass read "${d[k]}"${merged[k] ? ` (whole-crop pass had "${merged[k]}")` : ''}`); merged[k] = d[k]; }
  }
  if (Array.isArray(d._dataLines) && d._dataLines.length) merged._dataLines = (merged._dataLines || []).concat(d._dataLines);
  return merged;
}

async function readPrintedFieldsOnce(canvas, opts = {}) {
  const onStatus = opts.onStatus || (() => {});
  const region = opts.region || { top: 0.00, bot: 0.78 };
  try {
    const worker = await getWorker();
    await worker.setParameters({
      tessedit_char_whitelist: TEXT_WHITELIST,
      tessedit_pageseg_mode: String(opts.psm || 4),  // 4 = columns; 11 = sparse text (noisy backgrounds)
      debug_file: '/dev/null'
    });
    try {
      onStatus(opts.status || 'Reading printed details…');
      // Single pass, so it can carry a larger budget than the MRZ ladder —
      // small printed text needs the extra resolution.
      const band = prepBand(canvas, region.top, region.bot, opts.method || 'adaptive', 0, opts.maxPixels || PRINTED_OCR_PIXELS);
      const res = await withTimeout(worker.recognize(band, {}, RECOG_OUT), RECOGNIZE_TIMEOUT, 'printed-field OCR');
      const raw = (res && res.data && res.data.text) || '';
      // Prefer word geometry so columns are respected; fall back to raw text.
      const words = wordsFromResult(res && res.data);
      const glines = words.length ? groupLines(words) : null;
      let parsed = glines
        ? extractPrintedFields({ lines: glines, pageW: band.width, text: raw, hints: opts.hints || {} })
        : parsePrintedFields(raw, opts.hints || {});
      parsed._dataLines = glines ? glines.map(L => L.words.map(w => w.text).join(' ')) : raw.split(/\n/);

      // Two-page scans put the reverse page ABOVE the data page, and the
      // reverse page has its own "Name" label (the full name) and its own
      // addresses. Identity fields must therefore come only from the data
      // page — the part of the crop within one page-height above the MRZ.
      // `opts.bioTop` is that boundary as a fraction of the source canvas.
      if (glines && opts.bioTop > 0 && region.bot > 0) {
        const yPx = (opts.bioTop / region.bot) * band.height;
        const bioLines = glines.filter(L => L.y0 >= yPx);
        if (bioLines.length && bioLines.length < glines.length) {
          const bioText = bioLines.map(L => L.words.map(w => w.text).join(' ')).join('\n');
          const bio = extractPrintedFields({ lines: bioLines, pageW: band.width, text: bioText, hints: opts.hints || {} });
          for (const k of ['surname', 'givenName', 'pobTown', 'passDate', 'passPlace', 'citizenId']) {
            if (parsed[k] !== bio[k]) parsed.notes.push(`${k}: "${parsed[k]}" came from the reverse page, using data page "${bio[k]}"`);
            parsed[k] = bio[k];
          }
          parsed._dataLines = bioLines.map(L => L.words.map(w => w.text).join(' '));
          parsed.notes.push(`data page taken as the bottom ${Math.round(100 * (1 - yPx / band.height))}% of the crop`);
        }
      }
      parsed._raw = raw;
      if (Array.isArray(opts._collect)) opts._collect.push(parsed);
      diag('');
      diag(`PRINTED pass (${opts.status || 'data page'}, band ${canvasSize(band)}):`);
      for (const ln of raw.split(/\n/).map(x => x.trim()).filter(Boolean)) diag(`   | ${ln}`);
      diag(`   → ${Object.entries(parsed).filter(([k, v]) => k[0] !== '_' && k !== 'notes' && v).map(([k, v]) => `${k}="${v}"`).join('  ')}`);
      if ((parsed.notes || []).length) diag(`   notes: ${parsed.notes.join('; ')}`);
      return parsed;
    } finally {
      try {
        await worker.setParameters({
          tessedit_char_whitelist: MRZ_WHITELIST,
          tessedit_pageseg_mode: '6',
          debug_file: '/dev/null'
        });
      } catch (e) { /* worker may be gone */ }
    }
  } catch (e) {
    console.warn('ARGES OCR: printed-field pass skipped (non-fatal):', e.message);
    if (/timed out/.test(e.message || '')) await terminateOCR();
    return { passDate:'', passPlace:'', pobTown:'', fthrname:'', mother_name:'',
             spouse_name:'', citizenId:'', pres_add1:'', pincode:'', mobile:'', notes:[] };
  }
}

// A passport's address, parents and emergency contact live on the REVERSE of
// the data page, so a multi-page scan usually holds them on page 2+. Scan the
// extra pages only for the fields page 1 could not supply.
export async function readExtraPages(pdf, missing, opts = {}) {
  const onStatus = opts.onStatus || (() => {});
  const found = {};
  try {
    if (!pdf || !pdf.numPages) return found;
    const last = Math.min(pdf.numPages, 4);
    // Every page except the data page itself — the reverse may come FIRST.
    for (let p = 1; p <= last; p++) {
      if (p === (opts.skipPage || 1)) continue;
      if (!missing.length) break;
      onStatus(`Checking page ${p} for address…`);
      const canvas = await renderPageFocused(pdf, p);
      const r = await readPrintedFields(canvas, {
        region: { top: 0, bot: 1 },
        status: `Reading page ${p}…`,
        onStatus
      });
      for (const k of missing.slice()) {
        if (r[k]) { found[k] = r[k]; missing.splice(missing.indexOf(k), 1); }
      }
    }
  } catch (e) {
    console.warn('ARGES OCR: extra-page scan skipped:', e.message);
  }
  return found;
}


// A Bangladeshi 17-digit NID is the 4-digit birth year followed by 13 digits.
// The MRZ personal-number field holds the last 14 of those, so the three
// missing leading digits are simply the first three of the birth year — which
// the checksummed MRZ already gives us.
// Bangladeshi passports expire exactly 5 or 10 years after issue, minus one
// day (12 SEP 2025 -> 11 SEP 2035). The expiry is check-digit-verified in the
// MRZ, so it pins the issue date down: a printed reading that disagrees is a
// misread. Prefer any date on the page that fits; failing that, derive it.
function fixIssueDate(mrz, printed) {
  const exp = toDateObj(mrz.passExpire);
  if (!exp) return;
  const fmt = (o) => `${String(o.getDate()).padStart(2, '0')}/${String(o.getMonth() + 1).padStart(2, '0')}/${o.getFullYear()}`;
  const fits = (d) => {
    const o = toDateObj(d);
    if (!o) return 0;
    for (const yrs of [10, 5]) {
      const t = new Date(o.getFullYear() + yrs, o.getMonth(), o.getDate());
      const diff = Math.round((t - exp) / 86400000);
      if (diff === 1 || diff === 0) return yrs;
    }
    return 0;
  };
  if (mrz.passDate && fits(mrz.passDate)) return;
  const text = [(printed && printed._raw) || '', ...(((printed && printed._dataLines) || []))].join('\n');
  const cands = [...new Set(allDates(text).map(d => d.date))].filter(d => d !== mrz.dob && d !== mrz.passExpire && fits(d));
  const was = mrz.passDate;
  if (cands.length === 1) {
    mrz.passDate = cands[0];
    mrz.printedNotes.push(`issue date ${was ? `"${was}" did not match the expiry; ` : ''}taken as ${cands[0]} (expiry minus ${fits(cands[0])} years)`);
    return;
  }
  // Derive. Adults get 10-year passports; minors 5.
  const dob = toDateObj(mrz.dob);
  const tryYrs = (yrs) => { const o = new Date(exp.getFullYear() - yrs, exp.getMonth(), exp.getDate() + 1); return o; };
  let yrs = 10;
  if (dob) {
    const issue10 = tryYrs(10);
    const age = (issue10 - dob) / (365.25 * 86400000);
    if (age < 18) yrs = 5;
  }
  if (was) {
    // A misread that still has the right month/day or year tells us which.
    for (const y of [10, 5]) if (fmt(tryYrs(y)).slice(-4) === was.slice(-4)) { yrs = y; break; }
  }
  mrz.passDate = fmt(tryYrs(yrs));
  mrz.issueDateDerived = true;
  mrz.printedNotes.push(`issue date derived from the expiry (${yrs}-year passport)${was ? `; printed reading "${was}" did not match` : ''}`);
}

function nidFromMRZ(personalNo, dob) {
  const p = String(personalNo || '').replace(/\D/g, '');
  if (/^(\d{10}|\d{13}|\d{17})$/.test(p)) return p;
  const m = /^\d{2}\/\d{2}\/(\d{4})$/.exec(dob || '');
  if (p.length === 14 && m) {
    const rebuilt = m[1].slice(0, 3) + p;
    if (rebuilt.length === 17) return rebuilt;
  }
  return '';
}

// Fields the printed pass can supply, in addition to the MRZ.
const PRINTED_KEYS = ['passDate', 'passPlace', 'pobTown', 'fthrname', 'mother_name',
                      'spouse_name', 'citizenId', 'pres_add1', 'pincode', 'mobile'];
// Names are read twice — printed and in the MRZ — and reconciled, not copied.
const NAME_KEYS = ['surname', 'givenName'];

// The printed passport number is a second, independent reading, and the MRZ
// carries its check digit. A printed number that satisfies that digit is
// verified — a far stronger position than a "corrected" MRZ guess.
function reconcilePassNo(mrz, printed) {
  if (printed && !printed.passNo && mrz.l2 && mrz.l2.length >= 10 &&
      ((mrz.unverified || []).includes('passNo') || (mrz.corrected || []).includes('passNo'))) {
    const text = [(printed._raw || ''), ...((printed._dataLines) || [])].join(' ').toUpperCase();
    const toks = [...new Set((text.match(/\b[A-Z]{1,2}\d{7,8}\b/g) || []))];
    const ok = toks.filter(t => mrzCheckDigit(t.padEnd(9, '<').slice(0, 9)) === mrz.l2[9]);
    if (ok.length === 1) printed.passNo = ok[0];
  }
  const p = printed && printed.passNo;
  if (!p || !mrz.l2 || mrz.l2.length < 10) return;
  const padded = p.padEnd(9, '<').slice(0, 9);
  const passes = mrzCheckDigit(padded) === mrz.l2[9];
  const unverified = (mrz.unverified || []).includes('passNo');
  const corrected = (mrz.corrected || []).includes('passNo');
  if (p === mrz.passNo) {
    if (unverified && passes) { mrz.unverified = mrz.unverified.filter(k => k !== 'passNo'); mrz.printedNotes.push('passport number confirmed by the printed field'); }
    return;
  }
  if (passes && (unverified || corrected)) {
    mrz.printedNotes.push(`passport number: MRZ read "${mrz.passNo}" replaced by printed "${p}", which satisfies the MRZ check digit`);
    mrz.passNo = p;
    mrz.unverified = (mrz.unverified || []).filter(k => k !== 'passNo');
    mrz.corrected = (mrz.corrected || []).filter(k => k !== 'passNo');
  } else if (!passes && !unverified && !corrected) {
    mrz.printedNotes.push(`passport number: printed field read "${p}" but the MRZ (verified) says "${mrz.passNo}"`);
  }
}

// How well a (surname, given names) pair explains the MRZ's first line. The
// expected line is built exactly as ICAO 9303 prescribes; a filler "<" in it
// may have been read as any filler look-alike (K S X C E L Z…) at almost no
// cost, while a wrong LETTER costs a full edit. Leading/trailing junk in the
// read line is free (semi-global alignment). Returns edits per name letter.
const FILLER_LOOKALIKE = new Set('<KSXCELZ1I(['.split(''));
function l1Distance(l1raw, surname, given) {
  const enc = (v) => String(v || '').toUpperCase().replace(/[^A-Z ]/g, '').trim().replace(/\s+/g, '<');
  const S = enc(surname), G = enc(given);
  if (!S) return 99;
  // Only two fillers after the last name: the rest of the line is fillers
  // that a short or truncated read may simply not contain.
  const exp = ('P<BGD' + S + '<<' + G + (G ? '<<' : '')).slice(0, 44);
  const got = String(l1raw || '').toUpperCase().replace(/\s+/g, '');
  if (got.length < 20) return 99;
  const n = exp.length, m = got.length;
  // D[i][j]: cost of aligning exp[0..i) with got[..j) (got prefix free).
  let prev = new Float32Array(m + 1);          // i = 0: any got prefix is free
  for (let i = 1; i <= n; i++) {
    const cur = new Float32Array(m + 1);
    cur[0] = prev[0] + 1;
    const e = exp[i - 1];
    for (let j = 1; j <= m; j++) {
      const g = got[j - 1];
      const sub = e === g ? 0 : (e === '<' && FILLER_LOOKALIKE.has(g)) ? 0.15
        : ((e === 'O' && g === '0') || (e === 'I' && g === '1') || (e === 'B' && g === '8') || (e === 'S' && g === '5')) ? 0.4 : 1;
      const insCost = (e === '<') ? 0.6 : 1;   // a dropped filler is cheap
      cur[j] = Math.min(prev[j - 1] + sub, prev[j] + insCost, cur[j - 1] + (g === '<' || FILLER_LOOKALIKE.has(g) ? 0.6 : 1));
    }
    prev = cur;
  }
  let best = Infinity;
  for (let j = 0; j <= m; j++) best = Math.min(best, prev[j]);   // trailing junk free
  return best / Math.max(4, (S + G).replace(/</g, '').length);
}

// Candidate name pairs from every reading we have, ranked by how well each
// explains the MRZ line. The MRZ is the arbiter; the printed fields supply
// clean spellings it can only confirm, never contradict.
function confirmNamesByMRZ(mrz, printed) {
  const l1s = [...new Set([mrz.l1raw || mrz.l1, ...(mrz.l1all || [])])].filter(x => x && x.length >= 20 && /^.{0,2}P.{0,2}BGD/.test(x.replace(/\s+/g, '')));
  const l1 = l1s[0];
  if (!l1) return false;
  const cands = [];
  const add = (s, g, src) => {
    s = cleanName(String(s || '')).trim(); g = cleanName(String(g || '')).trim();
    if (s && !cands.some(c => c.s === s && c.g === g)) cands.push({ s, g, src });
  };
  add(mrz.surname, mrz.givenName, 'MRZ');
  // Each other reading of line 1 parsed on its own: the MRZ model often reads
  // the fillers perfectly in an attempt whose line 2 lost to another.
  for (const alt of l1s) {
    const m = /^P.?BGD(.+)$/.exec(alt.replace(/\s+/g, ''));
    if (!m) continue;
    // The filler tail is often read as K/S/E/L; cut at the first run of 4+.
    const body = m[1].replace(/<{3,}.*$/, '').replace(/[<KSXCELZ]{4,}.*$/, '');
    const parts = body.split('<<');
    if (parts.length >= 2 && /^[A-Z<]+$/.test(parts[0]) && /^[A-Z<]*$/.test(parts[1])) add(parts[0].replace(/</g, ' '), parts[1].replace(/</g, ' '), 'MRZ (other attempt)');
  }
  if (printed) {
    add(printed.surname, printed.givenName, 'printed');
    for (const [s, g] of (printed._nameReadings || [])) {
      add(s, g, 'printed');
      if (s) add(s, printed.givenName, 'printed'); if (g) add(printed.surname, g, 'printed');
      if (s) add(s, mrz.givenName, 'printed+MRZ'); if (g) add(mrz.surname, g, 'printed+MRZ');
    }
    if (printed.surname) add(printed.surname, mrz.givenName, 'printed+MRZ');
    if (printed.givenName) add(mrz.surname, printed.givenName, 'printed+MRZ');
    for (const full of (printed._fullNames || [])) {
      const t = full.split(' ');
      for (let k = 1; k <= Math.min(2, t.length - 1); k++) add(t.slice(t.length - k).join(' '), t.slice(0, t.length - k).join(' '), 'reverse-page name');
      add(t.join(' '), '', 'reverse-page name');
    }
  }
  if (cands.length < 2) return false;
  // Support: how many independent readings contain this spelling. A name the
  // MRZ alone produced ("NAJNINSFARJANA") loses to one the data page and the
  // reverse page both printed ("NAJNIN FARJANA") even when both explain the
  // MRZ line about equally well.
  const readings = [`${mrz.surname || ''} ${mrz.givenName || ''}`];
  if (printed) {
    for (const [s0, g0] of (printed._nameReadings || [])) readings.push(`${s0} ${g0}`);
    for (const f of (printed._fullNames || [])) readings.push(f);
  }
  const R = readings.map(r => ' ' + cleanName(r).replace(/\s+/g, ' ') + ' ');
  const sup = (v) => v ? R.filter(r => r.includes(' ' + v + ' ')).length : 99;
  for (const c of cands) {
    c.d = Math.min(...l1s.map(x => l1Distance(x, c.s, c.g)));
    c.support = Math.min(sup(c.s), sup(c.g));
    c.rank = c.d - 0.04 * Math.min(4, c.support) + (c.support === 0 ? 0.1 : 0);
  }
  cands.sort((a, b) => a.rank - b.rank || (b.s + b.g).length - (a.s + a.g).length);
  const best = cands[0];
  diag(`NAME CHECK vs MRZ line 1 "${l1}": ` + cands.slice(0, 5).map(c => `${c.s} / ${c.g} [${c.src}] d=${c.d.toFixed(2)} sup=${c.support}`).join(' | '));
  if (best.d > 0.40) return false;
  if (best.s !== mrz.surname || best.g !== mrz.givenName) {
    (mrz.printedNotes = mrz.printedNotes || []).push(`names "${best.s}" / "${best.g}" (${best.src}) confirmed against MRZ line 1, replacing "${mrz.surname}" / "${mrz.givenName}"`);
    mrz.surname = best.s; mrz.givenName = best.g;
  }
  mrz.namesConfirmed = true;
  return true;
}

function reconcileNames(mrz, printed) {
  if (confirmNamesByMRZ(mrz, printed)) return;
  for (const k of NAME_KEYS) {
    let chosen = pickBestName(mrz[k], printed[k], k);
    // The label may have been unreadable, but the VALUE usually survives as a
    // bare line on the data page. If the MRZ name looks damaged (filler
    // fragments, misread letters), look for a cleaner line that names the
    // same person and take it — this is how "AZMIR KHOSSAINC" becomes the
    // "AZMIR HOSSAIN" printed two lines below the surname.
    if (chosen === mrz[k] && printed && Array.isArray(printed._dataLines) && mrz[k]) {
      const rescued = rescueNameFromLines(mrz[k], printed._dataLines, k);
      if (rescued) { chosen = rescued; }
    }
    if (chosen && chosen !== mrz[k]) {
      mrz[k] = chosen;
      (mrz.printedNotes = mrz.printedNotes || []).push(k + ' taken from the printed field');
    }
  }
}

function rescueNameFromLines(mrzName, lineTexts, kind) {
  const mq = nameQuality(mrzName);
  const mt = coreNameTokens(mrzName);
  let best = null, bestQ = mq;
  for (const raw of lineTexts) {
    const txt = cleanName(String(raw).replace(/^.*\bNAME\s*:?/i, ''));
    if (!txt || looksLikeLabel(txt) || !strictNameOk(txt)) continue;
    const pt = coreNameTokens(txt);
    if (pt.length > mt.length) continue;
    if (!sameNameIsh(mrzName, txt)) continue;
    const q = nameQuality(txt);
    if (q > bestQ) { bestQ = q; best = txt; }
  }
  return best;
}


// ── PDF text layer ────────────────────────────────────────────────────────
// Many passport PDFs already carry a text layer — either digitally produced or
// added by an agency's own OCR. pdf.js gives each text run an x/y position, so
// the SAME column-aware extractor used for OCR can run over it. That is both
// faster and more accurate than re-OCRing a rendered page.
//
// This must never be a shortcut that skips the printed fields: reading only the
// MRZ from the text layer is what previously left place of birth, issue date,
// issue place and the whole address blank for PDF uploads.
export async function readTextLayerPage(pdf, pageNo) {
  const page = await pdf.getPage(Math.min(pageNo, pdf.numPages));
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const words = [];
  for (const it of content.items) {
    const t = (it.str || '').trim();
    if (!t) continue;
    const tr = it.transform || [1, 0, 0, 1, 0, 0];
    const x = tr[4], yBase = tr[5];
    const h = it.height || Math.abs(tr[3]) || 10;
    const w = it.width || t.length * (h * 0.5);
    // PDF space has its origin bottom-left; flip so y grows downward.
    words.push({ text: t, x0: x, x1: x + w, y0: viewport.height - yBase - h, y1: viewport.height - yBase });
  }
  if (!words.length) return null;
  const lines = groupLines(words);
  const text = lines.map(L => L.words.map(w => w.text).join(' ')).join('\n');
  return { words, lines, text, pageW: viewport.width };
}

// Read everything obtainable from a PDF's text layer, across all pages.
export async function readFromTextLayer(pdf, opts = {}) {
  const first = await readTextLayerPage(pdf, 1);
  if (!first) return null;
  const mrz = parseMRZ(first.text);
  if (!mrz || !mrz.ok) return null;   // no usable MRZ: fall back to OCR

  const printed = extractPrintedFields({
    lines: first.lines, pageW: first.pageW, text: first.text,
    hints: { dob: mrz.dob, passExpire: mrz.passExpire }
  });
  for (const k of PRINTED_KEYS) mrz[k] = printed[k] || '';
  mrz.printedNotes = printed.notes || [];
  mrz._textLayer = true;   // exact characters: no OCR doubt to flag
  reconcilePassNo(mrz, printed);
  reconcileNames(mrz, printed);
  if (!mrz.citizenId) {
    const nid = nidFromMRZ(mrz.personalNo, mrz.dob);
    if (nid) { mrz.citizenId = nid; mrz.printedNotes.push('national ID reconstructed from MRZ'); }
  }
  mrz.source = 'text-layer';

  // Address and parents live on later pages.
  for (let p = 2; p <= Math.min(pdf.numPages, 4); p++) {
    const missing = PRINTED_KEYS.filter(k => !mrz[k]);
    if (!missing.length) break;
    const pg = await readTextLayerPage(pdf, p);
    if (!pg) continue;
    const more = extractPrintedFields({
      lines: pg.lines, pageW: pg.pageW, text: pg.text,
      hints: { dob: mrz.dob, passExpire: mrz.passExpire }
    });
    for (const k of missing) if (more[k]) mrz[k] = more[k];
  }
  return mrz;
}

// Accept an image File or a PDF File and return everything readable.
function canvasSize(c) { return c ? `${c.width}x${c.height}` : '?'; }

// Render a PDF page so that the CONTENT — not the sheet — is ~1700px wide.
// A passport photocopied onto A4 is a third of the page; rendered at sheet
// width its MRZ is unreadable. Measure the ink first, re-render at the scale
// that makes the ink large enough, then crop the white away.
async function renderPageFocused(pdf, p) {
  let { canvas } = await renderPdfPage(pdf, p);
  const box = contentBox(canvas);
  if (box.w < 0.7 && box.w > 0.1) {
    const want = Math.min(3400, Math.round(1700 / box.w));
    const re = await renderPdfPage(pdf, p, want);
    canvas = re.canvas;
    diag(`page ${p}: content is ${(box.w * 100).toFixed(0)}% of the sheet width — re-rendered at ${canvas.width}px`);
  }
  // Crop the sheet's white margins only when the content is clearly a small
  // part of it (a passport on A4 is ~35% of the area). The pixel budget of
  // each OCR pass is spent on the whole canvas, so on an A4 sheet three
  // quarters of it went to blank paper and the passport text came out tiny.
  // A page that is mostly content is left alone: on the regression set even
  // a modest crop shifted the geometry enough to lose fields.
  const cropped = autoCropContent(canvas, 0.5);
  if (cropped.cropped) diag(`page ${p}: cropped to the ink (${canvasSize(cropped.canvas)})`);
  return cropped.canvas;
}

// The attempt that read the zone may be a coarse slice (e.g. "middle 30%").
// Re-run band detection inside that slice alone, where the MRZ is the only
// dense text, and map the precise band back to page coordinates.
function refineBand(canvas, coarse) {
  if (!coarse.fromAttempt) return coarse;
  try {
    const y0 = Math.floor(coarse.top * canvas.height), y1 = Math.ceil(coarse.bot * canvas.height);
    const h = Math.max(1, y1 - y0);
    const c = document.createElement('canvas');
    c.width = canvas.width; c.height = h;
    c.getContext('2d', { willReadFrequently: true }).drawImage(canvas, 0, y0, canvas.width, h, 0, 0, canvas.width, h);
    const b = findMRZBand(c);
    if (b) return { top: coarse.top + b.top * (h / canvas.height), bot: coarse.top + b.bot * (h / canvas.height) };
  } catch (e) { /* fall through */ }
  return { top: coarse.top, bot: coarse.bot };
}

export async function readPassport(file, opts = {}) {
  diagReset(`${file.name || 'file'} (${file.type || 'unknown type'}, ${Math.round((file.size || 0) / 1024)} KB)`);
  let srcWidth = 0;
  const isPDF = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
  let canvas, pdf = null, bioPage = 1;
  if (isPDF) {
    if (!opts.getDocument) throw new Error('PDF rendering requires pdf.js');
    pdf = await openPDF(opts.getDocument, await file.arrayBuffer());

    // Prefer the text layer when the PDF has one — exact characters and exact
    // positions beat OCR. Anything it cannot supply is filled in by OCR below.
    if (opts.onStatus) opts.onStatus('Reading PDF text…');
    let fromText = null;
    try { fromText = await readFromTextLayer(pdf, opts); }
    catch (e) { console.warn('ARGES OCR: text-layer read failed, using OCR:', e.message); }

    if (fromText) {
      const gaps = PRINTED_KEYS.filter(k => !fromText[k]);
      // Only pay for OCR if the text layer left something important out.
      const worthOCR = ['passDate', 'passPlace', 'pobTown'].some(k => gaps.includes(k));
      if (!worthOCR || !ocrAvailable()) {
        fromText.notFound = gaps;
        fromText.review = buildReview(fromText, 0);
        diag('PDF text layer used; no OCR needed.');
        diagFinal(fromText, null);
        fromText._diag = diagText();
        return fromText;
      }
      const page1 = await renderPageFocused(pdf, 1);
      const printed = await readPrintedFields(page1, {
        ...opts, hints: { dob: fromText.dob, passExpire: fromText.passExpire }
      });
      for (const k of gaps) if (printed[k]) fromText[k] = printed[k];
      fromText.notFound = PRINTED_KEYS.filter(k => !fromText[k]);
      fromText.review = buildReview(fromText, 0);
      diagFinal(fromText, printed);
      fromText._diag = diagText();
      return fromText;
    }
    // The data page is not always page 1 — scans often lead with the address
    // page or a cover sheet. Score each page's MRZ and keep the best, instead
    // of assuming page 1 and then finding no name at all.
    if (pdf.numPages > 1 && ocrAvailable()) {
      let bestCanvas = null, bestScore = -1, bestPage = 1;
      for (let p = 1; p <= Math.min(pdf.numPages, 4); p++) {
        if (opts.onStatus) opts.onStatus(`Looking for the data page… (${p}/${Math.min(pdf.numPages, 4)})`);
        const ds = deskewCanvas(await renderPageFocused(pdf, p));
        diag(`page ${p}: deskew ${ds.estimate ? `${ds.estimate.degrees.toFixed(2)}° conf ${ds.estimate.confidence.toFixed(2)} (${ds.estimate.method})` : 'n/a'}, applied ${ds.applied.toFixed(2)}°`);
        const c = ds.canvas;
        const probe = await readMRZFromCanvas(c, {});
        const sc = probe ? (probe.score || 0) : -1;
        if (sc > bestScore) { bestScore = sc; bestCanvas = c; bestPage = p; }
        if (probe && probe.ok && probe.confident && probe.surname) break;
      }
      canvas = bestCanvas || deskewCanvas(await renderPageFocused(pdf, 1)).canvas;
      bioPage = bestCanvas ? bestPage : 1;
    } else {
      canvas = deskewCanvas(await renderPageFocused(pdf, 1)).canvas;
    }
  } else {
    // A phone photo is almost never square-on, and a tilted MRZ never lines
    // up with the horizontal band the reader scans for, so straighten first.
    const ds = deskewCanvas(await fileToCanvas(file));
    const cc = autoCropContent(ds.canvas, 0.5);
    if (cc.cropped) { diag(`image: cropped to the ink (${canvasSize(cc.canvas)})`); ds.canvas = cc.canvas; }
    srcWidth = ds.canvas.width;
    diag(`image ${canvasSize(ds.canvas)}: deskew ${ds.estimate ? `${ds.estimate.degrees.toFixed(2)}° conf ${ds.estimate.confidence.toFixed(2)} (${ds.estimate.method})` : 'n/a'}, applied ${ds.applied.toFixed(2)}°`);
    canvas = ds.canvas;
  }

  let mrz = await readMRZFromCanvas(canvas, opts);
  // Nothing readable the right way up: the page may be upside down or on its
  // side (a phone held in portrait, a scanner fed the wrong way). Try the
  // three other orientations with a quick pass and keep whichever one yields a
  // verified zone — every later step then works on that corrected page.
  if (!mrz || !mrz.ok) {
    for (const deg of [180, 90, 270]) {
      if (opts.onStatus) opts.onStatus(`No code lines found — trying the page rotated ${deg}°…`);
      const rc = rotateCanvas(canvas, deg);
      const m2 = await readMRZFromCanvas(rc, { ...opts, quick: true });
      diag(`orientation retry ${deg}°: ${m2 && m2.ok ? 'MRZ found' : 'nothing'}`);
      if (m2 && m2.ok) { canvas = rc; mrz = m2; mrz.rotated = deg; break; }
    }
  }
  if (!mrz || !mrz.ok || opts.printedFields === false) {
    if (mrz) mrz._diag = diagText();
    return mrz;
  }
  mrz.source = mrz.source || 'ocr';

  // Second pass over the printed half of the data page. The verified MRZ dates
  // are passed in as hints so the issue date can be found by elimination.
  // The printed region is everything ABOVE the MRZ. A fixed crop (0 -> 0.78)
  // cut straight through "Date of issue" on real Bangladeshi scans, which is
  // why the issue date and authority were never found.
  // Prefer the measured band; failing that, the region of the attempt that
  // actually read the zone — so a mid-page MRZ still anchors everything below.
  const band = mrz.band ? refineBand(canvas, mrz.band) : findMRZBand(canvas);
  // An ID-3 data page is 125 x 88 mm; the MRZ sits at its foot. Anything more
  // than ~0.70 page-widths above the MRZ is therefore a different page.
  const bioTop = band ? Math.max(0, band.top - 0.70 * (canvas.width / canvas.height)) : 0;
  const printed = await readPrintedFields(canvas, {
    ...opts,
    region: { top: 0, bot: band ? Math.max(0.30, band.top) : 0.92 },
    bioTop,
    hints: { dob: mrz.dob, passExpire: mrz.passExpire }
  });
  for (const k of PRINTED_KEYS) mrz[k] = printed[k] || '';
  mrz.printedNotes = printed.notes || [];
  mrz._agree = printed._agree || {};
  reconcilePassNo(mrz, printed);
  reconcileNames(mrz, printed);
  // The printed national ID is small and OCRs poorly; the MRZ carries it too,
  // protected by a check digit. A verified MRZ number beats the printed one.
  {
    let nid = nidFromMRZ(mrz.personalNo, mrz.dob);
    // The personal number is verified when, with its own check digit, the
    // whole line's composite digit agrees. That holds even when the faint
    // right-hand end misread the check digit itself. The printed number is
    // tested the same way, so whichever one the composite accepts wins.
    const compositeOk = (pnField) => {
      const l2 = mrz.l2 || '';
      if (l2.length !== 44) return false;
      const f = pnField.padEnd(14, '<').slice(0, 14);
      const cd = mrzCheckDigit(f);
      return mrzCheckDigit(l2.slice(0, 10) + l2.slice(13, 20) + l2.slice(21, 28) + f + cd) === l2[43];
    };
    let pnVerified = nid && compositeOk(String(mrz.personalNo || '').replace(/\D/g, ''));
    const printedNid = String(mrz.citizenId || '').replace(/\D/g, '');
    if (!pnVerified && /^\d{10}$/.test(printedNid) && compositeOk(printedNid)) { nid = printedNid; pnVerified = true; }
    if (pnVerified && nid) mrz.nidVerified = true;
    if (nid && (!mrz.citizenId || (pnVerified && mrz.citizenId !== nid))) {
      if (mrz.citizenId) mrz.printedNotes.push(`national ID: printed "${mrz.citizenId}" replaced by the check-digit-verified MRZ number`);
      else mrz.printedNotes.push('national ID reconstructed from MRZ');
      mrz.citizenId = nid;
    }
  }
  fixIssueDate(mrz, printed);

  // A two-page scan with the data page on TOP leaves the reverse page BELOW
  // the MRZ, where the pass above never looks. If there is a substantial
  // region under the band, read it for the family and address fields.
  if (band && band.bot < 0.70) {
    const missing = PRINTED_KEYS.filter(k => !mrz[k] &&
      ['fthrname', 'mother_name', 'spouse_name', 'pres_add1', 'pincode', 'mobile'].includes(k));
    if (missing.length) {
      const below = await readPrintedFields(canvas, {
        ...opts, region: { top: Math.min(0.95, band.bot + 0.01), bot: 1.0 },
        status: 'Reading the page below the code lines…', hints: {}
      });
      for (const k of missing) if (below[k]) { mrz[k] = below[k]; mrz.printedNotes.push(`${k} read from the page below the MRZ`); }
      if (below.spouse_name && !mrz.spouse_name) mrz.spouse_name = below.spouse_name;
    }
  }

  // Address and parents live on the REVERSE of the data page. If this is a
  // multi-page scan, the remaining fields are very likely on page 2.
  if (pdf && pdf.numPages > 1) {
    const missing = PRINTED_KEYS.filter(k => !mrz[k] &&
      ['pobTown', 'fthrname', 'mother_name', 'spouse_name', 'citizenId', 'pres_add1', 'pincode', 'mobile'].includes(k));
    if (missing.length) {
      const extra = await readExtraPages(pdf, missing, { ...opts, skipPage: bioPage });
      for (const [k, v] of Object.entries(extra)) if (!mrz[k]) mrz[k] = v;
    }
  }

  // Tell the caller what genuinely could not be found, so the UI can say so
  // instead of silently presenting empty boxes.
  mrz.notFound = PRINTED_KEYS.filter(k => !mrz[k]);
  mrz.review = buildReview(mrz, srcWidth);
  diagFinal(mrz, printed);
  if (mrz.review.length) diag('REVIEW: ' + mrz.review.map(r => `${r.key} (${r.reason})`).join('; '));
  mrz._diag = diagText();
  return mrz;
}

// Which fields a human should glance at before the form is submitted, and
// why. Anything the reader had to infer, snap, rescue or reconstruct — or
// could not find — is listed. A field read plainly under its own label from a
// verified zone is not. This is what makes unattended, high-volume use safe:
// the operator checks the flagged boxes, not all forty.
function buildReview(mrz, sourceWidth) {
  // A field is flagged only when there is a concrete reason to doubt it. A
  // value confirmed by a check digit, by the MRZ, by the 5/10-year validity
  // rule or by two independent readings agreeing is not flagged — so the
  // operator's attention goes to the few boxes that actually need it.
  const review = [];
  const add = (key, reason) => { if (!review.some(r => r.key === key)) review.push({ key, reason }); };
  // A missing spouse is the normal case for an unmarried applicant.
  for (const k of (mrz.notFound || [])) if (k !== 'spouse_name' && k !== 'passPlace') add(k, 'not found on the document');
  for (const k of (mrz.unverified || [])) add(k, 'MRZ check digit did not verify');
  for (const k of (mrz.corrected || [])) add(k, 'the MRZ needed a repair to pass its check digit — check it');
  if (!mrz.namesConfirmed) {
    if (mrz.surname) add('surname', 'name could not be confirmed against the MRZ line');
    if (mrz.givenName) add('givenName', 'name could not be confirmed against the MRZ line');
  }
  if (!mrz.surname) add('surname', 'surname could not be read');
  if (!mrz.givenName) add('givenName', 'this passport shows no given name (single-name holder) — the visa form may still require one');
  if (mrz.issueDateDerived) add('passDate', 'issue date not readable — derived from the expiry date (5/10-year rule)');
  if (mrz.citizenId && !mrz.nidVerified) add('citizenId', 'national ID not confirmed by the MRZ');
  if (mrz.pobTown && !KNOWN_PLACES.has(String(mrz.pobTown).toUpperCase())) add('pobTown', 'place of birth is not a known district');
  const ag = mrz._agree || {};
  const label = { fthrname: "father's name", mother_name: "mother's name", spouse_name: "spouse's name", pres_add1: 'address', pincode: 'postcode', mobile: 'phone number' };
  for (const k of ['fthrname', 'mother_name', 'spouse_name', 'pres_add1', 'pincode', 'mobile']) {
    if (!mrz[k]) continue;
    const a = ag[k];
    if (!mrz._textLayer && (!a || a.agree < 2)) add(k, `${label[k]} was read only once — check it`);
  }
  for (const n of (mrz.printedNotes || [])) {
    if (/derived from|did not match|discarded/.test(n)) {
      const m = n.match(/^(\w+):/);
      if (m && m[1] !== 'spouse_name') add(m[1], n);
    }
  }
  if (sourceWidth && sourceWidth < 900) {
    for (const k of ['fthrname', 'mother_name', 'pres_add1', 'givenName']) {
      add(k, `low-resolution image (${sourceWidth}px wide) — small print may be misread`);
    }
  }
  return review;
}

function diagFinal(mrz, printed) {
  diag('');
  diag('FINAL VALUES (source):');
  const notes = mrz.printedNotes || [];
  const src = (k) => {
    if (k === 'surname' || k === 'givenName') return notes.some(n => n.startsWith(k + ' taken')) ? 'printed' : 'MRZ';
    if (k === 'citizenId' && notes.some(n => n.includes('reconstructed'))) return 'MRZ (reconstructed)';
    if (['passNo', 'dob', 'passExpire', 'gender'].includes(k)) return mrz.source === 'text' ? 'MRZ (PDF text)' : 'MRZ';
    return mrz.source === 'text' ? 'PDF text' : 'printed OCR';
  };
  for (const k of ['surname', 'givenName', 'passNo', 'dob', 'passExpire', 'gender', ...PRINTED_KEYS]) {
    const v = mrz[k];
    const alt = (k === 'surname' || k === 'givenName') && printed && printed[k] && printed[k] !== v ? `   (printed read: "${printed[k]}")` : '';
    diag(`   ${k.padEnd(12)} ${v ? `"${v}"  [${src(k)}]` : '(blank)'}${alt}`);
  }
  if ((mrz.unverified || []).length) diag(`   unverified check digits: ${mrz.unverified.join(', ')}`);
}
