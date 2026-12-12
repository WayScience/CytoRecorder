import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { needsIntensityScaling, segmentCpAnywhereNuclei } from '../src/segmentation/cp-anywhere';
import { cpAnywhereWasm } from '../src/segmentation/cp-anywhere-wasm';
import { pixelSizeMicrometers } from '../src/sources/metadata';
import { measureCpAnywhereObjects } from '../src/features/cp-anywhere';

/** Real cp-anywhere WASM (the `cp-anywhere` npm package), not a mock. A tiny bright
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

/** Small seeded generators so these fixtures are the same on every run. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

/** One textured, ellipse-shaped nucleus centred in a square crop with a dim
 * background — what a dataset of per-nucleus crops looks like. */
function nucleusCrop(size: number, rx: number, ry: number, texture: number, noise = 0.03) {
  const random = seededRandom(7),
    pixels = new Float64Array(size * size),
    spots = Array.from({ length: 7 }, () => ({
      x: size / 2 + (random() - 0.5) * rx * 1.2,
      y: size / 2 + (random() - 0.5) * ry * 1.2,
      sigma: 2 + random() * 3,
      amplitude: random(),
    }));
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = ((x - size / 2) / rx) ** 2 + ((y - size / 2) / ry) ** 2;
      let value = 0.04 + 0.01 * random();
      if (d < 1) {
        value = 0.45 + 0.15 * (1 - d) + noise * (random() - 0.5);
        for (const spot of spots)
          value +=
            texture *
            spot.amplitude *
            Math.exp(-((x - spot.x) ** 2 + (y - spot.y) ** 2) / (2 * spot.sigma ** 2));
      } else value += 0.25 * Math.exp(-(d - 1) * 6); // soft edge
      pixels[y * size + x] = value;
    }
  return pixels;
}

// Reported issue: on images that are already a crop of one nucleus (e.g. a
// DAPI-only dataset of per-nucleus crops), auto segmentation segmented parts
// of the nucleus instead of the whole nucleus. Declump/watershed fragments a
// lone nucleus, and the fragments out-scored the single correct object.
describe('single-nucleus crops stay one whole object', () => {
  for (const [name, size, rx, ry, texture, noise] of [
    ['small textured nucleus', 64, 14, 11, 0.3, 0.03],
    ['nucleus filling ~30% of the crop', 64, 22, 18, 0.3, 0.03],
    ['nucleus filling ~50% of the crop', 64, 28, 24, 0.4, 0.03],
    ['large elongated nucleus', 96, 30, 22, 0.5, 0.03],
    ['smooth nucleus with sensor noise', 64, 22, 18, 0, 0.03],
  ] as const) {
    it(`${name}`, async () => {
      const pixels = nucleusCrop(size, rx, ry, texture, noise);
      const result = await segmentCpAnywhereNuclei(pixels, size, size);
      expect(result.objectCount).toBe(1);
      expect(result.autoSelected).toBe('otsu/none/none');
      // The one object covers the whole nucleus, not a piece of it.
      const covered = [...result.labels].filter(Boolean).length;
      expect(covered / (Math.PI * rx * ry)).toBeGreaterThan(0.9);
      expect(covered / (Math.PI * rx * ry)).toBeLessThan(1.1);
    });
  }

  it('still splits two touching nuclei in the same crop', async () => {
    const size = 64,
      pixels = new Float64Array(size * size).fill(0.05);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        for (const cx of [20, 44]) {
          const d = Math.hypot(x - cx, y - 32);
          // Radius 12 discs whose edges just meet, bright centres, dimmer rim.
          if (d < 12) pixels[y * size + x] = Math.max(pixels[y * size + x], 0.9 - 0.5 * (d / 12));
        }
    const result = await segmentCpAnywhereNuclei(pixels, size, size);
    expect(result.objectCount).toBe(2);
  });

  it('isLoneSolidObject: solid one-object masks yes; pinched clumps, whole-tile blobs and empty masks no', async () => {
    const { isLoneSolidObject } = await import('../src/segmentation/cp-anywhere');
    const size = 40,
      mask = (inside: (x: number, y: number) => boolean) => {
        const labels = new Uint32Array(size * size);
        for (let y = 0; y < size; y++)
          for (let x = 0; x < size; x++) if (inside(x, y)) labels[y * size + x] = 1;
        return labels;
      };
    expect(
      isLoneSolidObject(
        mask((x, y) => Math.hypot(x - 20, y - 20) < 10),
        size,
        size,
      ),
    ).toBe(true);
    // Two discs meeting at a neck.
    expect(
      isLoneSolidObject(
        mask((x, y) => Math.hypot(x - 10, y - 20) < 8 || Math.hypot(x - 30, y - 20) < 8),
        size,
        size,
      ),
    ).toBe(false);
    expect(
      isLoneSolidObject(
        mask(() => true),
        size,
        size,
      ),
    ).toBe(false);
    expect(isLoneSolidObject(new Uint32Array(size * size), size, size)).toBe(false);
  });
});

/** A DAPI-like field: bright, textured, 14-unit-wide nuclei (some touching in
 * pairs) on a dim background, as raw 16-bit counts (nothing is within 0 to 1,
 * like a real microscope plane). The same field can be rendered at any
 * `pixelsPerUnit`, standing in for different pyramid levels. */
function nucleiField(pixelsPerUnit: number) {
  const random = seededRandom(11),
    extent = 420,
    centers: Array<[number, number]> = [];
  for (let row = 0; row < 5; row++)
    for (let col = 0; col < 5; col++)
      centers.push([45 + col * 80 + (random() - 0.5) * 24, 45 + row * 80 + (random() - 0.5) * 24]);
  // Three touching pairs: add a second nucleus 13 units from an existing one.
  for (const index of [3, 11, 19]) {
    const [x, y] = centers[index]!;
    centers.push([x + 13, y + 3]);
  }
  const spots = centers.map(() =>
      Array.from({ length: 5 }, () => ({
        dx: (random() - 0.5) * 9,
        dy: (random() - 0.5) * 9,
        amplitude: 0.5 + random(),
      })),
    ),
    size = Math.round(extent * pixelsPerUnit),
    pixels = new Float64Array(size * size),
    noise = seededRandom(5);
  for (let py = 0; py < size; py++)
    for (let px = 0; px < size; px++) {
      const x = px / pixelsPerUnit,
        y = py / pixelsPerUnit;
      let value = 300 + 60 * noise();
      centers.forEach(([cx, cy], i) => {
        const distance = Math.hypot(x - cx, y - cy);
        if (distance > 12) return;
        let nucleus = 4200 / (1 + Math.exp((distance - 7) / 0.8));
        for (const spot of spots[i]!)
          nucleus +=
            1400 *
            spot.amplitude *
            Math.exp(-((x - cx - spot.dx) ** 2 + (y - cy - spot.dy) ** 2) / (2 * 1.8 ** 2));
        value += nucleus * (distance < 7 ? 1 : 1 / (1 + Math.exp((distance - 7) / 0.8)) / 0.5 / 2);
      });
      pixels[py * size + px] = Math.round(value);
    }
  return { pixels, size, nuclei: centers.length };
}

describe('upstream AutoSegment', () => {
  it('returns the native result on a rectangular raw-count field', async () => {
    const width = 72,
      height = 48;
    const pixels = Uint16Array.from({ length: width * height }, (_, i) => {
      const d = Math.hypot((i % width) - 37, Math.floor(i / width) - 24);
      return d < 16 ? Math.round(28000 - 800 * d) : 600;
    });
    const result = await segmentCpAnywhereNuclei(pixels, width, height, {
      thresholdMethod: 'autosegment',
    });
    expect(result.autoSelected).toMatch(/^AutoSegment\//);
    expect(result.objectCount).toBe(1);
    expect(result.labels[24 * width + 37]).toBe(1);
    expect(result.labels[0]).toBe(0);
  });
  it('requests review without inventing objects on a flat field', async () => {
    const pixels = new Float64Array(64 * 64).fill(0.3);
    const result = await segmentCpAnywhereNuclei(pixels, 64, 64, {
      thresholdMethod: 'autosegment',
    });
    expect(result.objectCount).toBe(0);
    expect(result.labels.some(Boolean)).toBe(false);
    expect(result.warnings?.[0]?.message).toContain('leaving no background');
  });
});

// Real hand-outlined cells (BBBC007 crop, CC0; see tests/fixtures/bbbc007/README.md).
// AutoSegment's blind search picked `distance_n` here (instance F1 0.36 against the
// hand outlines); the pinned whole-cell method reaches 0.55. Floors leave margin
// below the measured values, so this fails if the pin stops being applied or breaks.
describe('AutoSegment whole cells on real hand-outlined data', () => {
  const load = (name: string) => {
    const file = readFileSync(new URL(`./fixtures/bbbc007/${name}.npy`, import.meta.url));
    const start = 10 + file.readUInt16LE(8);
    return file.buffer.slice(file.byteOffset + start, file.byteOffset + file.byteLength);
  };
  it('scores well against hand outlines with the pinned propagation + log method', async () => {
    const dna = new Uint8Array(load('dna'));
    const actin = new Uint8Array(load('actin'));
    const reference = new Int32Array(load('cells'));
    const result = await segmentCpAnywhereNuclei(dna, 128, 128, {
      thresholdMethod: 'autosegment',
      target: 'cells',
      cellPixels: actin,
    });
    expect(result.autoSelected).toBe('AutoSegment/cells/propagation+log');
    const wasm = await cpAnywhereWasm();
    const big = (values: ArrayLike<number>) => BigUint64Array.from(Array.from(values, BigInt));
    expect(wasm.instanceF1(big(result.labels), big(reference), 0.5)).toBeGreaterThan(0.5);
    expect(wasm.foregroundDice(big(result.labels), big(reference))).toBeGreaterThan(0.6);
  });
});

// Reported on BioImage Archive S-BIAD1323 (a DAPI field read at pyramid level
// 2): auto segmentation returned thousands of tiny objects instead of ~1000
// nuclei. Two causes: raw counts above 1 broke the Otsu threshold (it capped
// at 1, so everything was foreground), and declumping had no idea how big a
// nucleus is, so it split at every intensity peak. cp-anywhere (0.0.5) now
// does both itself: percentile rescaling and an estimated typical diameter.
describe('nucleus size drives auto segmentation', () => {
  it('asks for rescaling only when a plane holds raw counts outside 0 to 1', () => {
    expect(needsIntensityScaling(Float64Array.from([200, 400, 800, 25600]))).toBe(true);
    expect(needsIntensityScaling(Float32Array.from([-0.1, 0.5]))).toBe(true);
    expect(needsIntensityScaling(Float64Array.from([0, 0.25, 0.5, 1]))).toBe(false);
  });

  it("reports cp-anywhere's own size estimate and has no out-of-range warning after rescaling", async () => {
    const { pixels, size } = nucleiField(1);
    const result = await segmentCpAnywhereNuclei(pixels, size, size, { pixelSizeUm: 1 });
    expect(result.size?.source).toBe('estimated');
    // Nuclei here are ~14 units wide at 1 unit per pixel.
    expect(result.size!.typicalDiameterPx).toBeGreaterThan(10);
    expect(result.size!.typicalDiameterPx).toBeLessThan(20);
    expect(result.warnings?.some((w) => w.code === 'pixels_outside_threshold_range')).toBeFalsy();
  });

  it('an explicit minimum diameter turns the automatic size off', async () => {
    const { pixels, size } = nucleiField(1);
    const result = await segmentCpAnywhereNuclei(pixels, size, size, { minDiameter: 8 });
    expect(result.size).toBeUndefined();
  });

  it('reads the pixel size in micrometers from NGFF units', () => {
    expect(pixelSizeMicrometers('micrometer', 1.376)).toBeCloseTo(1.376);
    expect(pixelSizeMicrometers('nanometer', 650)).toBeCloseTo(0.65);
    expect(pixelSizeMicrometers('millimeter', 0.001)).toBeCloseTo(1);
    expect(pixelSizeMicrometers('pixel', 1)).toBeUndefined();
    expect(pixelSizeMicrometers(undefined, 1)).toBeUndefined();
    expect(pixelSizeMicrometers('micrometer', 0)).toBeUndefined();
  });

  for (const pixelsPerUnit of [0.5, 1, 2]) {
    it(`finds about one object per nucleus at ${pixelsPerUnit} px per unit, with or without the pixel size`, async () => {
      const { pixels, size, nuclei } = nucleiField(pixelsPerUnit);
      for (const options of [{}, { pixelSizeUm: 1 / pixelsPerUnit }]) {
        const result = await segmentCpAnywhereNuclei(pixels, size, size, options);
        // Raw counts must not collapse the threshold to 1 (everything foreground).
        expect(result.lowConfidence).toBeUndefined();
        const areas = new Map<number, number>();
        for (const label of result.labels) if (label) areas.set(label, (areas.get(label) ?? 0) + 1);
        // Within 15% of the true count, not thousands of fragments.
        expect(result.objectCount).toBeGreaterThanOrEqual(Math.floor(nuclei * 0.85));
        expect(result.objectCount).toBeLessThanOrEqual(Math.ceil(nuclei * 1.15));
        // No crowd of tiny pieces: nearly every object is nucleus-sized
        // (a 14-unit nucleus covers ~150 units^2).
        const unitsSquared = 1 / pixelsPerUnit ** 2,
          small = [...areas.values()].filter((area) => area * unitsSquared < 40).length;
        expect(small).toBeLessThanOrEqual(Math.ceil(nuclei * 0.1));
      }
    });
  }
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
