/** Shared lazy WASM loader for cp-anywhere (WayScience/cp-anywhere), used by
 * both src/segmentation/cp-anywhere.ts and src/features/cp-anywhere.ts so
 * they share one cached init across a tab/worker rather than double-loading
 * the ~1.3MB binary. See scripts/setup-cp-anywhere.mjs for how the vendored
 * `cp-anywhere` package is built (no npm release exists yet upstream). */

let wasmReady: Promise<typeof import('cp-anywhere')> | undefined;

/** In a real browser (including inside a dedicated Worker, where `window`
 * is also undefined — segmentation/features run in src/worker.ts) this uses
 * wasm-bindgen's own `fetch(new URL(...))` init, which Vite bundles like any
 * other asset. Only under vitest's actual Node test environment does
 * `initSync` read the .wasm bytes directly via `node:fs/promises`, since
 * Node's `fetch` cannot load a `file:` URL there. A failed init never
 * wedges future calls into a permanently rejected promise. */
export async function cpAnywhereWasm(): Promise<typeof import('cp-anywhere')> {
  wasmReady ??= (async () => {
    const module = await import('cp-anywhere');
    const isNode =
      typeof process !== 'undefined' && process.versions != null && process.versions.node != null;
    if (isNode) {
      const { readFile } = await import('node:fs/promises');
      const wasmUrl = new URL(
        'cp_anywhere_bg.wasm',
        import.meta.resolve('cp-anywhere/cp_anywhere.js'),
      );
      module.initSync({ module: await readFile(wasmUrl) });
    } else {
      await module.default();
    }
    return module;
  })().catch((error: unknown) => {
    wasmReady = undefined;
    throw error;
  });
  return wasmReady;
}
