import { describe, expect, it } from 'vitest';
import { segmentCpAnywhereNuclei } from '../src/segmentation/cp-anywhere';
import { measureCpAnywhereObjects } from '../src/features/cp-anywhere';

/** Real cp-anywhere WASM (vendored by scripts/setup-cp-anywhere.mjs, built
 * from a pinned WayScience/cp-anywhere commit), not a mock. A tiny bright
 * 2x2 square on a dark field has an exactly known answer: one object,
 * area 4, mean intensity equal to the square's own fill value — the same
 * oracle-style assertion this project uses elsewhere (core.test.ts etc.). */
describe('cp-anywhere nuclei segmentation (real WASM)', () => {
  it('segments one bright square on a dark background with the real otsu threshold', async () => {
    const width = 6,
      height = 6;
    const pixels = new Float64Array(width * height).fill(0.05);
    for (const [y, x] of [
      [2, 2],
      [2, 3],
      [3, 2],
      [3, 3],
    ])
      pixels[y! * width + x!] = 0.9;

    const result = await segmentCpAnywhereNuclei(pixels, width, height, {
      unclumpMethod: 'none',
      watershedMethod: 'none',
    });

    expect(result.objectCount).toBe(1);
    expect(result.threshold).toBeGreaterThan(0.05);
    expect(result.threshold).toBeLessThan(0.9);
    const labeled = [...result.labels].filter((v) => v > 0);
    expect(labeled).toHaveLength(4);
    expect(new Set(labeled)).toEqual(new Set([1]));
  });

  it('treats a perfectly flat image as a single whole-image object (real Otsu edge case)', async () => {
    const width = 4,
      height = 4;
    const pixels = new Float64Array(width * height).fill(0.3);
    const result = await segmentCpAnywhereNuclei(pixels, width, height, {
      unclumpMethod: 'none',
      watershedMethod: 'none',
    });
    // With zero intensity variance, Otsu's threshold lands exactly on the flat
    // value and every pixel is classified foreground as one connected region
    // — matching CellProfiler's own IdentifyPrimaryObjects on this edge case.
    expect(result.threshold).toBe(0.3);
    expect(result.objectCount).toBe(1);
    expect([...result.labels].every((v) => v === 1)).toBe(true);
  });

  it('rejects dimensions that do not match the pixel array', async () => {
    await expect(segmentCpAnywhereNuclei(new Float64Array(9), 3, 4)).rejects.toThrow(/dimensions/);
  });

  it('defaults to "auto" and records which real config it picked', async () => {
    const width = 6,
      height = 6;
    const pixels = new Float64Array(width * height).fill(0.05);
    for (const [y, x] of [
      [2, 2],
      [2, 3],
      [3, 2],
      [3, 3],
    ])
      pixels[y! * width + x!] = 0.9;
    const result = await segmentCpAnywhereNuclei(pixels, width, height);
    expect(result.objectCount).toBe(1);
    expect(result.autoSelected).toBeTruthy();
  });

  it('auto mode never throws on a low-distinct-value (binary) image, even though otsu3 alone does', async () => {
    const width = 8,
      height = 8;
    // Only two distinct intensity values: otsu3's three-class discretization
    // raises outright on this (real, reproduced constraint, not a guess) —
    // auto must skip that one candidate and still return a real result.
    const pixels = new Float64Array(width * height).fill(0.05);
    for (let y = 2; y < 5; y++) for (let x = 2; x < 5; x++) pixels[y * width + x] = 0.9;
    await expect(segmentCpAnywhereNuclei(pixels, width, height)).resolves.toMatchObject({
      objectCount: 1,
    });
    await expect(
      segmentCpAnywhereNuclei(pixels, width, height, { thresholdMethod: 'otsu3' }),
    ).rejects.toThrow(/3 classes/);
  });

  it('a concrete thresholdMethod is used as-is, with no autoSelected field', async () => {
    const width = 6,
      height = 6;
    const pixels = new Float64Array(width * height).fill(0.05);
    for (const [y, x] of [
      [2, 2],
      [2, 3],
      [3, 2],
      [3, 3],
    ])
      pixels[y! * width + x!] = 0.9;
    const result = await segmentCpAnywhereNuclei(pixels, width, height, {
      thresholdMethod: 'otsu',
      unclumpMethod: 'none',
      watershedMethod: 'none',
    });
    expect(result.autoSelected).toBeUndefined();
  });

  it('"robust-background" maps to the real Rust config key (robust_background), not a hyphenated one', async () => {
    const width = 8,
      height = 8;
    const pixels = new Float64Array(width * height).fill(0.05);
    for (let y = 2; y < 5; y++) for (let x = 2; x < 5; x++) pixels[y * width + x] = 0.3;
    for (let y = 5; y < 7; y++) for (let x = 5; x < 7; x++) pixels[y * width + x] = 0.95;
    await expect(
      segmentCpAnywhereNuclei(pixels, width, height, { thresholdMethod: 'robust-background' }),
    ).resolves.not.toThrow();
  });
});

describe('automatic segmentation-technique selection (scoreCpAnywhereSegmentation)', () => {
  it('rejects empty segmentations and unseparated whole-tile blobs outright', async () => {
    const { scoreCpAnywhereSegmentation } = await import('../src/segmentation/cp-anywhere');
    expect(scoreCpAnywhereSegmentation(new Uint32Array(16))).toBe(-Infinity);
    // One giant object covering > 50% of the tile: a failed/merged result,
    // not a real single-nucleus field.
    const wholeTileBlob = new Uint32Array(16).fill(1);
    expect(scoreCpAnywhereSegmentation(wholeTileBlob)).toBe(-Infinity);
  });

  it('scores evenly-sized, well-separated objects higher than one merged blob', async () => {
    const { scoreCpAnywhereSegmentation } = await import('../src/segmentation/cp-anywhere');
    // 4x4 tile: two separate 2x2 objects (areas 4 and 4 -- even sizes).
    const separated = Uint32Array.from([1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 2, 2, 0, 0, 2, 2]);
    // Same tile, but merged into one 4-pixel object plus noise elsewhere
    // isn't comparable 1:1, so compare against a wildly uneven split
    // instead: one 1-pixel object and one 7-pixel object (same total area,
    // high coefficient of variation).
    const uneven = Uint32Array.from([1, 0, 0, 0, 2, 2, 0, 0, 2, 2, 2, 2, 2, 0, 0, 0]);
    expect(scoreCpAnywhereSegmentation(separated)).toBeGreaterThan(
      scoreCpAnywhereSegmentation(uneven),
    );
  });

  // Real failure mode, reproduced against BioImage Archive S-BIAD1735
  // (DSB2018 nuclei): a candidate that fragments one real nucleus-sized
  // region into many small, near-uniform pieces used to outscore a
  // candidate finding fewer, correctly-sized (but less uniform) nuclei —
  // raw object count dominated the coefficient-of-variation penalty no
  // matter how implausible the fragments looked. log1p fixed that.
  it('does not let raw fragment count beat a smaller set of plausibly real, variably-sized nuclei', async () => {
    const { scoreCpAnywhereSegmentation } = await import('../src/segmentation/cp-anywhere');
    const makeAreas = (areas: number[]): Uint32Array => {
      const pixels: number[] = [];
      areas.forEach((area, i) => pixels.push(...Array(area).fill(i + 1)));
      return Uint32Array.from(pixels);
    };
    // The actual area distribution a mis-scored run produced: 29 small
    // fragments (one real nucleus shredded by over-aggressive watershed)
    // plus one real nucleus-sized object.
    const fragmented = makeAreas([
      20, 21, 22, 22, 25, 25, 27, 28, 31, 32, 34, 35, 39, 40, 47, 50, 52, 53, 54, 54, 55, 56, 71,
      92, 97, 97, 98, 101, 103, 522,
    ]);
    // A less-aggressive candidate on the same tile finding a handful of
    // real, moderately-varied nuclei instead.
    const plausible = makeAreas([320, 410, 480, 500, 560]);
    expect(scoreCpAnywhereSegmentation(plausible)).toBeGreaterThan(
      scoreCpAnywhereSegmentation(fragmented),
    );
  });

  // Real failure mode, reproduced against BioImage Archive S-BIAD3027: the
  // undeclumped baseline candidate ('otsu/none/none') was a single blob
  // covering the whole tile — classical thresholding found no real
  // foreground/background separation at all — yet every declump/watershed
  // candidate still scored finitely, because watershed conserves pixel
  // count and so always "succeeds" at carving that same undifferentiated
  // mask into some number of fragments. A perfectly flat image is the
  // same edge case in miniature: Otsu's threshold lands exactly on the
  // flat value, so every candidate (including the declumped ones, which
  // have no real intensity variation to seed multiple watershed basins
  // from) ends up as one whole-image object too.
  it("flags auto's pick as lowConfidence when the undeclumped baseline is one whole-tile blob", async () => {
    const width = 4,
      height = 4;
    const pixels = new Float64Array(width * height).fill(0.3);
    const result = await segmentCpAnywhereNuclei(pixels, width, height);
    expect(result.autoSelected).toBeTruthy();
    expect(result.lowConfidence).toBe(true);
  });

  it('does not flag lowConfidence for a real, already-separated result', async () => {
    const width = 6,
      height = 6;
    const pixels = new Float64Array(width * height).fill(0.05);
    for (const [y, x] of [
      [2, 2],
      [2, 3],
      [3, 2],
      [3, 3],
    ])
      pixels[y! * width + x!] = 0.9;
    const result = await segmentCpAnywhereNuclei(pixels, width, height);
    expect(result.lowConfidence).toBeUndefined();
  });
});

describe('cp-anywhere object/image feature measurement (real WASM)', () => {
  it('measures exact area and mean intensity on the same bright square', async () => {
    const width = 6,
      height = 6;
    const pixels = new Float64Array(width * height).fill(0.05);
    for (const [y, x] of [
      [2, 2],
      [2, 3],
      [3, 2],
      [3, 3],
    ])
      pixels[y! * width + x!] = 0.9;
    const seg = await segmentCpAnywhereNuclei(pixels, width, height, {
      unclumpMethod: 'none',
      watershedMethod: 'none',
    });

    const result = await measureCpAnywhereObjects(
      { DNA: pixels },
      width,
      height,
      'Cells',
      seg.labels,
      ['object_size_shape', 'object_intensity', 'image_intensity'],
    );

    expect(result.perObject.size).toBe(1);
    const object = result.perObject.get(1)!;
    expect(object.AreaShape_Area).toBe(4);
    expect(object.Intensity_MeanIntensity_DNA).toBe(0.9);
    // Image-level intensity, averaged over the whole 6x6 plane, not just the object.
    expect(result.image.Intensity_MeanIntensity_DNA).toBeCloseTo((0.05 * 32 + 0.9 * 4) / 36, 10);
  });

  it('keys per-object features by an arbitrary, sparse original label id', async () => {
    const width = 4,
      height = 4;
    const pixels = new Float64Array(width * height).fill(0.1);
    // Non-consecutive labels (e.g. real archive instance labels): 7 and 42,
    // not 1 and 2 — cp-anywhere's own measure() rejects these directly.
    const labels = Uint32Array.from([7, 7, 0, 0, 7, 7, 0, 0, 0, 0, 42, 42, 0, 0, 42, 42]);
    const result = await measureCpAnywhereObjects({ DNA: pixels }, width, height, 'Cells', labels, [
      'object_size_shape',
    ]);
    expect([...result.perObject.keys()].sort((a, b) => a - b)).toEqual([7, 42]);
    expect(result.perObject.get(7)!.AreaShape_Area).toBe(4);
    expect(result.perObject.get(42)!.AreaShape_Area).toBe(4);
  });

  it('rejects an image that does not match the declared dimensions', async () => {
    await expect(
      measureCpAnywhereObjects({ DNA: new Float64Array(9) }, 3, 4, 'Cells', new Uint32Array(12)),
    ).rejects.toThrow(/does not match/);
  });
});
