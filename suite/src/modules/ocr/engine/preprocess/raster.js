/**
const sharp = () => { throw new Error("sharp is Node-only and is never called in the browser build"); };
const Buffer = { from: () => { throw new Error("Buffer is Node-only and is never called in the browser build"); } };

 * Raw-pixel primitives shared by inspection and preprocessing.
 *
 * Everything in this file works on plain typed arrays so the algorithms above
 * it (quality metrics, skew, CLAHE, Sauvola, homography) are ordinary,
 * testable numeric code rather than a chain of opaque image-library calls.
 */
/** libvips refuses images above this pixel count by default; keep our own bound. */
export const MAX_ANALYSIS_PIXELS = 40_000_000;
/** sharp instance for an input, with the safety limits the platform wants. */
export function openImage(input) {
    return sharp(input, { limitInputPixels: MAX_ANALYSIS_PIXELS, failOn: 'error' });
}
/**
 * Load an image as 8-bit grayscale, optionally downsampled so that analysis
 * cost is bounded and — importantly — so that scale-sensitive metrics such as
 * Laplacian variance are comparable between a 150 DPI and a 600 DPI scan.
 */
export async function loadGray(input, opts = {}) {
    const pipeline = openImage(input);
    const metadata = await pipeline.metadata();
    const sourceWidth = metadata.width ?? 0;
    const sourceHeight = metadata.height ?? 0;
    if (sourceWidth <= 0 || sourceHeight <= 0) {
        throw new Error('Image has no usable dimensions.');
    }
    let target = pipeline.clone().removeAlpha().grayscale();
    let scale = 1;
    const maxDim = opts.maxDim;
    if (maxDim && Math.max(sourceWidth, sourceHeight) > maxDim) {
        scale = maxDim / Math.max(sourceWidth, sourceHeight);
        target = target.resize({
            width: Math.max(1, Math.round(sourceWidth * scale)),
            height: Math.max(1, Math.round(sourceHeight * scale)),
            fit: 'fill',
            kernel: 'lanczos3',
        });
    }
    const { data, info } = await target.raw().toBuffer({ resolveWithObject: true });
    return {
        data: new Uint8Array(data.buffer, data.byteOffset, data.length),
        width: info.width,
        height: info.height,
        sourceWidth,
        sourceHeight,
        scale: info.width / sourceWidth,
    };
}
/** Load an image as RGBA — the layout jsQR expects. */
export async function loadRgba(input, opts = {}) {
    const pipeline = openImage(input);
    const metadata = await pipeline.metadata();
    const sourceWidth = metadata.width ?? 0;
    const sourceHeight = metadata.height ?? 0;
    if (sourceWidth <= 0 || sourceHeight <= 0) {
        throw new Error('Image has no usable dimensions.');
    }
    let target = pipeline.clone().ensureAlpha();
    const scale = opts.scale ?? 1;
    if (scale !== 1) {
        target = target.resize({
            width: Math.max(1, Math.round(sourceWidth * scale)),
            height: Math.max(1, Math.round(sourceHeight * scale)),
            fit: 'fill',
            kernel: scale > 1 ? 'lanczos3' : 'cubic',
        });
    }
    const { data, info } = await target.raw().toBuffer({ resolveWithObject: true });
    return {
        data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length),
        width: info.width,
        height: info.height,
        sourceWidth,
        sourceHeight,
        scale: info.width / sourceWidth,
    };
}
/** Encode a grayscale buffer back to PNG bytes. */
export async function grayToPng(image) {
    return sharp(Buffer.from(image.data), {
        raw: { width: image.width, height: image.height, channels: 1 },
    })
        .toColourspace('b-w')
        .png({ compressionLevel: 6 })
        .toBuffer();
}
/** 256-bin histogram of an 8-bit channel. */
export function histogram(data) {
    const hist = new Int32Array(256);
    for (let i = 0; i < data.length; i += 1)
        hist[data[i] ?? 0] = (hist[data[i] ?? 0] ?? 0) + 1;
    return hist;
}
/**
 * Otsu's method: the threshold maximizing between-class variance. Used
 * everywhere a global binarization is good enough (skew, barcodes, contours).
 */
export function otsuThreshold(data) {
    const hist = histogram(data);
    const total = data.length;
    let sum = 0;
    for (let i = 0; i < 256; i += 1)
        sum += i * (hist[i] ?? 0);
    let sumBackground = 0;
    let weightBackground = 0;
    let best = 0;
    let bestVariance = -1;
    for (let t = 0; t < 256; t += 1) {
        weightBackground += hist[t] ?? 0;
        if (weightBackground === 0)
            continue;
        const weightForeground = total - weightBackground;
        if (weightForeground === 0)
            break;
        sumBackground += t * (hist[t] ?? 0);
        const meanBackground = sumBackground / weightBackground;
        const meanForeground = (sum - sumBackground) / weightForeground;
        const variance = weightBackground * weightForeground * (meanBackground - meanForeground) ** 2;
        if (variance > bestVariance) {
            bestVariance = variance;
            best = t;
        }
    }
    return best;
}
/** Ink mask: 1 where the pixel is darker than the threshold. */
export function inkMask(data, threshold) {
    const mask = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i += 1)
        mask[i] = (data[i] ?? 255) <= threshold ? 1 : 0;
    return mask;
}
/**
 * Modal luminance of the brightest cluster — the paper. Computed from the
 * histogram's upper half so that ink, which is a minority of pixels on any
 * readable page, cannot win the vote.
 */
export function backgroundLevel(data) {
    const hist = histogram(data);
    let best = 255;
    let bestCount = -1;
    for (let v = 128; v < 256; v += 1) {
        const count = hist[v] ?? 0;
        if (count > bestCount) {
            bestCount = count;
            best = v;
        }
    }
    // A page that is genuinely dark has no bright mode; fall back to the median.
    if (bestCount <= 0)
        return medianValue(hist, data.length);
    return best;
}
export function medianValue(hist, total) {
    let seen = 0;
    for (let v = 0; v < 256; v += 1) {
        seen += hist[v] ?? 0;
        if (seen >= total / 2)
            return v;
    }
    return 128;
}
export function percentileValue(hist, total, percentile) {
    const target = total * percentile;
    let seen = 0;
    for (let v = 0; v < 256; v += 1) {
        seen += hist[v] ?? 0;
        if (seen >= target)
            return v;
    }
    return 255;
}
export function meanAndStdDev(data) {
    let sum = 0;
    let sumSquares = 0;
    for (let i = 0; i < data.length; i += 1) {
        const v = data[i] ?? 0;
        sum += v;
        sumSquares += v * v;
    }
    const n = Math.max(1, data.length);
    const mean = sum / n;
    const variance = Math.max(0, sumSquares / n - mean * mean);
    return { mean, stdDev: Math.sqrt(variance) };
}
/**
 * Summed-area table over an 8-bit plane, in `(w+1) * (h+1)` layout so that a
 * window sum is four lookups regardless of window size. Sauvola thresholding
 * and the local-contrast passes both depend on this being O(1) per pixel.
 */
export function integralImage(data, width, height) {
    const stride = width + 1;
    const out = new Float64Array(stride * (height + 1));
    for (let y = 0; y < height; y += 1) {
        let rowSum = 0;
        for (let x = 0; x < width; x += 1) {
            rowSum += data[y * width + x] ?? 0;
            out[(y + 1) * stride + (x + 1)] = (out[y * stride + (x + 1)] ?? 0) + rowSum;
        }
    }
    return out;
}
/** Squared-value summed-area table, for local variance. */
export function integralSquareImage(data, width, height) {
    const stride = width + 1;
    const out = new Float64Array(stride * (height + 1));
    for (let y = 0; y < height; y += 1) {
        let rowSum = 0;
        for (let x = 0; x < width; x += 1) {
            const v = data[y * width + x] ?? 0;
            rowSum += v * v;
            out[(y + 1) * stride + (x + 1)] = (out[y * stride + (x + 1)] ?? 0) + rowSum;
        }
    }
    return out;
}
/** Sum over an inclusive rectangle of a summed-area table. */
export function areaSum(integral, width, x0, y0, x1, y1) {
    const stride = width + 1;
    const a = integral[y0 * stride + x0] ?? 0;
    const b = integral[y0 * stride + (x1 + 1)] ?? 0;
    const c = integral[(y1 + 1) * stride + x0] ?? 0;
    const d = integral[(y1 + 1) * stride + (x1 + 1)] ?? 0;
    return d - b - c + a;
}
/** Separable box blur with a summed-area table; radius is in pixels. */
export function boxBlur(data, width, height, radius) {
    if (radius < 1)
        return Uint8Array.from(data);
    const integral = integralImage(data, width, height);
    const out = new Uint8Array(data.length);
    for (let y = 0; y < height; y += 1) {
        const y0 = Math.max(0, y - radius);
        const y1 = Math.min(height - 1, y + radius);
        for (let x = 0; x < width; x += 1) {
            const x0 = Math.max(0, x - radius);
            const x1 = Math.min(width - 1, x + radius);
            const count = (x1 - x0 + 1) * (y1 - y0 + 1);
            out[y * width + x] = Math.round(areaSum(integral, width, x0, y0, x1, y1) / count);
        }
    }
    return out;
}
/** 3x3 median filter — the cheap, edge-preserving denoiser. */
export function median3(data, width, height) {
    const out = new Uint8Array(data.length);
    const window = new Uint8Array(9);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            let n = 0;
            for (let dy = -1; dy <= 1; dy += 1) {
                const yy = Math.min(height - 1, Math.max(0, y + dy));
                for (let dx = -1; dx <= 1; dx += 1) {
                    const xx = Math.min(width - 1, Math.max(0, x + dx));
                    window[n++] = data[yy * width + xx] ?? 0;
                }
            }
            // Insertion sort on nine elements beats any generic sort here.
            for (let i = 1; i < 9; i += 1) {
                const value = window[i] ?? 0;
                let j = i - 1;
                while (j >= 0 && (window[j] ?? 0) > value) {
                    window[j + 1] = window[j] ?? 0;
                    j -= 1;
                }
                window[j + 1] = value;
            }
            out[y * width + x] = window[4] ?? 0;
        }
    }
    return out;
}
/**
 * 8-connected component labelling with an explicit stack (recursion would blow
 * up on a full-page glare region). Returns per-component bounding boxes, which
 * is all any caller here needs.
 */
export function connectedComponents(mask, width, height) {
    const labels = new Int32Array(mask.length).fill(0);
    const components = [];
    const stack = [];
    let next = 1;
    for (let start = 0; start < mask.length; start += 1) {
        if ((mask[start] ?? 0) === 0 || (labels[start] ?? 0) !== 0)
            continue;
        const label = next++;
        stack.push(start);
        labels[start] = label;
        let area = 0;
        let minX = width;
        let minY = height;
        let maxX = 0;
        let maxY = 0;
        while (stack.length > 0) {
            const index = stack.pop() ?? 0;
            const x = index % width;
            const y = (index - x) / width;
            area += 1;
            if (x < minX)
                minX = x;
            if (x > maxX)
                maxX = x;
            if (y < minY)
                minY = y;
            if (y > maxY)
                maxY = y;
            for (let dy = -1; dy <= 1; dy += 1) {
                const yy = y + dy;
                if (yy < 0 || yy >= height)
                    continue;
                for (let dx = -1; dx <= 1; dx += 1) {
                    const xx = x + dx;
                    if (xx < 0 || xx >= width)
                        continue;
                    const n = yy * width + xx;
                    if ((mask[n] ?? 0) === 1 && (labels[n] ?? 0) === 0) {
                        labels[n] = label;
                        stack.push(n);
                    }
                }
            }
        }
        components.push({ label, area, minX, minY, maxX, maxY });
    }
    return { labels, components };
}
/** Bilinear sample of a grayscale plane at fractional coordinates. */
export function sampleBilinear(data, width, height, x, y, fallback = 255) {
    if (x < 0 || y < 0 || x > width - 1 || y > height - 1)
        return fallback;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(width - 1, x0 + 1);
    const y1 = Math.min(height - 1, y0 + 1);
    const fx = x - x0;
    const fy = y - y0;
    const p00 = data[y0 * width + x0] ?? fallback;
    const p10 = data[y0 * width + x1] ?? fallback;
    const p01 = data[y1 * width + x0] ?? fallback;
    const p11 = data[y1 * width + x1] ?? fallback;
    return p00 * (1 - fx) * (1 - fy) + p10 * fx * (1 - fy) + p01 * (1 - fx) * fy + p11 * fx * fy;
}
/** Bilinear sample of an interleaved multi-channel plane. */
export function sampleBilinearChannels(data, width, height, channels, x, y, out, outOffset, fallback = 255) {
    if (x < 0 || y < 0 || x > width - 1 || y > height - 1) {
        for (let c = 0; c < channels; c += 1)
            out[outOffset + c] = fallback;
        return;
    }
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(width - 1, x0 + 1);
    const y1 = Math.min(height - 1, y0 + 1);
    const fx = x - x0;
    const fy = y - y0;
    for (let c = 0; c < channels; c += 1) {
        const p00 = data[(y0 * width + x0) * channels + c] ?? fallback;
        const p10 = data[(y0 * width + x1) * channels + c] ?? fallback;
        const p01 = data[(y1 * width + x0) * channels + c] ?? fallback;
        const p11 = data[(y1 * width + x1) * channels + c] ?? fallback;
        out[outOffset + c] = Math.round(p00 * (1 - fx) * (1 - fy) + p10 * fx * (1 - fy) + p01 * (1 - fx) * fy + p11 * fx * fy);
    }
}
