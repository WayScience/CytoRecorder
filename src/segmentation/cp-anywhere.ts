import type { Pixels } from '../core';
import type { SegmentationOptions } from './index';
import { cpAnywhereWasm } from './cp-anywhere-wasm';

/** Nuclei-centric segmentation via cp-anywhere's `identifyPrimaryObjects` —
 * the same oracle-verified CellProfiler-compatible core as the native/Python
 * build (see WayScience/cp-anywhere docs/segmentation-coverage.md: 100/100
 * fixtures exact in both native and this WASM build). cp-anywhere's own
 * WASM crate does not yet expose IdentifySecondaryObjects/TertiaryObjects
 * (whole-cell/cytoplasm segmentation): this module is nuclei-only until
 * that lands upstream.
 *
 * `thresholdMethod: 'auto'` (this module's default) is NOT upstream's
 * Python-only `cp_anywhere.autosegment` module — that is a much larger
 * five-stage system (image-quality gating, seeded random parameter search,
 * tuning/held-out splits, multiple segmentation pipelines including
 * StarDist/InstanSeg/SplineDist, HTML reporting) confirmed, as of this
 * writing, to still be Python-only with no WASM binding at all (verified
 * directly against the real `crates/cp_anywhere_wasm/src/lib.rs` export
 * list: only `identifyPrimaryObjects` and the `measure*` family). "Auto"
 * here is a small, honest, in-browser analogue built from that one real
 * primitive: it runs a short fixed grid of cp-anywhere's own documented
 * threshold/declump/watershed combinations and keeps the result that
 * scores best by `scoreCpAnywhereSegmentation` below — automatic technique
 * selection using cp-anywhere's real segmentation core, not a reimplementation
 * of its Python orchestration layer.
 *
 * Matches `segmentClassical`/`segmentModel`'s exact (pixels, width, height,
 * options) => Promise<...> shape so pipeline.ts's segmentation dispatch
 * (src/pipeline.ts) can call it as a drop-in fourth backend. */

export const CP_ANYWHERE_SEGMENTATION_VERSION = 'cp-anywhere-b762bcdffd18-nuclei-v1';
export const CP_ANYWHERE_MEASUREMENT_VERSION = 'cp-anywhere-b762bcdffd18-measure-v1';

export type CpAnywhereThresholdMethod = 'auto' | 'otsu' | 'otsu3' | 'manual' | 'robust-background';
type CpAnywhereConcreteThresholdMethod = Exclude<CpAnywhereThresholdMethod, 'auto'>;
export type CpAnywhereUnclumpMethod = 'none' | 'intensity' | 'shape';
export type CpAnywhereWatershedMethod = 'none' | 'intensity' | 'shape' | 'propagate';

export interface CpAnywhereOptions extends SegmentationOptions {
  /** 'auto' (default: tries several real configs below and keeps the best
   * by `scoreCpAnywhereSegmentation`), 'otsu' (cp-anywhere's own library
   * default), 'otsu3', 'manual' (with `threshold` as the manual value), or
   * 'robust-background'. */
  thresholdMethod?: CpAnywhereThresholdMethod;
  /** Declumping touching nuclei. 'none' is cp-anywhere's own library
   * default (a clump stays one object); 'intensity' is CellProfiler's
   * commonly recommended nuclei setting. Ignored when thresholdMethod is
   * 'auto' (each grid candidate sets its own). */
  unclumpMethod?: CpAnywhereUnclumpMethod;
  /** Ignored when thresholdMethod is 'auto' (see unclumpMethod). */
  watershedMethod?: CpAnywhereWatershedMethod;
  minDiameter?: number;
  maxDiameter?: number;
  excludeBorderObjects?: boolean;
}

export interface CpAnywhereResult {
  labels: Uint32Array;
  objectCount: number;
  /** The resolved threshold actually applied (useful to surface in the UI;
   * global scope only — this wrapper never requests adaptive scope). */
  threshold: number;
  /** Which concrete threshold/unclump/watershed combination 'auto' picked
   * (e.g. "otsu/intensity/intensity"); undefined when a concrete
   * thresholdMethod was requested directly (nothing to choose between). */
  autoSelected?: string;
  /** Set when 'auto' picked the least-bad of its fixed candidate grid, but
   * even that winner kept only a small fraction of the area simple
   * thresholding (no declump/watershed) found as foreground — a sign that
   * declumping/watershed is finding scattered intensity peaks inside one
   * undifferentiated region, not real nucleus boundaries, and none of
   * auto's threshold/declump/watershed combinations are a good fit for
   * this image (reproduced directly: BioImage Archive S-BIAD3027, where
   * simple thresholding covered 100% of the tile as one blob, and every
   * declump/watershed candidate then kept under 1% of that as "objects").
   * Undefined when a concrete thresholdMethod was requested directly, or
   * when the undeclumped baseline candidate itself failed to run. */
  lowConfidence?: boolean;
}

/** The real, named configurations 'auto' chooses between — cp-anywhere's
 * own documented threshold methods, paired with either no declumping
 * (cp-anywhere's own library default, a safe baseline for already
 * well-separated objects) or CellProfiler's commonly recommended
 * intensity-based declump (for genuinely touching nuclei). 'shape'-based
 * declumping is deliberately excluded from this automatic grid: measured
 * directly against this module's own test fixtures, it shredded two
 * clean, well-separated blobs into 17 fragments (areas 1 to 213 pixels)
 * where the real answer was 2 objects — a real, reproduced failure mode,
 * not a hypothetical one. 'shape' remains available as an explicit manual
 * choice (not blindly auto-selected) via unclumpMethod/watershedMethod.
 * Kept short and fixed (not a fitted/learned search) so every run stays
 * fast and reproducible. */
const AUTO_CANDIDATES: ReadonlyArray<{
  label: string;
  config: {
    thresholdMethod: CpAnywhereConcreteThresholdMethod;
    unclumpMethod: CpAnywhereUnclumpMethod;
    watershedMethod: CpAnywhereWatershedMethod;
  };
}> = [
  {
    label: 'otsu/none/none',
    config: { thresholdMethod: 'otsu', unclumpMethod: 'none', watershedMethod: 'none' },
  },
  {
    label: 'otsu/intensity/intensity',
    config: { thresholdMethod: 'otsu', unclumpMethod: 'intensity', watershedMethod: 'intensity' },
  },
  {
    label: 'otsu3/intensity/intensity',
    config: {
      thresholdMethod: 'otsu3',
      unclumpMethod: 'intensity',
      watershedMethod: 'intensity',
    },
  },
  {
    label: 'robust-background/intensity/intensity',
    config: {
      thresholdMethod: 'robust-background',
      unclumpMethod: 'intensity',
      watershedMethod: 'intensity',
    },
  },
];

/** Scores a segmentation by how plausible it looks as real, separated
 * nuclei, from pixel counts already in `labels` alone (no extra WASM
 * calls needed):
 * - Zero objects, or a single object covering most of the tile (an
 *   unseparated blob or a failed/degenerate threshold), scores -Infinity —
 *   a real failure mode to reject outright, not a borderline case.
 * - Otherwise rewards more objects (successful separation of what would
 *   otherwise be one clump), but sub-linearly (log1p, not the raw count):
 *   a candidate that shreds the tile into dozens of small, similarly-sized
 *   fragments (over-aggressive watershed/declump chewing through real
 *   nuclei, or noise) used to win outright on count alone, swamping the
 *   coefficient-of-variation penalty below no matter how implausible the
 *   result looked otherwise — reproduced directly against a real dataset
 *   (BioImage Archive S-BIAD1735, DSB2018 nuclei): the correct candidate's
 *   handful of real, variably-sized nuclei scored far below a candidate
 *   that fragmented the same tile into ~30 small, near-uniform pieces.
 *   log1p keeps "more objects, when they're genuinely plausible nuclei"
 *   as a real tie-breaker without letting raw fragment count alone decide.
 * - A LOW coefficient of variation of object area then still matters:
 *   real nuclei in one field are usually similar sizes, so wildly uneven
 *   areas across objects usually mean some touching nuclei merged while
 *   others over-split.
 * Note this cannot by itself detect "the undeclumped mask is one blob
 * covering the whole tile, and declump/watershed just carved that same
 * undifferentiated region into plausible-looking fragments" — watershed
 * conserves pixel count, so a result built that way looks just as
 * reasonable by count/uniformity as a real one (confirmed directly:
 * BioImage Archive S-BIAD3027). segmentCpAnywhereAuto below catches that
 * case separately, from the fixed grid's own undeclumped baseline
 * candidate, and flags the final pick's `lowConfidence` field instead.
 * This is a simple, transparent heuristic for picking among a short fixed
 * list of real configurations — not a trained classifier, and not
 * cp-anywhere's own Python Stage-0 image-quality gate or Stage-2 tuned
 * parameter search (see this module's top comment). For a specific image
 * where "auto" still disagrees with what you can see, the Settings panel's
 * own CP-anywhere Min/Max diameter fields apply directly inside cp-anywhere
 * (not just this scoring step) and are the more reliable fix: they discard
 * implausibly small or large objects from every candidate before scoring
 * even happens, calibrated to what you can actually see in your image. */
export function scoreCpAnywhereSegmentation(labels: Uint32Array): number {
  const areaByLabel = new Map<number, number>();
  for (const label of labels) if (label) areaByLabel.set(label, (areaByLabel.get(label) ?? 0) + 1);
  const areas = [...areaByLabel.values()];
  if (!areas.length) return -Infinity;
  const totalForeground = areas.reduce((a, b) => a + b, 0);
  if (areas.length === 1 && totalForeground / labels.length > 0.5) return -Infinity;
  const mean = totalForeground / areas.length;
  const variance = areas.reduce((a, b) => a + (b - mean) ** 2, 0) / areas.length;
  const coefficientOfVariation = Math.sqrt(variance) / mean;
  return Math.log1p(areas.length) - Math.min(coefficientOfVariation, 5) * 2;
}

function cpAnywhereConfigJson(
  options: CpAnywhereOptions & { thresholdMethod: CpAnywhereConcreteThresholdMethod },
): string {
  const threshold = options.thresholdMethod;
  const config: Record<string, unknown> = {
    threshold_method:
      threshold === 'otsu3'
        ? 'otsu_three_class'
        : threshold === 'robust-background'
          ? 'robust_background'
          : threshold,
    unclump_method: options.unclumpMethod ?? 'intensity',
    watershed_method: options.watershedMethod ?? 'intensity',
    min_diameter: options.minDiameter ?? options.minArea ?? 0,
    exclude_border_objects: options.excludeBorderObjects ?? false,
    // Without this, min_diameter/max_diameter are only a declump/watershed
    // smoothing-scale hint (CellProfiler's own IdentifyPrimaryObjects
    // behavior) and never actually discard anything — confirmed directly
    // against the real WASM build and the Rust source
    // (IdentifyPrimaryObjectsConfig::exclude_size). Harmless when left at
    // this wrapper's own defaults (min 0, max unbounded discards nothing).
    exclude_size: true,
  };
  // JSON has no Infinity literal (JSON.stringify(Infinity) === 'null', which
  // the Rust side rejects as an invalid f64) — omit the field entirely to
  // fall through to ConfigParams::default()'s own f64::INFINITY.
  const maxDiameter = options.maxDiameter ?? Infinity;
  if (Number.isFinite(maxDiameter)) config.max_diameter = maxDiameter;
  if (threshold === 'manual' && options.threshold !== undefined)
    config.threshold_value = options.threshold;
  return JSON.stringify(config);
}

function validate(pixels: Pixels, width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height !== pixels.length ||
    pixels.length > 16_777_216
  )
    throw new Error('Invalid image dimensions or pixel length (maximum 16 million pixels)');
}

async function identifyWithConcreteConfig(
  pixels: Float64Array,
  width: number,
  height: number,
  options: CpAnywhereOptions & { thresholdMethod: CpAnywhereConcreteThresholdMethod },
): Promise<CpAnywhereResult> {
  const { identifyPrimaryObjects } = await cpAnywhereWasm();
  const raw = identifyPrimaryObjects(
    pixels,
    height,
    width,
    undefined,
    cpAnywhereConfigJson(options),
  );
  try {
    return {
      labels: Uint32Array.from(raw.labels),
      objectCount: raw.objectCount,
      threshold: raw.threshold,
    };
  } finally {
    raw.free();
  }
}

async function segmentCpAnywhereAuto(
  pixels: Float64Array,
  width: number,
  height: number,
  options: CpAnywhereOptions,
): Promise<CpAnywhereResult> {
  let best: { result: CpAnywhereResult; score: number; label: string } | undefined;
  let lastError: unknown;
  // AUTO_CANDIDATES[0] is always the undeclumped/un-watershedded baseline
  // ('otsu/none/none'). If simple thresholding alone already fails the
  // single-blob check inside scoreCpAnywhereSegmentation below — i.e.
  // classical thresholding found no real foreground/background separation
  // at all, just one solid region spanning most of the tile — no
  // declump/watershed candidate derived from that same undifferentiated
  // mask can be trusted, even when its own post-split object count and
  // size uniformity happen to score well: watershed conserves pixel count,
  // so splitting one 100%-foreground blob always "succeeds" at producing
  // some number of plausible-looking fragments, regardless of whether real
  // nucleus structure is actually there to find (confirmed directly: on
  // BioImage Archive S-BIAD3027, the undeclumped mask covered the entire
  // tile, and every declump/watershed candidate then split that same mask
  // into a handful of small, similarly-sized, but ultimately arbitrary
  // fragments — not real nuclei).
  let baselineDegenerate = false;
  for (const candidate of AUTO_CANDIDATES) {
    let result: CpAnywhereResult;
    try {
      result = await identifyWithConcreteConfig(pixels, width, height, {
        ...options,
        ...candidate.config,
      });
    } catch (error) {
      // Some candidates have real preconditions this image may not meet
      // (e.g. otsu3's three-class discretization throws outright on an
      // image with fewer than 3 distinct intensity levels, such as a
      // simple binary mask) — skip that candidate rather than failing the
      // whole auto-selection run, since other candidates may still work.
      lastError = error;
      continue;
    }
    const score = scoreCpAnywhereSegmentation(result.labels);
    if (
      candidate.config.unclumpMethod === 'none' &&
      candidate.config.watershedMethod === 'none' &&
      score === -Infinity
    )
      baselineDegenerate = true;
    if (!best || score > best.score) best = { result, score, label: candidate.label };
  }
  if (!best) throw lastError instanceof Error ? lastError : new Error(String(lastError));
  return {
    ...best.result,
    autoSelected: best.label,
    ...(baselineDegenerate ? { lowConfidence: true } : {}),
  };
}

/** Runs cp-anywhere's IdentifyPrimaryObjects-equivalent on one 2D plane.
 * Pixels are cast to float64 (cp-anywhere's own numeric type); the plane
 * should already be normalized the same way the rest of this app's display
 * pipeline normalizes intensities, since Otsu-family thresholds are
 * scale-sensitive like CellProfiler's own. Defaults to `thresholdMethod:
 * 'auto'` — see this module's top comment for exactly what that does and
 * does not do. */
export async function segmentCpAnywhereNuclei(
  pixels: Pixels,
  width: number,
  height: number,
  options: CpAnywhereOptions = {},
): Promise<CpAnywhereResult> {
  validate(pixels, width, height);
  const asFloat64 = pixels instanceof Float64Array ? pixels : Float64Array.from(pixels);
  const thresholdMethod = options.thresholdMethod ?? 'auto';
  if (thresholdMethod === 'auto') return segmentCpAnywhereAuto(asFloat64, width, height, options);
  return identifyWithConcreteConfig(asFloat64, width, height, { ...options, thresholdMethod });
}
