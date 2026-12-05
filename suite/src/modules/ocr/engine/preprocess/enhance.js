import { BILATERAL_RADIUS, BILATERAL_RANGE_SIGMA, BILATERAL_SPATIAL_SIGMA, CLAHE_CLIP_LIMIT, CLAHE_TILES, DEBLUR_AMOUNT, DEBLUR_SIGMA, GLARE_ABOVE_BACKGROUND, GLARE_ABSOLUTE_MIN, MAX_SHADOW_GAIN, MAX_UPSCALE_FACTOR, SAUVOLA_K, SAUVOLA_MIN_WINDOW, SAUVOLA_R, SAUVOLA_WINDOW_TEXT_MULTIPLE, } from './constants.js';
import { areaSum, backgroundLevel, boxBlur, integralImage, integralSquareImage, loadGray, median3, openImage, } from './raster.js';
const sharp = () => { throw new Error("sharp is Node-only and is never called in the browser build"); };
const Buffer = { from: () => { throw new Error("Buffer is Node-only and is never called in the browser build"); } };

/** Encode a grayscale plane as PNG. */
async function encodeGray(data, width, height) {
    return sharp(Buffer.from(data), { raw: { width, height, channels: 1 } })
        // Without an explicit colourspace sharp promotes a one-channel raw buffer
        // to sRGB, tripling every derivative for no benefit.
        .toColourspace('b-w')
        .png({ compressionLevel: 6 })
        .toBuffer();
}
/** Convert to 8-bit grayscale — the representation every later step assumes. */
export async function grayscale(input) {
    const gray = await loadGray(input, {});
    return {
        buffer: await encodeGray(gray.data, gray.width, gray.height),
        params: {},
        note: 'converted to 8-bit grayscale',
    };
}
/**
 * Remove sensor and scan grain. A median filter is the default because it
 * removes salt-and-pepper without touching stroke edges; the bilateral filter
 * is available for the smooth luminance noise a phone camera produces.
 */
export async function denoise(input, params = {}) {
    const gray = await loadGray(input, {});
    const method = params.method ?? 'median';
    if (method === 'median') {
        const filtered = median3(gray.data, gray.width, gray.height);
        return {
            buffer: await encodeGray(filtered, gray.width, gray.height),
            params: { method, radius: 1 },
            note: '3x3 median filter',
        };
    }
    const radius = params.radius ?? BILATERAL_RADIUS;
    const filtered = bilateralFilter(gray.data, gray.width, gray.height, radius);
    return {
        buffer: await encodeGray(filtered, gray.width, gray.height),
        params: { method, radius, spatialSigma: BILATERAL_SPATIAL_SIGMA, rangeSigma: BILATERAL_RANGE_SIGMA },
        note: `bilateral filter, radius ${radius}`,
    };
}
/**
 * Bilateral filtering: a Gaussian in space weighted by a Gaussian in intensity,
 * so pixels only average with pixels of similar brightness and edges survive.
 */
export function bilateralFilter(data, width, height, radius) {
    const out = new Uint8Array(data.length);
    const spatial = new Float64Array((radius * 2 + 1) * (radius * 2 + 1));
    let k = 0;
    for (let dy = -radius; dy <= radius; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
            spatial[k++] = Math.exp(-(dx * dx + dy * dy) / (2 * BILATERAL_SPATIAL_SIGMA ** 2));
        }
    }
    // Precomputed intensity kernel: 511 possible differences.
    const range = new Float64Array(511);
    for (let d = -255; d <= 255; d += 1) {
        range[d + 255] = Math.exp(-(d * d) / (2 * BILATERAL_RANGE_SIGMA ** 2));
    }
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const centre = data[y * width + x] ?? 0;
            let sum = 0;
            let weightSum = 0;
            let index = 0;
            for (let dy = -radius; dy <= radius; dy += 1) {
                const yy = y + dy;
                if (yy < 0 || yy >= height) {
                    index += radius * 2 + 1;
                    continue;
                }
                for (let dx = -radius; dx <= radius; dx += 1) {
                    const xx = x + dx;
                    const weightIndex = index++;
                    if (xx < 0 || xx >= width)
                        continue;
                    const value = data[yy * width + xx] ?? 0;
                    const weight = (spatial[weightIndex] ?? 0) * (range[value - centre + 255] ?? 0);
                    sum += value * weight;
                    weightSum += weight;
                }
            }
            out[y * width + x] = weightSum > 0 ? Math.round(sum / weightSum) : centre;
        }
    }
    return out;
}
/**
 * Unsharp masking. Deliberately conservative: over-sharpening text creates
 * ringing that OCR reads as extra strokes, which is worse than mild blur.
 */
export async function deblur(input, params = {}) {
    const radius = Math.max(1, Math.round(params.radius ?? DEBLUR_SIGMA));
    const amount = params.amount ?? DEBLUR_AMOUNT;
    const gray = await loadGray(input, {});
    const sharpened = unsharpMask(gray.data, gray.width, gray.height, radius, amount);
    return {
        buffer: await encodeGray(sharpened, gray.width, gray.height),
        params: { radius, amount },
        note: `unsharp mask, radius ${radius}, amount ${amount.toFixed(2)}`,
    };
}
/** A gentler unsharp pass used after binarization-free enhancement. */
export async function sharpen(input, params = {}) {
    const radius = Math.max(1, Math.round(params.radius ?? 1));
    const amount = params.amount ?? 0.6;
    const gray = await loadGray(input, {});
    const sharpened = unsharpMask(gray.data, gray.width, gray.height, radius, amount);
    return {
        buffer: await encodeGray(sharpened, gray.width, gray.height),
        params: { radius, amount },
        note: `edge sharpening, radius ${radius}, amount ${amount.toFixed(2)}`,
    };
}
export function unsharpMask(data, width, height, radius, amount) {
    // Two box passes approximate a Gaussian closely enough for an unsharp mask
    // and cost a fraction of a true separable Gaussian convolution.
    const blurred = boxBlur(boxBlur(data, width, height, radius), width, height, radius);
    const out = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i += 1) {
        const value = (data[i] ?? 0) + amount * ((data[i] ?? 0) - (blurred[i] ?? 0));
        out[i] = value < 0 ? 0 : value > 255 ? 255 : Math.round(value);
    }
    return out;
}
/**
 * Contrast-limited adaptive histogram equalization.
 *
 * A global stretch cannot help a page that is bright on one side and dim on
 * the other, which is the normal state of a photographed document. CLAHE
 * equalizes each tile separately, clips the histogram so noise in flat areas
 * is not amplified, and interpolates between tile mappings so no tile seams
 * appear.
 */
export async function contrastEnhance(input, params = {}) {
    const tiles = Math.max(2, Math.round(params.tiles ?? CLAHE_TILES));
    const clipLimit = params.clipLimit ?? CLAHE_CLIP_LIMIT;
    const gray = await loadGray(input, {});
    const result = clahe(gray.data, gray.width, gray.height, tiles, clipLimit);
    return {
        buffer: await encodeGray(result, gray.width, gray.height),
        params: { tiles, clipLimit },
        note: `CLAHE over ${tiles}x${tiles} tiles, clip limit ${clipLimit}`,
    };
}
export function clahe(data, width, height, tiles, clipLimit) {
    const tileWidth = Math.max(1, Math.floor(width / tiles));
    const tileHeight = Math.max(1, Math.floor(height / tiles));
    const maps = new Uint8Array(tiles * tiles * 256);
    for (let ty = 0; ty < tiles; ty += 1) {
        for (let tx = 0; tx < tiles; tx += 1) {
            const x0 = tx * tileWidth;
            const y0 = ty * tileHeight;
            const x1 = tx === tiles - 1 ? width : x0 + tileWidth;
            const y1 = ty === tiles - 1 ? height : y0 + tileHeight;
            const hist = new Int32Array(256);
            let count = 0;
            for (let y = y0; y < y1; y += 1) {
                for (let x = x0; x < x1; x += 1) {
                    hist[data[y * width + x] ?? 0] = (hist[data[y * width + x] ?? 0] ?? 0) + 1;
                    count += 1;
                }
            }
            if (count === 0)
                continue;
            // Clip and redistribute: the excess above the limit is spread evenly, so
            // total mass is preserved and flat regions are not blown up.
            const limit = Math.max(1, Math.floor((clipLimit * count) / 256));
            let excess = 0;
            for (let v = 0; v < 256; v += 1) {
                const value = hist[v] ?? 0;
                if (value > limit) {
                    excess += value - limit;
                    hist[v] = limit;
                }
            }
            const share = Math.floor(excess / 256);
            let remainder = excess - share * 256;
            for (let v = 0; v < 256; v += 1) {
                hist[v] = (hist[v] ?? 0) + share;
                if (remainder > 0) {
                    hist[v] = (hist[v] ?? 0) + 1;
                    remainder -= 1;
                }
            }
            let cumulative = 0;
            const base = (ty * tiles + tx) * 256;
            for (let v = 0; v < 256; v += 1) {
                cumulative += hist[v] ?? 0;
                maps[base + v] = Math.round((cumulative / count) * 255);
            }
        }
    }
    const out = new Uint8Array(data.length);
    for (let y = 0; y < height; y += 1) {
        // Position between tile centres, in tile units.
        const fy = Math.min(tiles - 1, Math.max(0, y / tileHeight - 0.5));
        const ty0 = Math.floor(fy);
        const ty1 = Math.min(tiles - 1, ty0 + 1);
        const wy = fy - ty0;
        for (let x = 0; x < width; x += 1) {
            const fx = Math.min(tiles - 1, Math.max(0, x / tileWidth - 0.5));
            const tx0 = Math.floor(fx);
            const tx1 = Math.min(tiles - 1, tx0 + 1);
            const wx = fx - tx0;
            const value = data[y * width + x] ?? 0;
            const m00 = maps[(ty0 * tiles + tx0) * 256 + value] ?? value;
            const m01 = maps[(ty0 * tiles + tx1) * 256 + value] ?? value;
            const m10 = maps[(ty1 * tiles + tx0) * 256 + value] ?? value;
            const m11 = maps[(ty1 * tiles + tx1) * 256 + value] ?? value;
            const top = m00 * (1 - wx) + m01 * wx;
            const bottom = m10 * (1 - wx) + m11 * wx;
            out[y * width + x] = Math.round(top * (1 - wy) + bottom * wy);
        }
    }
    return out;
}
/**
 * Flat-fielding: divide the page by a large-radius estimate of its own
 * illumination. This is the operation that fixes photographed documents —
 * shading, page curl and uneven desk lighting all disappear while stroke
 * contrast is preserved, because the estimate contains no stroke detail.
 */
export async function backgroundNormalize(input, params = {}) {
    const gray = await loadGray(input, {});
    const fraction = params.radiusFraction ?? 1 / 16;
    const radius = Math.max(6, Math.round(Math.min(gray.width, gray.height) * fraction));
    const illumination = boxBlur(gray.data, gray.width, gray.height, radius);
    const out = new Uint8Array(gray.data.length);
    for (let i = 0; i < gray.data.length; i += 1) {
        const local = illumination[i] ?? 1;
        // Guard against dividing by an all-but-black illumination estimate.
        const ratio = local > 8 ? (gray.data[i] ?? 0) / local : (gray.data[i] ?? 0) / 8;
        const value = ratio * 255;
        out[i] = value < 0 ? 0 : value > 255 ? 255 : Math.round(value);
    }
    return {
        buffer: await encodeGray(out, gray.width, gray.height),
        params: { radius, radiusFraction: fraction },
        note: `divided by a ${radius}px illumination estimate`,
    };
}
/**
 * Lift broad shadows without touching correctly-exposed areas. Unlike
 * background normalization this only ever brightens, so a page that is
 * partly shadowed keeps the tonality of its good half.
 */
export async function shadowReduce(input, params = {}) {
    const maxGain = params.maxGain ?? MAX_SHADOW_GAIN;
    const gray = await loadGray(input, {});
    const radius = Math.max(8, Math.round(Math.min(gray.width, gray.height) / 12));
    const illumination = boxBlur(gray.data, gray.width, gray.height, radius);
    const target = backgroundLevel(gray.data);
    const out = new Uint8Array(gray.data.length);
    let lifted = 0;
    for (let i = 0; i < gray.data.length; i += 1) {
        const local = Math.max(1, illumination[i] ?? 1);
        const gain = Math.min(maxGain, Math.max(1, target / local));
        if (gain > 1.02)
            lifted += 1;
        const value = (gray.data[i] ?? 0) * gain;
        out[i] = value > 255 ? 255 : Math.round(value);
    }
    return {
        buffer: await encodeGray(out, gray.width, gray.height),
        params: { maxGain, radius, targetLevel: target },
        note: `lifted ${((lifted / Math.max(1, gray.data.length)) * 100).toFixed(1)}% of the page toward the paper level`,
    };
}
/**
 * Replace blown-out specular highlights with an estimate of the surface under
 * them. This is inpainting-lite: seed the hole from a heavily blurred copy,
 * then diffuse from its boundary. It cannot recover text that the glare
 * destroyed — nothing can — but it stops a white blob from being read as paper
 * and lets the rest of the page threshold correctly.
 */
export async function glareReduce(input, params = {}) {
    const gray = await loadGray(input, {});
    const background = backgroundLevel(gray.data);
    const threshold = params.threshold ?? Math.max(GLARE_ABSOLUTE_MIN, background + GLARE_ABOVE_BACKGROUND);
    const iterations = params.iterations ?? 12;
    const mask = new Uint8Array(gray.data.length);
    let masked = 0;
    for (let i = 0; i < gray.data.length; i += 1) {
        if ((gray.data[i] ?? 0) >= threshold) {
            mask[i] = 1;
            masked += 1;
        }
    }
    if (masked === 0) {
        return {
            buffer: await encodeGray(gray.data, gray.width, gray.height),
            params: { threshold, iterations, maskedFraction: 0 },
            note: 'no saturated pixels to repair',
        };
    }
    const radius = Math.max(6, Math.round(Math.min(gray.width, gray.height) / 20));
    const seed = boxBlur(gray.data, gray.width, gray.height, radius);
    const working = Uint8Array.from(gray.data);
    for (let i = 0; i < working.length; i += 1) {
        if (mask[i] === 1)
            working[i] = seed[i] ?? background;
    }
    // Jacobi diffusion restricted to the hole: each masked pixel relaxes toward
    // the average of its neighbours, so the fill blends into the surroundings.
    const next = Uint8Array.from(working);
    for (let iteration = 0; iteration < iterations; iteration += 1) {
        for (let y = 0; y < gray.height; y += 1) {
            for (let x = 0; x < gray.width; x += 1) {
                const index = y * gray.width + x;
                if (mask[index] !== 1)
                    continue;
                let sum = 0;
                let count = 0;
                if (x > 0) {
                    sum += working[index - 1] ?? 0;
                    count += 1;
                }
                if (x < gray.width - 1) {
                    sum += working[index + 1] ?? 0;
                    count += 1;
                }
                if (y > 0) {
                    sum += working[index - gray.width] ?? 0;
                    count += 1;
                }
                if (y < gray.height - 1) {
                    sum += working[index + gray.width] ?? 0;
                    count += 1;
                }
                next[index] = count > 0 ? Math.round(sum / count) : (working[index] ?? 0);
            }
        }
        working.set(next);
    }
    return {
        buffer: await encodeGray(working, gray.width, gray.height),
        params: {
            threshold,
            iterations,
            maskedFraction: Number((masked / gray.data.length).toFixed(4)),
        },
        note: `repaired ${((masked / gray.data.length) * 100).toFixed(1)}% saturated pixels by diffusion from the local background`,
    };
}
/**
 * Sauvola adaptive thresholding.
 *
 * Otsu picks one threshold for the page and fails wherever the paper tone
 * changes; Sauvola computes a threshold per pixel from the local mean and
 * standard deviation, which is why it is the standard for documents. The
 * window is tied to the measured text height because a window smaller than a
 * glyph hollows out strokes and one much larger degenerates into a global
 * threshold.
 */
export async function binarize(input, params = {}) {
    const gray = await loadGray(input, {});
    const textHeight = params.textHeightPx ?? 0;
    const derived = Math.round(textHeight * SAUVOLA_WINDOW_TEXT_MULTIPLE);
    let window = params.window ?? Math.max(SAUVOLA_MIN_WINDOW, derived);
    if (window % 2 === 0)
        window += 1;
    const k = params.k ?? SAUVOLA_K;
    const out = sauvola(gray.data, gray.width, gray.height, window, k);
    return {
        buffer: await encodeGray(out, gray.width, gray.height),
        params: { window, k, R: SAUVOLA_R, textHeightPx: Number(textHeight.toFixed(1)) },
        note: `Sauvola threshold, ${window}px window (k=${k})`,
    };
}
export function sauvola(data, width, height, window, k) {
    const radius = Math.max(1, Math.floor(window / 2));
    const integral = integralImage(data, width, height);
    const integralSquares = integralSquareImage(data, width, height);
    const out = new Uint8Array(data.length);
    for (let y = 0; y < height; y += 1) {
        const y0 = Math.max(0, y - radius);
        const y1 = Math.min(height - 1, y + radius);
        for (let x = 0; x < width; x += 1) {
            const x0 = Math.max(0, x - radius);
            const x1 = Math.min(width - 1, x + radius);
            const count = (x1 - x0 + 1) * (y1 - y0 + 1);
            const sum = areaSum(integral, width, x0, y0, x1, y1);
            const sumSquares = areaSum(integralSquares, width, x0, y0, x1, y1);
            const mean = sum / count;
            const variance = Math.max(0, sumSquares / count - mean * mean);
            const stdDev = Math.sqrt(variance);
            const threshold = mean * (1 + k * (stdDev / SAUVOLA_R - 1));
            out[y * width + x] = (data[y * width + x] ?? 0) > threshold ? 255 : 0;
        }
    }
    return out;
}
/**
 * Lanczos upscaling. Interpolation adds no information, so this only ever runs
 * when the measured x-height is below the floor at which OCR engines start to
 * fail — under those conditions a larger, smoother glyph genuinely does read
 * better than a tiny one.
 */
export async function upscale(input, params) {
    const factor = Math.min(MAX_UPSCALE_FACTOR, Math.max(1, params.factor));
    const metadata = await openImage(input).metadata();
    const width = Math.round((metadata.width ?? 0) * factor);
    const height = Math.round((metadata.height ?? 0) * factor);
    const buffer = await openImage(input)
        .resize({ width, height, kernel: 'lanczos3', fit: 'fill' })
        .png({ compressionLevel: 6 })
        .toBuffer();
    return {
        buffer,
        params: { factor: Number(factor.toFixed(3)), width, height, kernel: 'lanczos3' },
        note: `upscaled ${factor.toFixed(2)}x with Lanczos-3 because glyphs were below the legibility floor`,
    };
}
