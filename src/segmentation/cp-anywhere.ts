import {
  extractObjects,
  type CpAnywhereTarget,
  type CpAnywhereThresholdMethod,
  type Pixels,
} from '../core';
import { normalizePercentile, type SegmentationOptions } from './index';
import { cpAnywhereWasm } from './cp-anywhere-wasm';

/** App-side 'auto' remains the fast legacy grid. 'autosegment' runs the
 * upstream WASM search directly, with no fallback to the grid. */
export const CP_ANYWHERE_SEGMENTATION_VERSION = 'cp-anywhere-0.0.8-nuclei-v4';
export const CP_ANYWHERE_COMPARTMENT_VERSION = 'cp-anywhere-0.0.8-compartments-v2';
export const CP_ANYWHERE_MEASUREMENT_VERSION = 'cp-anywhere-0.0.8-measure-v2';

type CpAnywhereConcreteThresholdMethod = Exclude<CpAnywhereThresholdMethod, 'auto' | 'autosegment'>;
export type CpAnywhereUnclumpMethod = 'none' | 'intensity' | 'shape';
export type CpAnywhereWatershedMethod = 'none' | 'intensity' | 'shape' | 'propagate';

export interface CpAnywhereOptions extends SegmentationOptions {
  /** 'auto' (default: tries several real configs below and keeps the best
   * by `scoreCpAnywhereSegmentation`), 'otsu' (cp-anywhere's own library
   * default), 'otsu3', 'manual' (with `threshold` as the manual value), or
   * 'robust-background'. */
  thresholdMethod?: CpAnywhereThresholdMethod;
  /** The paired cell-marker plane is required for non-nuclear targets. */
  target?: CpAnywhereTarget;
  cellPixels?: Pixels;
  /** Declumping touching nuclei. 'none' is cp-anywhere's own library
   * default (a clump stays one object); 'intensity' is CellProfiler's
   * commonly recommended nuclei setting. Ignored when thresholdMethod is
   * 'auto' (each grid candidate sets its own). */
  unclumpMethod?: CpAnywhereUnclumpMethod;
  /** Ignored when thresholdMethod is 'auto' (see unclumpMethod). */
  watershedMethod?: CpAnywhereWatershedMethod;
  /** Set > 0 to take control of object size yourself: cp-anywhere then uses
   * this as CellProfiler's "minimum diameter" (size filter and declump
   * smoothing scale) and the automatic size estimate below is not used.
   * 0 / unset means automatic. */
  minDiameter?: number;
  maxDiameter?: number;
  excludeBorderObjects?: boolean;
  /** Size of one pixel in micrometers, when the image is calibrated. cp-anywhere
   * then keeps its automatic nucleus-size estimate inside a plausible nucleus
   * range (6 to 30 micrometers), so the same field gives the same objects at
   * any pyramid level. */
  pixelSizeUm?: number;
}

/** One observation from cp-anywhere about the input or result (for example
 * raw counts outside its 0 to 1 range, or no background left after
 * thresholding). Diagnostic only; it never changed the labels. */
export interface CpAnywhereWarning {
  code: string;
  message: string;
  value?: number;
}

/** The object size cp-anywhere used for declumping, when one was set. */
export interface CpAnywhereSize {
  source: string;
  typicalDiameterPx: number;
  estimatedDiameterPx?: number;
  smoothingFilterSize: number;
  maximaSuppressionSize: number;
  minDiameter: number;
}

export interface CpAnywhereResult {
  labels: Uint32Array;
  objectCount: number;
  /** cp-anywhere's own observations about this run (see CpAnywhereWarning). */
  warnings?: CpAnywhereWarning[];
  /** The object size cp-anywhere used (estimated or given); undefined when
   * none was set (an explicit `minDiameter` was passed). */
  size?: CpAnywhereSize;
  /** The resolved threshold actually applied (useful to surface in the UI;
   * global scope only; null when AutoSegment returns no threshold). */
  threshold: number | null;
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

type ConcreteOptions = CpAnywhereOptions & {
  thresholdMethod: CpAnywhereConcreteThresholdMethod;
  /** Ask cp-anywhere to rescale raw counts into 0 to 1 first (see
   * needsIntensityScaling). */
  scaleIntensity?: boolean;
};

/** cp-anywhere (like CellProfiler) expects intensities in 0 to 1; its
 * threshold is limited to that range. A plane holding raw microscope counts
 * (above 1) must be rescaled first, or the threshold collapses to 1, every
 * pixel counts as foreground, and declumping shreds one big blob
 * (BioImage Archive S-BIAD1323: 19,000+ objects of about 8 pixels on a 512 px
 * tile). Planes already inside 0 to 1 are left alone so CellProfiler-exact
 * thresholds are unchanged. */
export function needsIntensityScaling(pixels: ArrayLike<number>): boolean {
  for (let i = 0; i < pixels.length; i++) if (pixels[i]! > 1 || pixels[i]! < 0) return true;
  return false;
}

function cpAnywhereConfigJson(options: ConcreteOptions): string {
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
  // Rescale raw counts by the same 1st to 99.8th percentile cut points the
  // StarDist path uses (cp-anywhere does it, so there is one implementation).
  if (options.scaleIntensity) {
    config.intensity_scale = 'percentile';
    config.intensity_percentile_low = 1;
    config.intensity_percentile_high = 99.8;
  }
  // Object size: unless the person set a minimum diameter, cp-anywhere
  // estimates the typical nucleus diameter from the plain threshold mask and
  // derives the declump smoothing, maxima suppression and speck filter from
  // it. Without any size, declumping splits at every local intensity peak.
  if (!((options.minDiameter ?? 0) > 0)) {
    config.size_auto = true;
    if (options.pixelSizeUm && options.pixelSizeUm > 0) config.pixel_size_um = options.pixelSizeUm;
  }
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
  options: ConcreteOptions,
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
    const warnings = JSON.parse(raw.warningsJson) as CpAnywhereWarning[];
    const size = raw.sizeJson ? (JSON.parse(raw.sizeJson) as CpAnywhereSize | null) : null;
    return {
      labels: Uint32Array.from(raw.labels),
      objectCount: raw.objectCount,
      threshold: raw.threshold,
      ...(warnings.length ? { warnings } : {}),
      ...(size ? { size } : {}),
    };
  } finally {
    raw.free();
  }
}

/** Convex-hull area of a set of pixel-corner points (Andrew's monotone chain
 * + shoelace). */
function convexHullArea(points: Array<[number, number]>): number {
  const sorted = [...new Set(points.map(([x, y]) => `${x},${y}`))]
    .map((key) => key.split(',').map(Number) as [number, number])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) return 0;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (input: Array<[number, number]>) => {
    const hull: Array<[number, number]> = [];
    for (const point of input) {
      while (hull.length >= 2 && cross(hull[hull.length - 2]!, hull[hull.length - 1]!, point) <= 0)
        hull.pop();
      hull.push(point);
    }
    hull.pop();
    return hull;
  };
  const ring = [...half(sorted), ...half([...sorted].reverse())];
  let twice = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i]!,
      [x2, y2] = ring[(i + 1) % ring.length]!;
    twice += x1 * y2 - x2 * y1;
  }
  return Math.abs(twice) / 2;
}

/** Pinch-free (convex-ish) lone objects are not clumps. Two touching nuclei
 * measure about 0.88 or lower here (a clear neck between them); one
 * ellipse-shaped nucleus measures about 0.96. */
const LONE_OBJECT_MIN_SOLIDITY = 0.9;
/** A lone object this large is more likely a blob filling the whole tile
 * (no real foreground/background split) than a nucleus with a margin. */
const LONE_OBJECT_MAX_TILE_FRACTION = 0.85;
/** Objects smaller than this fraction of the largest count as specks, not
 * as a second nucleus. */
const LONE_OBJECT_SPECK_FRACTION = 0.1;

/** True when `labels` holds exactly one real object (ignoring specks) that is
 * solid (no pinch that would suggest touching nuclei) and leaves visible
 * background around it. This is what an image cropped around a single nucleus
 * looks like: declumping/watershed has nothing to separate there and would
 * only carve the one nucleus into fragments (it scores well on count and
 * size uniformity, so the scoring step alone can't be trusted to refuse it). */
export function isLoneSolidObject(labels: Uint32Array, width: number, height: number): boolean {
  const areaByLabel = new Map<number, number>();
  for (const label of labels) if (label) areaByLabel.set(label, (areaByLabel.get(label) ?? 0) + 1);
  if (!areaByLabel.size) return false;
  const [largestLabel, largestArea] = [...areaByLabel.entries()].reduce((a, b) =>
    b[1] > a[1] ? b : a,
  );
  const real = [...areaByLabel.values()].filter(
    (area) => area >= largestArea * LONE_OBJECT_SPECK_FRACTION,
  );
  if (real.length !== 1) return false;
  if (largestArea / labels.length > LONE_OBJECT_MAX_TILE_FRACTION) return false;
  const corners: Array<[number, number]> = [];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (labels[y * width + x] !== largestLabel) continue;
      const edge =
        x === 0 ||
        y === 0 ||
        x === width - 1 ||
        y === height - 1 ||
        labels[y * width + x - 1] !== largestLabel ||
        labels[y * width + x + 1] !== largestLabel ||
        labels[(y - 1) * width + x] !== largestLabel ||
        labels[(y + 1) * width + x] !== largestLabel;
      if (edge) corners.push([x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]);
    }
  const hull = convexHullArea(corners);
  return hull > 0 && largestArea / hull >= LONE_OBJECT_MIN_SOLIDITY;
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
    const isBaseline =
      candidate.config.unclumpMethod === 'none' && candidate.config.watershedMethod === 'none';
    // An image cropped around one nucleus: the undeclumped mask already is
    // that nucleus, and declump/watershed could only fragment it (see
    // isLoneSolidObject). Keep the whole nucleus and skip the other candidates.
    if (isBaseline && isLoneSolidObject(result.labels, width, height))
      return { ...result, autoSelected: candidate.label };
    const score = scoreCpAnywhereSegmentation(result.labels);
    if (isBaseline && score === -Infinity) baselineDegenerate = true;
    if (!best || score > best.score) best = { result, score, label: candidate.label };
  }
  if (!best) throw lastError instanceof Error ? lastError : new Error(String(lastError));
  return {
    ...best.result,
    autoSelected: best.label,
    ...(baselineDegenerate ? { lowConfidence: true } : {}),
  };
}

type AutoSegmentOutcome = Record<CpAnywhereTarget, number[]> & {
  nucleus_threshold: number | null;
  cell_threshold: number | null;
};

interface AutoSegmentResponse {
  stage0: Record<string, { reasons: { detail: string }[] }>;
  selected_parameters: Record<string, string | number> | null;
  /** The chosen settings in a form `applyClassical` can replay. */
  configuration?: { parameters: Record<string, string | number | boolean> } & Record<
    string,
    unknown
  >;
  outcomes: Record<string, AutoSegmentOutcome>;
}

/** Whole-cell method used for the cells and cytoplasm targets. AutoSegment's
 * own blind search picks the cell method with a score that, once nuclei are
 * fixed, mostly rewards cell coverage near half the field; on BBBC007's ten
 * hand-outlined fields it chose a mix of methods and reached instance F1 0.38
 * against the hand outlines. Replaying the same search result with this fixed
 * method reaches 0.59 (nuclei unchanged). cp-anywhere 0.0.8's own notes report
 * the same fixed setting beating blind selection on four of five datasets. */
export const CP_ANYWHERE_CELL_METHOD = { method: 'propagation', logTransform: true } as const;

function encodeAutoSegmentPlane(pixels: Pixels) {
  const encoding =
    pixels instanceof Uint8Array
      ? 'u8'
      : pixels instanceof Uint16Array
        ? 'u16'
        : pixels instanceof Uint32Array
          ? 'u32'
          : 'f64';
  // Unsigned data is scaled by cp-anywhere. For floats with native counts,
  // the AutoSegment API has no intensity_scale option unlike manual IPO.
  const values = Array.from(
    encoding === 'f64' && needsIntensityScaling(pixels) && pixels.every(Number.isFinite)
      ? normalizePercentile(Float32Array.from(pixels)).map((p) => Math.max(0, Math.min(1, p)))
      : pixels,
  );
  return { encoding, values };
}

async function segmentWithUpstreamAuto(
  pixels: Pixels,
  width: number,
  height: number,
  options: CpAnywhereOptions,
): Promise<CpAnywhereResult> {
  const target = options.target ?? 'nuclei';
  const boundary = target === 'nuclei' ? undefined : options.cellPixels;
  if (target !== 'nuclei' && (!boundary || boundary === pixels))
    throw Error('AutoSegment requires a separate cell boundary channel');
  if (boundary) validate(boundary, width, height);
  const { autoClassical, applyClassical } = await cpAnywhereWasm();
  const nuclei = encodeAutoSegmentPlane(pixels);
  // AutoSegment requires both roles even if the caller only wants nuclei. Only
  // the nuclei target reuses DNA; its generated cells are never displayed.
  const cells = boundary ? encodeAutoSegmentPlane(boundary) : nuclei;
  const field = 'tile';
  const fieldInput = {
    id: field,
    rows: height,
    cols: width,
    nuclei: nuclei.values,
    cells: cells.values,
    nuclei_encoding: nuclei.encoding,
    cells_encoding: cells.encoding,
  };
  const result = JSON.parse(
    autoClassical(
      JSON.stringify({
        fields: [fieldInput],
        quality: {
          profile: {
            blur_scale: 0,
            flag: { name: 'Structural checks only', all: false, skip: false, criteria: [] },
          },
          minimum_accepted: 1,
        },
        pipelines: ['classical'],
        trials: 16,
        seed: 42,
        pixel_size_um: options.pixelSizeUm,
        nuclei_exclude_border: options.excludeBorderObjects ?? false,
      }),
    ),
  ) as AutoSegmentResponse;
  const outcome = result.outcomes[field];
  if (!outcome || !result.selected_parameters) {
    // Do not quietly switch algorithms or let a rejected tile abort sampling
    // on other tiles. Preserve upstream's reason when the quality gate has one.
    const reasons = [
      ...new Set(
        result.stage0[field]?.reasons.map(({ detail }) =>
          boundary ? detail : detail.replace("channel 'cells'", "channel 'nuclei'"),
        ),
      ),
    ];
    return {
      labels: new Uint32Array(pixels.length),
      objectCount: 0,
      threshold: null,
      autoSelected: 'AutoSegment/review-required',
      warnings: [
        {
          code: 'autosegment_review_required',
          message: `AutoSegment returned no ${target} masks. ${reasons.join(' ') || 'No candidate passed its checks.'} ${boundary ? 'Check the nuclear and cell boundary channels, or try a different tile.' : 'Try another channel, the pretrained model, or Fast Auto.'}`,
        },
      ],
    };
  }
  let selected: AutoSegmentOutcome = outcome;
  if (boundary && result.configuration) {
    // Keep the searched nuclei and cell settings; pin only the whole-cell method.
    const pinned = structuredClone(result.configuration);
    pinned.parameters.cells_method = CP_ANYWHERE_CELL_METHOD.method;
    pinned.parameters.cells_log_transform = CP_ANYWHERE_CELL_METHOD.logTransform;
    const replay = JSON.parse(
      applyClassical(JSON.stringify({ fields: [fieldInput], configuration: pinned })),
    ) as Record<string, AutoSegmentOutcome>;
    selected = replay[field] ?? outcome;
  }
  const labels = Uint32Array.from(selected[target]);
  const objects = extractObjects(labels, [], width, height, { x: 0, y: 0 });
  // Upstream size bounds are factors of an estimated size, not absolute px.
  // Apply the app's absolute diameter limits to the selected masks instead.
  const removed = new Set(
    objects
      .filter(({ area }) => {
        const diameter = Math.sqrt((4 * area) / Math.PI);
        return (
          diameter < (options.minDiameter ?? 0) || diameter > (options.maxDiameter ?? Infinity)
        );
      })
      .map(({ label }) => label),
  );
  if (removed.size)
    for (let i = 0; i < labels.length; i++) if (removed.has(labels[i]!)) labels[i] = 0;
  const p = result.selected_parameters;
  return {
    labels,
    objectCount: objects.length - removed.size,
    threshold: boundary ? selected.cell_threshold : selected.nucleus_threshold,
    autoSelected: boundary
      ? `AutoSegment/${target}/${selected === outcome ? p.cells_method : `${CP_ANYWHERE_CELL_METHOD.method}+log`}`
      : `AutoSegment/${p.nuclei_threshold}/${p.nuclei_unclump_method}/${p.nuclei_watershed_method}`,
  };
}

/** Runs cp-anywhere's IdentifyPrimaryObjects-equivalent on one 2D plane.
 * Pixels are cast to float64 (cp-anywhere's own numeric type); a plane holding
 * raw counts (anything outside 0 to 1) is rescaled by cp-anywhere itself
 * (see needsIntensityScaling). Defaults to `thresholdMethod: 'auto'` — see
 * this module's top comment for exactly what that does and does not do.
 * Unless `minDiameter` is set, cp-anywhere estimates nucleus size from the
 * image and uses it to scale declumping. */
export async function segmentCpAnywhereNuclei(
  pixels: Pixels,
  width: number,
  height: number,
  options: CpAnywhereOptions = {},
): Promise<CpAnywhereResult> {
  validate(pixels, width, height);
  const thresholdMethod = options.thresholdMethod ?? 'auto';
  if (thresholdMethod === 'autosegment')
    return segmentWithUpstreamAuto(pixels, width, height, options);
  const asFloat64 = pixels instanceof Float64Array ? pixels : Float64Array.from(pixels);
  const scaled = { ...options, scaleIntensity: needsIntensityScaling(asFloat64) };
  if (thresholdMethod === 'auto') return segmentCpAnywhereAuto(asFloat64, width, height, scaled);
  return identifyWithConcreteConfig(asFloat64, width, height, { ...scaled, thresholdMethod });
}
