import { clamp01 } from './types-shim.js';
import { inkMask, loadGray, otsuThreshold } from './raster.js';
/**
 * Skew and orientation estimation.
 *
 * Deskewing is the single preprocessing step with the largest measured effect
 * on OCR word accuracy, and it is also the easiest to get subtly wrong: an
 * estimator that is confidently off by half a degree makes line grouping worse
 * than doing nothing. So the estimate is made by maximizing the variance of the
 * horizontal projection — the classic, well-behaved criterion — and
 * cross-checked with a Hough transform whenever the answer is near the edge of
 * the search range.
 */
/** Analysis resolution: enough structure for text lines, cheap enough to sweep. */
const SKEW_ANALYSIS_MAX_DIM = 900;
/** Search range. Beyond this a page is not skewed, it is rotated. */
export const SKEW_SEARCH_DEGREES = 15;
/** Angular resolution of the sweep; finer than the 1 degree accuracy we claim. */
export const SKEW_SEARCH_STEP = 0.25;
/** Cap on ink pixels used for the sweep, so cost is bounded on dense pages. */
const MAX_INK_SAMPLES = 200_000;
/** A page with less ink than this has nothing to align. */
const MIN_INK_PIXELS = 200;
/**
 * Banding-score ratio between the two axes at which the axis decision is
 * certain. Real text pages measure around five.
 */
const AXIS_RATIO_FOR_CERTAINTY = 4;
/**
 * Scale applied to the line-band ink asymmetry. Upright text measures about
 * 0.04 away from the middle, so a factor of ten turns a genuine flip into a
 * confidence above the pipeline's action threshold while leaving an ambiguous
 * page below it.
 */
const FLIP_SENSITIVITY = 10;
/** Orientation is a heuristic; it never reports more certainty than this. */
const MAX_ORIENTATION_CONFIDENCE = 0.8;
/**
 * Floor added to the empty-row share in the banding score, so a page with no
 * completely blank rows still produces a comparable number on both axes.
 */
const EMPTY_SHARE_FLOOR = 0.05;
/** Hough cross-check range, wider than the projection sweep. */
const HOUGH_SEARCH_DEGREES = 45;
const HOUGH_STEP_DEGREES = 0.5;
const HOUGH_MAX_SAMPLES = 40_000;
/** The Hough answer only overrides the sweep when it is this much stronger. */
const HOUGH_OVERRIDE_RATIO = 1.25;
/** Estimate page skew from a file or buffer. */
export async function estimateSkew(input) {
    const gray = await loadGray(input, { maxDim: SKEW_ANALYSIS_MAX_DIM });
    return estimateSkewFromGray(gray);
}
/** The same estimate from pixels already in memory. */
export function estimateSkewFromGray(gray) {
    const threshold = otsuThreshold(gray.data);
    const mask = inkMask(gray.data, threshold);
    const points = sampleInk(mask, gray.width, gray.height, MAX_INK_SAMPLES);
    if (points.count < MIN_INK_PIXELS) {
        return {
            degrees: 0,
            confidence: 0,
            method: 'insufficient_ink',
            reason: `only ${points.count} ink pixels; skew cannot be measured`,
        };
    }
    const sweep = projectionSweep(points, gray.width, gray.height);
    const hough = houghDominantAngle(points, gray.width, gray.height);
    // The projection sweep cannot see beyond its own range. When Hough finds a
    // much stronger structure outside it, that is the real page angle.
    if (hough &&
        Math.abs(hough.degrees) > SKEW_SEARCH_DEGREES &&
        hough.strength > sweep.normalizedPeak * HOUGH_OVERRIDE_RATIO) {
        return {
            degrees: hough.degrees,
            confidence: clamp01(hough.confidence),
            method: 'hough',
            reason: `dominant line direction at ${hough.degrees.toFixed(2)}°, outside the ±${SKEW_SEARCH_DEGREES}° projection sweep`,
        };
    }
    const agreement = hough && Math.abs(hough.degrees - sweep.degrees) < 1 ? 0.15 : hough ? -0.05 : 0;
    return {
        degrees: sweep.degrees,
        confidence: clamp01(sweep.confidence + agreement),
        method: 'projection',
        reason: `projection variance peaks at ${sweep.degrees.toFixed(2)}°${hough ? `; Hough agrees within ${Math.abs(hough.degrees - sweep.degrees).toFixed(2)}°` : ''}`,
    };
}
function sampleInk(mask, width, height, limit) {
    let total = 0;
    for (let i = 0; i < mask.length; i += 1)
        total += mask[i] ?? 0;
    const stride = total > limit ? Math.ceil(total / limit) : 1;
    const capacity = Math.ceil(total / stride) + 1;
    const xs = new Float32Array(capacity);
    const ys = new Float32Array(capacity);
    let seen = 0;
    let kept = 0;
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            if ((mask[y * width + x] ?? 0) === 0)
                continue;
            if (seen++ % stride !== 0)
                continue;
            if (kept >= capacity)
                break;
            xs[kept] = x;
            ys[kept] = y;
            kept += 1;
        }
    }
    return { xs, ys, count: kept };
}
/**
 * Rotate the ink cloud through the search range and score each angle by the
 * sum of squares of its horizontal projection. Text lines pile up into narrow
 * bins exactly when the sampling axis is parallel to them, so the score peaks
 * at the true skew.
 */
function projectionSweep(points, width, height) {
    const centreX = width / 2;
    const centreY = height / 2;
    const span = Math.ceil(Math.hypot(width, height)) + 2;
    const offset = span; // bin index = round(p) + offset, p in [-span, span]
    const bins = new Float64Array(span * 2 + 1);
    const steps = Math.round((SKEW_SEARCH_DEGREES * 2) / SKEW_SEARCH_STEP) + 1;
    const scores = new Float64Array(steps);
    for (let s = 0; s < steps; s += 1) {
        const degrees = -SKEW_SEARCH_DEGREES + s * SKEW_SEARCH_STEP;
        const radians = (degrees * Math.PI) / 180;
        const sin = Math.sin(radians);
        const cos = Math.cos(radians);
        bins.fill(0);
        for (let i = 0; i < points.count; i += 1) {
            const x = (points.xs[i] ?? 0) - centreX;
            const y = (points.ys[i] ?? 0) - centreY;
            // Distance along the normal of a line rotated clockwise by `degrees`.
            const p = y * cos - x * sin;
            const index = Math.round(p) + offset;
            if (index >= 0 && index < bins.length)
                bins[index] = (bins[index] ?? 0) + 1;
        }
        let sumSquares = 0;
        for (let b = 0; b < bins.length; b += 1) {
            const v = bins[b] ?? 0;
            sumSquares += v * v;
        }
        scores[s] = sumSquares;
    }
    let bestIndex = 0;
    let best = -1;
    let sum = 0;
    let min = Number.POSITIVE_INFINITY;
    for (let s = 0; s < steps; s += 1) {
        const value = scores[s] ?? 0;
        sum += value;
        if (value < min)
            min = value;
        if (value > best) {
            best = value;
            bestIndex = s;
        }
    }
    const mean = sum / Math.max(1, steps);
    // Parabolic interpolation through the peak and its neighbours gives a result
    // finer than the sweep step without a finer (and slower) sweep.
    const left = scores[bestIndex - 1] ?? best;
    const right = scores[bestIndex + 1] ?? best;
    const denominator = left - 2 * best + right;
    const shift = denominator !== 0 ? (0.5 * (left - right)) / denominator : 0;
    const boundedShift = Math.max(-1, Math.min(1, shift));
    const degrees = -SKEW_SEARCH_DEGREES + (bestIndex + boundedShift) * SKEW_SEARCH_STEP;
    const range = best - min;
    const confidence = range > 0 ? clamp01((best - mean) / range) : 0;
    const normalizedPeak = mean > 0 ? best / mean : 0;
    return { degrees, confidence, normalizedPeak };
}
/**
 * A standard (rho, theta) Hough accumulator over the ink points. It is used as
 * a cross-check rather than the primary estimator because it responds to any
 * strong line — a table rule, a page border — where the projection criterion
 * responds specifically to the rhythm of text lines.
 */
function houghDominantAngle(points, width, height) {
    const stride = points.count > HOUGH_MAX_SAMPLES ? Math.ceil(points.count / HOUGH_MAX_SAMPLES) : 1;
    const centreX = width / 2;
    const centreY = height / 2;
    const maxRho = Math.ceil(Math.hypot(width, height) / 2) + 1;
    const rhoBins = maxRho * 2 + 1;
    const thetaSteps = Math.round((HOUGH_SEARCH_DEGREES * 2) / HOUGH_STEP_DEGREES) + 1;
    const accumulator = new Int32Array(thetaSteps * rhoBins);
    const sinTable = new Float64Array(thetaSteps);
    const cosTable = new Float64Array(thetaSteps);
    for (let t = 0; t < thetaSteps; t += 1) {
        // theta is the angle of the line's *normal*, offset by 90° so that index
        // `t` corresponds to a text-line angle of (-45 + t * step) degrees.
        const lineDegrees = -HOUGH_SEARCH_DEGREES + t * HOUGH_STEP_DEGREES;
        const normal = ((lineDegrees + 90) * Math.PI) / 180;
        sinTable[t] = Math.sin(normal);
        cosTable[t] = Math.cos(normal);
    }
    for (let i = 0; i < points.count; i += stride) {
        const x = (points.xs[i] ?? 0) - centreX;
        const y = (points.ys[i] ?? 0) - centreY;
        for (let t = 0; t < thetaSteps; t += 1) {
            const rho = x * (cosTable[t] ?? 0) + y * (sinTable[t] ?? 0);
            const index = t * rhoBins + Math.round(rho) + maxRho;
            if (index >= t * rhoBins && index < (t + 1) * rhoBins) {
                accumulator[index] = (accumulator[index] ?? 0) + 1;
            }
        }
    }
    // Score each angle by the energy of its rho histogram rather than a single
    // peak: a page of text is many parallel lines, not one strong one.
    let bestTheta = -1;
    let bestScore = -1;
    let sum = 0;
    for (let t = 0; t < thetaSteps; t += 1) {
        let energy = 0;
        for (let r = 0; r < rhoBins; r += 1) {
            const v = accumulator[t * rhoBins + r] ?? 0;
            energy += v * v;
        }
        sum += energy;
        if (energy > bestScore) {
            bestScore = energy;
            bestTheta = t;
        }
    }
    if (bestTheta < 0 || bestScore <= 0)
        return null;
    const mean = sum / thetaSteps;
    return {
        degrees: -HOUGH_SEARCH_DEGREES + bestTheta * HOUGH_STEP_DEGREES,
        strength: mean > 0 ? bestScore / mean : 0,
        confidence: clamp01((bestScore - mean) / bestScore),
    };
}
/**
 * Detect a quarter-turn page rotation from text-line statistics.
 *
 * Upright Latin text produces a strongly banded horizontal projection (rows of
 * ink separated by rows of paper) and a smooth vertical one; a sideways page is
 * the other way round. Distinguishing upright from upside-down is genuinely
 * harder — it relies on ink sitting above the middle of each line band because
 * x-height and ascenders outweigh descenders — so that half of the answer is
 * reported with a deliberately modest confidence.
 */
export async function detectOrientation(input) {
    const gray = await loadGray(input, { maxDim: SKEW_ANALYSIS_MAX_DIM });
    return detectOrientationFromGray(gray);
}
export function detectOrientationFromGray(gray) {
    const threshold = otsuThreshold(gray.data);
    const mask = inkMask(gray.data, threshold);
    let inkPixels = 0;
    for (let i = 0; i < mask.length; i += 1)
        inkPixels += mask[i] ?? 0;
    if (inkPixels < MIN_INK_PIXELS) {
        return { rotation: 0, confidence: 0, reason: 'not enough ink to judge orientation' };
    }
    const rows = projectionProfile(mask, gray.width, gray.height, 'rows');
    const columns = projectionProfile(mask, gray.width, gray.height, 'columns');
    const rowBanding = bandingScore(rows);
    const columnBanding = bandingScore(columns);
    const horizontalLines = rowBanding >= columnBanding;
    const profile = horizontalLines ? rows : columns;
    const asymmetry = bandAsymmetry(profile);
    const bandingRatio = Math.max(rowBanding, columnBanding) / Math.max(1e-6, Math.min(rowBanding, columnBanding));
    const axisConfidence = clamp01((bandingRatio - 1) / AXIS_RATIO_FOR_CERTAINTY);
    // Upright Latin text puts more ink above the middle of each line band than
    // below it, because ascenders and the x-height core outweigh descenders. The
    // effect is real but small — a few percent of the band height — so it is
    // scaled up and then treated as the *only* evidence for a 180-degree flip.
    const flipped = asymmetry.centroid > 0.5;
    const flipConfidence = clamp01(Math.abs(asymmetry.centroid - 0.5) * FLIP_SENSITIVITY);
    let rotation;
    let confidence;
    if (horizontalLines) {
        rotation = flipped ? 180 : 0;
        // Turning a page the wrong way up is far worse than leaving it alone, so a
        // 180 verdict stands or falls on the asymmetry measurement alone.
        confidence = flipped ? flipConfidence : clamp01(Math.min(MAX_ORIENTATION_CONFIDENCE, axisConfidence));
    }
    else {
        rotation = flipped ? 270 : 90;
        // The page certainly needs a quarter turn; only its direction is uncertain.
        confidence = clamp01(Math.min(MAX_ORIENTATION_CONFIDENCE, axisConfidence * 0.6 + flipConfidence * 0.4));
    }
    return {
        rotation,
        confidence,
        reason: `${horizontalLines ? 'horizontal' : 'vertical'} text banding (${rowBanding.toFixed(2)} vs ${columnBanding.toFixed(2)}), line-band ink centroid at ${asymmetry.centroid.toFixed(3)}`,
    };
}
function projectionProfile(mask, width, height, axis) {
    const length = axis === 'rows' ? height : width;
    const other = axis === 'rows' ? width : height;
    const profile = new Float64Array(length);
    for (let a = 0; a < length; a += 1) {
        let count = 0;
        for (let b = 0; b < other; b += 1) {
            const index = axis === 'rows' ? a * width + b : b * width + a;
            count += mask[index] ?? 0;
        }
        profile[a] = count;
    }
    return profile;
}
/**
 * How strongly a projection is *banded*: text lines are separated by strips of
 * empty paper, so the projection taken along the lines swings between zero and
 * a peak, while the projection across them never reaches zero because every
 * column of a paragraph crosses some line. The product of relative spread and
 * empty share separates the two axes by a factor of about five on real text.
 */
function bandingScore(profile) {
    if (profile.length < 4)
        return 0;
    let sum = 0;
    for (let i = 0; i < profile.length; i += 1)
        sum += profile[i] ?? 0;
    const mean = sum / profile.length;
    if (mean <= 0)
        return 0;
    let variance = 0;
    let empty = 0;
    for (let i = 0; i < profile.length; i += 1) {
        const value = profile[i] ?? 0;
        variance += (value - mean) ** 2;
        if (value <= 0)
            empty += 1;
    }
    variance /= profile.length;
    const emptyShare = empty / profile.length;
    // The additive term keeps a page with no completely empty rows (a dense
    // form, say) from scoring exactly zero on both axes.
    return (Math.sqrt(variance) / mean) * (emptyShare + EMPTY_SHARE_FLOOR);
}
/**
 * Where the ink sits inside each text-line band, averaged over the page. For
 * upright Latin text this is above the middle (x-height plus ascenders beat
 * descenders); upside down it is below.
 */
function bandAsymmetry(profile) {
    let sum = 0;
    for (let i = 0; i < profile.length; i += 1)
        sum += profile[i] ?? 0;
    if (sum <= 0)
        return { centroid: 0.5, bands: 0 };
    let bands = 0;
    let weighted = 0;
    let weight = 0;
    let start = -1;
    const closeBand = (end) => {
        if (start < 0)
            return;
        const length = end - start;
        if (length >= 3) {
            let bandMass = 0;
            let bandMoment = 0;
            for (let i = start; i < end; i += 1) {
                const mass = profile[i] ?? 0;
                bandMass += mass;
                bandMoment += mass * ((i - start + 0.5) / length);
            }
            if (bandMass > 0) {
                bands += 1;
                weighted += bandMoment;
                weight += bandMass;
            }
        }
        start = -1;
    };
    // Bands are delimited by rows with *no* ink, so each band spans a line from
    // its ascenders to its descenders — the span whose asymmetry carries the
    // orientation signal.
    for (let i = 0; i < profile.length; i += 1) {
        if ((profile[i] ?? 0) > 0) {
            if (start < 0)
                start = i;
        }
        else {
            closeBand(i);
        }
    }
    closeBand(profile.length);
    return { centroid: weight > 0 ? weighted / weight : 0.5, bands };
}
