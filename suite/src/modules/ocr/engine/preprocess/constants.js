/**
 * Tunable constants for image quality measurement and preprocessing.
 *
 * These numbers decide whether the platform enhances a page, leaves it alone,
 * or refuses to read it. Each one is named and justified so that tuning is a
 * deliberate, reviewable act rather than an edit to a bare literal.
 */
/**
 * Analysis resolution for quality metrics. Every scale-sensitive measurement
 * (Laplacian variance above all) is taken at this size so that a 150 DPI and a
 * 600 DPI scan of the same sheet produce comparable numbers.
 */
export const QUALITY_ANALYSIS_MAX_DIM = 1200;
/**
 * Laplacian-variance reference. A crisp 300 DPI text scan measured at the
 * analysis resolution lands in the 150-600 range; a visibly blurred page lands
 * below 40. The half-way point of the normalization is placed at this value,
 * so 180 maps to a sharpness of 0.5.
 */
export const LAPLACIAN_REFERENCE = 180;
/**
 * RMS-contrast reference. A clean bitonal page has a luminance standard
 * deviation near 70; a washed-out photocopy near 20.
 */
export const CONTRAST_REFERENCE_STD = 70;
/**
 * Noise reference: the residual standard deviation, in grey levels, of a page
 * scanned on a consumer flatbed. Above roughly this the grain is visible.
 */
export const NOISE_REFERENCE_SIGMA = 9;
/** Blocks in the flattest quartile are used to estimate noise, not text edges. */
export const NOISE_FLAT_BLOCK_QUANTILE = 0.25;
export const NOISE_BLOCK_SIZE = 16;
/** Ink is this many grey levels below the paper. */
export const INK_MARGIN = 40;
/** A pixel this close to the paper level counts as pure background. */
export const BACKGROUND_TOLERANCE = 12;
/** Glare is brighter than the paper by this margin... */
export const GLARE_ABOVE_BACKGROUND = 18;
/** ...and never below this absolute level. */
export const GLARE_ABSOLUTE_MIN = 246;
/** A speck is not glare; a blown-out region covers at least this much page. */
export const GLARE_MIN_COMPONENT_FRACTION = 0.0004;
/** Shadow: broad illumination this far below the paper level. */
export const SHADOW_RATIO = 0.78;
/** Radius of the illumination estimate, as a fraction of the smaller side. */
export const ILLUMINATION_RADIUS_FRACTION = 1 / 16;
/**
 * Weights for the overall legibility score. They sum to 1. Sharpness dominates
 * because nothing recovers detail that was never captured; blankness is
 * deliberately *not* a term, because a blank page is perfectly legible and
 * simply has nothing on it.
 */
export const QUALITY_WEIGHTS = {
    sharpness: 0.3,
    contrast: 0.19,
    noise: 0.13,
    brightness: 0.09,
    glare: 0.09,
    shadow: 0.07,
    resolution: 0.06,
    /** Alignment: line-based recognizers lose accuracy on a skewed page. */
    alignment: 0.07,
};
/** Skew at or beyond this many degrees scores zero for alignment. */
export const SKEW_TOLERANCE_DEGREES = 10;
/** Luminance that scores best for OCR: light paper, not blown out. */
export const IDEAL_BRIGHTNESS = 0.78;
/** Brightness this far from ideal scores zero. */
export const BRIGHTNESS_TOLERANCE = 0.38;
/** DPI at which resolution stops contributing to the score. */
export const RESOLUTION_TARGET_DPI = 300;
// ---------------------------------------------------------------------------
// Text metrics
// ---------------------------------------------------------------------------
/**
 * Rough conversion from measured stroke width to scan resolution: body text
 * printed at 9-12pt has a stem roughly 1/100 inch wide, so a 3px stem implies
 * about 300 DPI. Accurate to about ±40%, which is why it is only a fallback
 * for images whose metadata carries no density.
 */
export const STROKE_PX_PER_100_DPI = 1;
/** Below this x-height OCR accuracy collapses regardless of engine. */
export const OCR_MIN_XHEIGHT_PX = 10;
/** Below this the page cannot be read responsibly at all. */
export const UNREADABLE_XHEIGHT_PX = 5;
// ---------------------------------------------------------------------------
// Operation triggers
// ---------------------------------------------------------------------------
/** Skew above this is worth correcting; below it, rotation costs more than it gains. */
export const DESKEW_TRIGGER_DEGREES = 0.35;
/** Skew estimates below this confidence are not acted on. */
export const DESKEW_MIN_CONFIDENCE = 0.35;
/**
 * Orientation is only corrected when the detector is at least this sure. The
 * upright/upside-down half of the decision rests on a few percent of ink
 * asymmetry, so the bar is set where a measured flip clears it and an
 * ambiguous page does not.
 */
export const ORIENTATION_MIN_CONFIDENCE = 0.4;
export const NOISE_TRIGGER = 0.35;
export const CONTRAST_TRIGGER = 0.45;
export const SHARPNESS_TRIGGER = 0.45;
export const GLARE_TRIGGER = 0.02;
export const SHADOW_TRIGGER = 0.08;
/** Illumination variation above this means the page needs flat-fielding. */
export const BACKGROUND_NORMALIZE_TRIGGER = 0.08;
/**
 * An operation is kept when it does not reduce the measured quality. A small
 * tolerance is allowed because the metric itself has noise, and because
 * binarization trades a little measured contrast for a lot of OCR accuracy.
 */
export const QUALITY_KEEP_TOLERANCE = 0.01;
// ---------------------------------------------------------------------------
// Unreadable thresholds
// ---------------------------------------------------------------------------
export const UNREADABLE_SHARPNESS = 0.1;
export const UNREADABLE_GLARE = 0.22;
export const UNREADABLE_MIN_DPI = 100;
export const UNREADABLE_OVERALL = 0.2;
/** A document quad whose corner sits this far outside the frame is cut off. */
export const CROPPED_CORNER_MARGIN = 0.01;
// ---------------------------------------------------------------------------
// Derivatives
// ---------------------------------------------------------------------------
/** Longest side of the reviewer-facing display image. */
export const DISPLAY_MAX_DIM = 1800;
/** JPEG quality for the display derivative; 82 is visually lossless for text. */
export const DISPLAY_JPEG_QUALITY = 82;
/** Longest side of the thumbnail. */
export const THUMBNAIL_MAX_DIM = 320;
export const THUMBNAIL_JPEG_QUALITY = 70;
// ---------------------------------------------------------------------------
// Enhancement parameters
// ---------------------------------------------------------------------------
/** CLAHE tile grid. Eight tiles per side is the usual compromise. */
export const CLAHE_TILES = 8;
/** Clip limit as a multiple of the average bin height in a tile histogram. */
export const CLAHE_CLIP_LIMIT = 2.5;
/** Sauvola's k. 0.34 is the value the original paper recommends for documents. */
export const SAUVOLA_K = 0.34;
/** Sauvola's R: the dynamic range of the standard deviation. */
export const SAUVOLA_R = 128;
/** Sauvola window as a multiple of the estimated text height. */
export const SAUVOLA_WINDOW_TEXT_MULTIPLE = 2;
/** Smallest usable Sauvola window. */
export const SAUVOLA_MIN_WINDOW = 15;
/** Unsharp masking radius, in pixels, for the conservative deblur. */
export const DEBLUR_SIGMA = 1;
/** Unsharp amount; above ~1.5 text starts to ring. */
export const DEBLUR_AMOUNT = 1.1;
/** Bilateral filter parameters for the strong denoise path. */
export const BILATERAL_RADIUS = 2;
export const BILATERAL_SPATIAL_SIGMA = 2;
export const BILATERAL_RANGE_SIGMA = 24;
/** Largest upscale factor we will ever apply. */
export const MAX_UPSCALE_FACTOR = 3;
/** Ceiling on the gain applied when lifting a shadow. */
export const MAX_SHADOW_GAIN = 2.2;
