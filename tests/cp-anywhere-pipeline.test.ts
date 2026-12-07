import { it, expect } from 'vitest';
import { runPipeline, cellRow } from '../src/pipeline';
import { DEFAULT_SETTINGS } from '../src/core';

it('samples real AutoSegment cell and cytoplasm masks from separate channels', async () => {
  const source = {
    metadata: {
      axes: [{ name: 'c' }, { name: 'y' }, { name: 'x' }],
      levels: [{ path: '0', scale: [1, 1, 1], translation: [0, 0, 0] }],
      channels: [
        { name: 'DNA', color: 'FFFFFF' },
        { name: 'Actin', color: 'FFFFFF' },
      ],
      labels: [],
      version: '0.4',
    },
    stats: { requests: 0, bytes: 0, cacheHits: 0, objects: [] },
    alignment: async () => ({
      axes: ['c', 'y', 'x'],
      shape: [2, 128, 128],
      scale: [1, 1, 1],
      translation: [0, 0, 0],
    }),
    readRegion: async (_level: number, { channel }: { channel: number }) =>
      Uint16Array.from({ length: 128 * 128 }, (_, i) => {
        const d = Math.hypot((i % 128) - 64, Math.floor(i / 128) - 64);
        const radius = channel === 0 ? 12 : 25;
        return d < radius ? Math.round(30000 - (10000 * d) / radius) : 600;
      }),
  };
  const settings = {
    ...DEFAULT_SETTINGS,
    channels: [0, 1],
    segmentChannel: 0,
    cpAnywhereCellChannel: '1',
    segmentation: 'cp-anywhere',
    cpAnywhereThreshold: 'autosegment',
    tile: 128,
    count: 1,
    minArea: 1,
    maxArea: 1_000_000,
  } as const;
  const run = (cpAnywhereTarget: 'nuclei' | 'cells' | 'cytoplasm') =>
    runPipeline(
      { ...settings, channels: [...settings.channels], cpAnywhereTarget },
      {
        source,
        signal: new AbortController().signal,
      },
    );
  const [nuclei, cells, cytoplasm] = await Promise.all([
    run('nuclei'),
    run('cells'),
    run('cytoplasm'),
  ]);
  expect(cells.cells).toHaveLength(1);
  expect(cytoplasm.cells).toHaveLength(1);
  expect(cells.cells[0]!.area).toBeGreaterThan(nuclei.cells[0]!.area);
  expect(cytoplasm.cells[0]!.area).toBeLessThan(cells.cells[0]!.area);
  const selected = cytoplasm.cells[0]!;
  expect(selected.mask[(64 - selected.crop.y) * selected.crop.width + 64 - selected.crop.x]).toBe(
    0,
  );
  expect(selected.cell_id).not.toBe(cells.cells[0]!.cell_id);
  expect(cellRow(selected).model_id).toContain('cytoplasm');
});

// Real end-to-end check that cp-anywhere segmentation and CP feature
// measurement are actually wired into runPipeline()/cellRow() — not just
// unit-tested in isolation against the WASM wrapper modules.
it('runs cp-anywhere nuclei segmentation and attaches CellProfiler features through the real pipeline', async () => {
  const source = {
    metadata: {
      axes: [{ name: 'y' }, { name: 'x' }],
      levels: [{ path: '0', scale: [1, 1], translation: [0, 0] }],
      channels: [],
      labels: [],
      version: '0.4',
    },
    stats: { requests: 0, bytes: 0, cacheHits: 0, objects: [] },
    alignment: async () => ({
      axes: ['y', 'x'],
      shape: [128, 128],
      scale: [1, 1],
      translation: [0, 0],
    }),
    readRegion: async () => {
      const p = new Uint16Array(128 * 128);
      // Two bright square blobs, well separated, well above an Otsu threshold.
      for (let y = 4; y < 12; y++) for (let x = 4; x < 12; x++) p[y * 128 + x] = 1000;
      for (let y = 80; y < 90; y++) for (let x = 80; x < 90; x++) p[y * 128 + x] = 1000;
      return p;
    },
  };
  const settings = {
    ...DEFAULT_SETTINGS,
    source: 'https://example.org/cp-anywhere',
    channels: [0],
    segmentChannel: 0,
    segmentation: 'cp-anywhere' as const,
    tile: 128,
    count: 1,
    target: 10,
    minArea: 1,
    maxArea: 1_000_000,
    cropSize: 16,
    padding: 0,
  };
  const result = await runPipeline(settings, {
    source,
    signal: new AbortController().signal,
  });
  expect(result.cells.length).toBeGreaterThanOrEqual(1);
  expect(result.model_id).toContain('cp-anywhere');
  for (const cell of result.cells) {
    expect(cell.segmentation_version).toContain('cp-anywhere');
    expect(cell.cp_features).toBeDefined();
    expect(cell.cp_features!.AreaShape_Area).toBeGreaterThan(0);
    expect(cell.cp_features_version).toContain('cp-anywhere');
    const row = cellRow(cell);
    expect(row.AreaShape_Area).toBe(cell.cp_features!.AreaShape_Area);
    expect(typeof row.cp_features_version).toBe('string');
  }
});

// CP features are computed for every segmentation backend, not only
// cp-anywhere's own nuclei output — measurement is independent of how the
// label raster was produced.
it('attaches CellProfiler features to classical-baseline segmentation too', async () => {
  const source = {
    metadata: {
      axes: [{ name: 'y' }, { name: 'x' }],
      levels: [{ path: '0', scale: [1, 1], translation: [0, 0] }],
      channels: [],
      labels: [],
      version: '0.4',
    },
    stats: { requests: 0, bytes: 0, cacheHits: 0, objects: [] },
    alignment: async () => ({
      axes: ['y', 'x'],
      shape: [128, 128],
      scale: [1, 1],
      translation: [0, 0],
    }),
    readRegion: async () => {
      const p = new Uint16Array(128 * 128);
      for (let y = 4; y < 12; y++) for (let x = 4; x < 12; x++) p[y * 128 + x] = 1000;
      return p;
    },
  };
  const settings = {
    ...DEFAULT_SETTINGS,
    source: 'https://example.org/cp-classical',
    channels: [0],
    segmentChannel: 0,
    segmentation: 'classical' as const,
    tile: 128,
    count: 1,
    target: 10,
    minArea: 1,
    maxArea: 1_000_000,
    cropSize: 16,
    padding: 0,
  };
  const result = await runPipeline(settings, {
    source,
    signal: new AbortController().signal,
  });
  expect(result.cells.length).toBeGreaterThanOrEqual(1);
  expect(result.cells[0]!.cp_features).toBeDefined();
  expect(result.cells[0]!.cp_features!.AreaShape_Area).toBeGreaterThan(0);
});

it('cpFeatures=false skips CellProfiler feature measurement entirely', async () => {
  const source = {
    metadata: {
      axes: [{ name: 'y' }, { name: 'x' }],
      levels: [{ path: '0', scale: [1, 1], translation: [0, 0] }],
      channels: [],
      labels: [],
      version: '0.4',
    },
    stats: { requests: 0, bytes: 0, cacheHits: 0, objects: [] },
    alignment: async () => ({
      axes: ['y', 'x'],
      shape: [128, 128],
      scale: [1, 1],
      translation: [0, 0],
    }),
    readRegion: async () => {
      const p = new Uint16Array(128 * 128);
      for (let y = 4; y < 12; y++) for (let x = 4; x < 12; x++) p[y * 128 + x] = 1000;
      return p;
    },
  };
  const settings = {
    ...DEFAULT_SETTINGS,
    source: 'https://example.org/cp-features-off',
    channels: [0],
    segmentChannel: 0,
    segmentation: 'cp-anywhere' as const,
    cpFeatures: false,
    tile: 128,
    count: 1,
    target: 10,
    minArea: 1,
    maxArea: 1_000_000,
    cropSize: 16,
    padding: 0,
  };
  const result = await runPipeline(settings, {
    source,
    signal: new AbortController().signal,
  });
  expect(result.cells.length).toBeGreaterThanOrEqual(1);
  for (const cell of result.cells) {
    expect(cell.cp_features).toBeUndefined();
    expect(cellRow(cell).AreaShape_Area).toBeUndefined();
  }
});

// A real, observable effect of the cpAnywhereMinDiameter setting: raising it
// past a small blob's own diameter excludes that blob from segmentation,
// while a larger blob survives — proves the setting actually reaches the
// Rust config, not just that it round-trips through the Settings type.
it('cpAnywhereMinDiameter setting changes which nuclei cp-anywhere finds', async () => {
  const makeSource = () => ({
    metadata: {
      axes: [{ name: 'y' }, { name: 'x' }],
      levels: [{ path: '0', scale: [1, 1], translation: [0, 0] }],
      channels: [],
      labels: [],
      version: '0.4',
    },
    stats: { requests: 0, bytes: 0, cacheHits: 0, objects: [] },
    alignment: async () => ({
      axes: ['y', 'x'],
      shape: [128, 128],
      scale: [1, 1],
      translation: [0, 0],
    }),
    readRegion: async () => {
      const p = new Uint16Array(128 * 128);
      // A small 4x4 blob (diameter ~4-5px) and a large 30x30 blob (diameter ~30px).
      for (let y = 4; y < 8; y++) for (let x = 4; x < 8; x++) p[y * 128 + x] = 1000;
      for (let y = 60; y < 90; y++) for (let x = 60; x < 90; x++) p[y * 128 + x] = 1000;
      return p;
    },
  });
  const baseSettings = {
    ...DEFAULT_SETTINGS,
    channels: [0],
    segmentChannel: 0,
    segmentation: 'cp-anywhere' as const,
    tile: 128,
    count: 1,
    target: 10,
    minArea: 1,
    maxArea: 1_000_000,
    cropSize: 16,
    padding: 0,
  };
  const withoutFilter = await runPipeline(
    {
      ...baseSettings,
      source: 'https://example.org/cp-min-diameter-off',
      cpAnywhereMinDiameter: 0,
    },
    { source: makeSource(), signal: new AbortController().signal },
  );
  const withFilter = await runPipeline(
    {
      ...baseSettings,
      source: 'https://example.org/cp-min-diameter-on',
      cpAnywhereMinDiameter: 15,
    },
    { source: makeSource(), signal: new AbortController().signal },
  );
  expect(withoutFilter.cells.length).toBe(2);
  expect(withFilter.cells.length).toBe(1);
});
