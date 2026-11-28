import type { Pixels } from '../core';
import { cpAnywhereWasm } from '../segmentation/cp-anywhere-wasm';

/** CellProfiler-compatible object/image feature measurement via cp-anywhere's
 * `measure()` — oracle-verified against real CellProfiler for size/shape,
 * object & image intensity, and neighbor families (see
 * WayScience/cp-anywhere docs/features.md). Texture, granularity,
 * colocalization and intensity-distribution are separate cp-anywhere calls
 * with their own config shapes and are not wrapped here yet. Works against
 * ANY label raster (archive-supplied, classical, model or cp-anywhere
 * segmentation alike) — measurement is independent of how objects were found.
 *
 * Wired into pipeline.ts's per-tile loop (every segmentation backend) as an
 * additive feature set alongside the existing per-channel means and
 * MorphEm's deep embeddings, not a replacement for either. */

export type CpAnywhereFeatureFamily =
  'object_size_shape' | 'object_intensity' | 'image_intensity' | 'neighbors';

export interface CpAnywhereMeasureResult {
  /** Feature values per object, keyed by the ORIGINAL label id in the
   * `labels` array you passed in — not cp-anywhere's own internal
   * consecutive-from-1 numbering, which this wrapper remaps to and from
   * transparently (`measure()` rejects non-consecutive label IDs). */
  perObject: Map<number, Record<string, number>>;
  /** Whole-image feature name -> value (only meaningful when `families`
   * includes 'image_intensity'; empty otherwise). */
  image: Record<string, number>;
}

/** `measure()` requires consecutive label IDs starting at 1 ("MeasureObjectSizeShape
 * on ... requires consecutive label IDs starting at 1"); real segmentation
 * output (archive instance labels especially) is routinely sparse. Remaps
 * transparently so every caller can pass whatever label numbering it has. */
function remapConsecutive(labels: Uint32Array): {
  remapped: Uint32Array;
  originalByIndex: number[];
} {
  const originalByIndex: number[] = [];
  const remapTo = new Map<number, number>();
  for (const label of labels) {
    if (!label || remapTo.has(label)) continue;
    remapTo.set(label, originalByIndex.push(label)); // 1-based: push() returns the new length
  }
  const remapped = new Uint32Array(labels.length);
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]!;
    if (label) remapped[i] = remapTo.get(label)!;
  }
  return { remapped, originalByIndex };
}

/** Measures one named object layer against one or more named image planes.
 * `labels` must be the same width*height as every plane in `images`
 * (cp-anywhere's own per-pixel row-major convention, matching this app's). */
export async function measureCpAnywhereObjects(
  images: Record<string, Pixels>,
  width: number,
  height: number,
  objectName: string,
  labels: Uint32Array,
  families: CpAnywhereFeatureFamily[] = ['object_size_shape', 'object_intensity'],
  imageId = 'image',
): Promise<CpAnywhereMeasureResult> {
  const names = Object.keys(images);
  if (!names.length) throw new Error('measureCpAnywhereObjects needs at least one named image');
  for (const [name, pixels] of Object.entries(images))
    if (pixels.length !== width * height)
      throw new Error(`Image "${name}" does not match ${width}x${height}`);
  if (labels.length !== width * height) throw new Error('Labels do not match image dimensions');
  const { remapped, originalByIndex } = remapConsecutive(labels);
  if (!originalByIndex.length) return { perObject: new Map(), image: {} };
  const { measure } = await cpAnywhereWasm();
  const flat = new Float64Array(names.length * width * height);
  names.forEach((name, i) => flat.set(Float64Array.from(images[name]!), i * width * height));
  const raw = measure(
    Uint32Array.of(height, width),
    names,
    flat,
    [objectName],
    remapped,
    undefined,
    imageId,
    families,
  );
  const parsed = JSON.parse(raw) as {
    features?: Record<string, Record<string, number[]>> & { Image?: Record<string, number> };
  };
  const columns = parsed.features?.[objectName] ?? {};
  const perObject = new Map<number, Record<string, number>>();
  originalByIndex.forEach((originalLabel, index) => {
    const row: Record<string, number> = {};
    for (const [feature, values] of Object.entries(columns)) row[feature] = values[index] ?? NaN;
    perObject.set(originalLabel, row);
  });
  return {
    perObject,
    // Image-level features land under the fixed scope key "Image" as plain
    // numbers, not per-object arrays (verified against cp-anywhere's real output).
    image: parsed.features?.Image ?? {},
  };
}
