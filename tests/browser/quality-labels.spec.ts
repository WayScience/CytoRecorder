import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { firstDiscoveryRecord, installDiscoveryFixtures } from './support/bia-discovery-fixtures';
import { idrUrl, installIdrFixtures, installImageFixtures } from './support/idr-fixtures';
import { stubSaveFilePicker } from './support/save-file-picker';

test.use({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });

const fixtureDir = new URL('./fixtures/flat-images/', import.meta.url),
  samplePng = fileURLToPath(new URL('sample.png', fixtureDir)),
  imageQueueFolder = fileURLToPath(new URL('./fixtures/image-queue/', import.meta.url));

test('voice recording stays the default objects-mode capability; whole-image QC is only in image mode', async ({
  page,
  context,
}) => {
  await installIdrFixtures(context);
  await page.goto(idrUrl('/'));
  await expect(page.locator('#result-count')).toContainText('of', { timeout: 30000 });
  await expect(page.locator('#mode-objects')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#voice-notes')).toBeVisible();
  await expect(page.locator('#quality-panel')).toBeHidden();

  await page.locator('#mode-image').click();
  await expect(page.locator('#voice-notes')).toBeHidden();
  await expect(page.locator('#quality-panel')).toBeVisible();

  await page.locator('#mode-objects').click();
  await expect(page.locator('#voice-notes')).toBeVisible();
  await expect(page.locator('#quality-panel')).toBeHidden();
});

test('labeling an uploaded whole image persists to IndexedDB, resumes after reopening, and exports real CSV columns via the Save-As picker', async ({
  page,
  context,
}) => {
  await installIdrFixtures(context);
  await stubSaveFilePicker(page); // real showSaveFilePicker opens a native dialog Playwright can't drive
  await page.goto(idrUrl('/'));
  await expect(page.locator('#csv')).toBeEnabled({ timeout: 45000 });

  await page.locator('#upload-image-input').setInputFiles(samplePng);
  await expect(page.locator('#quality-panel')).toBeVisible();
  await expect(page.locator('#qc-path')).toHaveText('sample.png');

  await page.locator('#qc-project').fill('Bandicoot');
  const goodButton = page.getByRole('button', { name: 'Good', exact: true });
  await goodButton.click();
  await expect(page.locator('#qc-status')).toContainText('Saved "Good"');
  await expect(goodButton).toHaveClass(/quality-label-selected/);
  await expect(page.locator('#qc-count')).toContainText('1 quality label');

  // Re-upload the same file: the saved label resumes, not re-prompted empty.
  await page.locator('#upload-image-input').setInputFiles(samplePng);
  await expect(page.locator('#qc-status')).toContainText('Saved "Good"');
  await expect(goodButton).toHaveClass(/quality-label-selected/);

  // Relabeling the same image upserts: still exactly one record.
  await page.getByRole('button', { name: 'Debris', exact: true }).click();
  await expect(page.locator('#qc-count')).toContainText('1 quality label');
  await expect(page.locator('#qc-status')).toContainText('Saved "Debris"');

  const downloadPromise = page.waitForEvent('download', { timeout: 2000 }).catch(() => undefined);
  await page.locator('#qc-export').click();
  await expect(page.locator('#qc-status')).toContainText(
    'Saved 1 quality label(s) to quality_labels.csv',
  );
  const download = await downloadPromise;
  expect(download).toBeUndefined(); // the picker path was taken, not the download fallback
  const saved = await page.evaluate(
    () => (window as unknown as { __savedFiles: { name: string; text: string }[] }).__savedFiles,
  );
  expect(saved).toHaveLength(1);
  expect(saved[0].name).toBe('quality_labels.csv');
  const lines = saved[0].text.trim().split('\r\n');
  expect(lines[0]).toBe('image_path,project,annotator,quality_label,created_at,updated_at');
  expect(lines).toHaveLength(2); // header + the one upserted row
  expect(saved[0].text).toContain('sample.png,Bandicoot,,Debris,');
});

test('a local folder of PNG/TIFF images opens as a tiled overview and labels flow per image', async ({
  page,
  context,
}) => {
  await installIdrFixtures(context);
  await page.goto(idrUrl('/'));
  await expect(page.locator('#csv')).toBeEnabled({ timeout: 45000 });

  await page.locator('#upload-input').setInputFiles(imageQueueFolder);
  // Tiled overview like the object mosaic: one tile per queued image.
  await expect(page.locator('#mode-objects')).toHaveAttribute('aria-pressed', 'true');
  // A folder of whole images is not object mode: the toggle says so.
  await expect(page.locator('#mode-objects')).toHaveText('All images');
  await expect(page.locator('#mode-objects')).toBeEnabled();
  await expect(page.locator('#result-count')).toContainText('2 local images');
  await expect(page.locator('#local-folder-name')).toHaveText('Folder: image-queue');
  await expect(page.locator('#image-queue-nav')).toBeHidden();
  await expect(page.locator('#voice-notes')).toBeHidden();
  await expect(page.locator('#mosaic button.image-tile')).toHaveCount(2);
  // Thumbnails are decoded client-side; both tiles end up with real canvases.
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const canvases = [
          ...document.querySelectorAll<HTMLCanvasElement>('#mosaic button.image-tile canvas'),
        ];
        return canvases.every((c) =>
          [...c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data].some((v) => v > 0),
        );
      }),
    )
    .toBe(true);

  // Clicking a tile just selects it (border highlight), it does not jump
  // to the large single-image view.
  const firstTile = page.locator('#mosaic button.image-tile').first();
  await firstTile.click();
  await expect(page.locator('#quality-panel')).toBeHidden();
  await expect(firstTile).toHaveClass(/multi-selected/);
  await firstTile.click(); // toggle back off
  await expect(firstTile).not.toHaveClass(/multi-selected/);

  // Opening a specific image for whole-image QC is a deliberate action on
  // its filename, not an accident of selecting it.
  await firstTile.getByRole('button', { name: /Open .* for whole-image/ }).click();
  await expect(page.locator('#quality-panel')).toBeVisible();
  await expect(page.locator('#image-queue-position')).toHaveText('1 of 2');
  const firstPath = await page.locator('#qc-path').textContent();

  await page.getByRole('button', { name: 'Good', exact: true }).click();
  await expect(page.locator('#qc-count')).toContainText('1 quality label');

  await page.locator('#image-next').click();
  await expect(page.locator('#image-queue-position')).toHaveText('2 of 2');
  const secondPath = await page.locator('#qc-path').textContent();
  expect(secondPath).not.toBe(firstPath);
  // A fresh image has nothing saved yet.
  await expect(page.locator('#qc-status')).toHaveText('');
  await page.getByRole('button', { name: 'Debris', exact: true }).click();
  await expect(page.locator('#qc-count')).toContainText('2 quality labels');

  await page.locator('#image-prev').click();
  await expect(page.locator('#image-queue-position')).toHaveText('1 of 2');
  await expect(page.locator('#qc-status')).toContainText('Saved "Good"');
  await expect(page.locator('#image-prev')).toBeDisabled();

  // Back to the tiled overview, the tile for the labeled image stays available.
  await page.locator('#mode-objects').click();
  await expect(page.locator('#quality-panel')).toBeHidden();
  await expect(page.locator('#voice-notes')).toBeHidden();
  await expect(page.locator('#mosaic button.image-tile')).toHaveCount(2);
});

test('batch quality labeling from the tiled overview labels several images at once and exports them', async ({
  page,
  context,
}) => {
  await installIdrFixtures(context);
  await stubSaveFilePicker(page);
  await page.goto(idrUrl('/'));
  await expect(page.locator('#csv')).toBeEnabled({ timeout: 45000 });

  await page.locator('#upload-input').setInputFiles(imageQueueFolder);
  await expect(page.locator('#image-queue-nav')).toBeHidden();
  // The sidebar is always there once a folder is loaded, ready to use, but
  // its label buttons stay hidden until something is actually selected.
  await expect(page.locator('#image-select-bar')).toBeVisible();
  await expect(page.locator('#image-select-count')).toHaveText('2 images loaded');
  await expect(page.locator('#image-select-labels')).toBeHidden();

  // "Select all" picks up every tile at once without touching checkboxes.
  await page.locator('#image-select-all').click();
  await expect(page.locator('#image-select-count')).toHaveText('2 images selected');
  await expect(page.locator('#image-select-all')).toHaveText('Select none');
  await expect(page.locator('#image-select-labels')).toBeVisible();
  const tiles = page.locator('#mosaic button.image-tile');
  await expect(page.locator('#mosaic button.image-tile.multi-selected')).toHaveCount(2);
  await page.locator('#image-select-all').click(); // back to none, for the manual-toggle path below
  await expect(page.locator('#image-select-count')).toHaveText('2 images loaded');

  // Select both tiles with their corner toggles; selection is now visible
  // on the tiles themselves, not just the sidebar's count.
  await tiles
    .nth(0)
    .getByRole('button', { name: /Select .* for batch/ })
    .click();
  await tiles
    .nth(1)
    .getByRole('button', { name: /Select .* for batch/ })
    .click();
  await expect(page.locator('#image-select-bar')).toBeVisible();
  await expect(page.locator('#image-select-count')).toHaveText('2 images selected');
  await expect(page.locator('#mosaic button.image-tile.multi-selected')).toHaveCount(2);
  // Labels applied from the sidebar save under the same implicit identity
  // the single-image panel uses, so both resume each other's records.
  await page
    .locator('#image-select-labels')
    .getByRole('button', { name: 'Out-of-focus', exact: true })
    .click();
  await expect(page.locator('#image-select-status')).toHaveText(
    'Saved "Out-of-focus" for 2 images.',
  );
  // Selection cleared after applying (sidebar stays, label buttons hide);
  // labeled tiles wear the .annotated badge.
  await expect(page.locator('#image-select-bar')).toBeVisible();
  await expect(page.locator('#image-select-labels')).toBeHidden();
  await expect(page.locator('#mosaic button.image-tile.multi-selected')).toHaveCount(0);
  await expect(page.locator('#image-select-count')).toHaveText('2 images loaded');
  const badges = await page.locator('#mosaic button.image-tile.annotated').count();
  expect(badges).toBe(2);
  // Each labeled tile also shows a visible check mark with its label, and
  // the corner select toggle sits inside the tile (not clipped below it).
  await expect(page.locator('#mosaic .tile-labeled')).toHaveText([
    '✓ Out-of-focus',
    '✓ Out-of-focus',
  ]);
  const tileBox = (await tiles.first().boundingBox())!,
    toggleBox = (await tiles.first().locator('.tile-select').boundingBox())!;
  expect(toggleBox.y).toBeGreaterThanOrEqual(tileBox.y);
  expect(toggleBox.y + toggleBox.height).toBeLessThanOrEqual(tileBox.y + tileBox.height);

  // The batch Export CSV button captures both records through the real
  // picker boundary (stubbed), same bytes the single-image panel exports.
  // Nothing is selected now, and export is still right there.
  await expect(page.locator('#image-select-labels')).toBeHidden();
  await expect(page.locator('#image-select-export')).toBeVisible();
  await page.locator('#image-select-export').click();
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            (window as unknown as { __savedFiles?: { name: string; text: string }[] }).__savedFiles
              ?.length,
        ),
      { timeout: 5000 },
    )
    .toBeGreaterThan(0);
  const saved = await page.evaluate(
    () => (window as unknown as { __savedFiles: { name: string; text: string }[] }).__savedFiles,
  );
  expect(saved[0].name).toBe('quality_labels.csv');
  const rows = saved[0].text.trim().split('\r\n');
  expect(rows[0]).toBe('image_path,project,annotator,quality_label,created_at,updated_at');
  for (const row of rows.slice(1)) expect(row).toMatch(/^[^,]+,[^,]*,,Out-of-focus,/);
  expect(rows).toHaveLength(3);

  // The single-image panel's count reflects the batch too.
  await tiles
    .first()
    .getByRole('button', { name: /Open .* for whole-image/ })
    .click();
  await expect(page.locator('#quality-panel')).toBeVisible();
  await expect(page.locator('#qc-count')).toContainText('2 quality labels');
  await expect(page.locator('#qc-status')).toContainText('Saved "Out-of-focus"');
});

test('a ?project= URL param (as opened by the cytorecorder review CLI) prefills the Project field and skips the auto-demo', async ({
  page,
  context,
}) => {
  const queries = await installDiscoveryFixtures(context);
  await page.goto('/?project=Bandicoot');
  // Prefilled before any image is loaded or Single image mode is even opened.
  await expect(page.locator('#qc-project')).toHaveValue('Bandicoot');
  await expect(page.locator('#status')).toContainText('Bandicoot');
  await expect(page.locator('#status')).toContainText('Drag the image folder');
  await expect(page.locator('#csv')).toBeDisabled();
  expect(queries).toEqual([]);

  await page.locator('#upload-image-input').setInputFiles(samplePng);
  // A manually loaded image's own project never overwrites an already-set field.
  await expect(page.locator('#qc-project')).toHaveValue('Bandicoot');
});

test('?project= with ?voice=1 (cytorecorder review --enable_voice_notes) keeps the default demo', async ({
  page,
  context,
}) => {
  const directory = new URL('./fixtures/bia3204/', import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('manifest.json', directory), 'utf8'));
  await installImageFixtures(context, directory, manifest);
  const queries = await installDiscoveryFixtures(context);
  await page.addInitScript(() => {
    crypto.getRandomValues = ((array: Uint32Array) =>
      array.fill(0)) as typeof crypto.getRandomValues;
  });
  await page.goto('/?project=Bandicoot&voice=1');
  await expect(page.locator('#qc-project')).toHaveValue('Bandicoot');
  await expect(page.locator('#image-title')).toHaveText(firstDiscoveryRecord.study_title);
  await expect(page.locator('#csv')).toBeEnabled({ timeout: 45000 });
  expect(queries.length).toBeGreaterThan(0);
  await expect(page.locator('#mode-objects')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#voice-notes')).toBeVisible();
});

test('export falls back to a plain download when the Save-As picker API is unavailable (e.g. Firefox)', async ({
  page,
  context,
}) => {
  await installIdrFixtures(context);
  await page.addInitScript(() => {
    delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  await page.goto(idrUrl('/'));
  await expect(page.locator('#csv')).toBeEnabled({ timeout: 45000 });

  await page.locator('#upload-image-input').setInputFiles(samplePng);
  await page.getByRole('button', { name: 'Good', exact: true }).click();
  await expect(page.locator('#qc-count')).toContainText('1 quality label');

  const downloadPromise = page.waitForEvent('download');
  await page.locator('#qc-export').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('quality-labels.csv');
  const csvPath = await download.path();
  const csv = await import('node:fs/promises').then((fs) => fs.readFile(csvPath!, 'utf8'));
  expect(csv.trim().split('\r\n')[0]).toBe(
    'image_path,project,annotator,quality_label,created_at,updated_at',
  );
  expect(csv).toContain('sample.png,sample.png,,Good,');
});

test('a label saved in single-image mode shows on its tile after returning to the tiled overview', async ({
  page,
  context,
}) => {
  await installIdrFixtures(context);
  await page.goto(idrUrl('/'));
  await expect(page.locator('#csv')).toBeEnabled({ timeout: 45000 });
  await page.locator('#upload-input').setInputFiles(imageQueueFolder);
  const tiles = page.locator('#mosaic button.image-tile');
  await expect(tiles).toHaveCount(2);
  await expect(page.locator('#mosaic button.image-tile.annotated')).toHaveCount(0);

  await tiles
    .nth(1)
    .getByRole('button', { name: /Open .* for whole-image/ })
    .click();
  await page.locator('#qc-labels').getByRole('button', { name: 'Debris', exact: true }).click();
  await expect(page.locator('#qc-status')).toContainText('Saved "Debris"');
  await page.locator('#mode-objects').click();

  await expect(page.locator('#mosaic button.image-tile.annotated')).toHaveCount(1);
  await expect(tiles.nth(1)).toHaveClass(/annotated/);
  await expect(tiles.nth(1).locator('.tile-labeled')).toHaveText('✓ Debris');
  await expect(tiles.nth(0).locator('.tile-labeled')).toHaveCount(0);

  // Each label has its own color on the tile's border and badge.
  const DEBRIS = 'rgb(229, 86, 109)',
    GOOD = 'rgb(79, 191, 127)';
  await expect(tiles.nth(1)).toHaveCSS('border-top-color', DEBRIS);
  await expect(tiles.nth(1).locator('.tile-labeled')).toHaveCSS('background-color', DEBRIS);
  await tiles
    .nth(0)
    .getByRole('button', { name: /Open .* for whole-image/ })
    .click();
  await page.locator('#qc-labels').getByRole('button', { name: 'Good', exact: true }).click();
  await expect(page.locator('#qc-status')).toContainText('Saved "Good"');
  await page.locator('#mode-objects').click();
  await expect(tiles.nth(0)).toHaveCSS('border-top-color', GOOD);
  await expect(tiles.nth(0).locator('.tile-labeled')).toHaveCSS('background-color', GOOD);
  await expect(tiles.nth(1)).toHaveCSS('border-top-color', DEBRIS);
});

test('in label mode the bottom CSV / Parquet buttons are always ready and export the full label set, not the selection', async ({
  page,
  context,
}) => {
  await installIdrFixtures(context);
  await stubSaveFilePicker(page);
  await page.goto(idrUrl('/'));
  await expect(page.locator('#csv')).toBeEnabled({ timeout: 45000 });
  await page.locator('#upload-input').setInputFiles(imageQueueFolder);
  const tiles = page.locator('#mosaic button.image-tile');
  await expect(tiles).toHaveCount(2);

  // Ready immediately: no labels yet, no selection, no object run.
  await expect(page.locator('#export-scope')).toHaveText('Export all quality labels');
  await expect(page.locator('#csv')).toBeEnabled();
  await expect(page.locator('#parquet')).toBeEnabled();
  await expect(page.locator('#image-select-export')).toBeVisible();
  await expect(page.locator('#image-select-export-parquet')).toBeVisible();

  // Label both images separately, selecting only one at a time...
  for (const [index, label] of [
    [0, 'Good'],
    [1, 'Debris'],
  ] as const) {
    await tiles.nth(index).click();
    await page
      .locator('#image-select-labels')
      .getByRole('button', { name: label, exact: true })
      .click();
    await expect(page.locator('#image-select-status')).toHaveText(`Saved "${label}" for 1 image.`);
  }
  // ...then export with nothing selected: the file still holds both.
  await expect(page.locator('#mosaic button.image-tile.multi-selected')).toHaveCount(0);
  await page.locator('#csv').click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __savedFiles: unknown[] }).__savedFiles.length),
    )
    .toBe(1);
  const saved = await page.evaluate(
    () => (window as unknown as { __savedFiles: { name: string; text: string }[] }).__savedFiles,
  );
  expect(saved[0].name).toBe('quality_labels.csv');
  const rows = saved[0].text.trim().split('\r\n');
  expect(rows[0]).toBe('image_path,project,annotator,quality_label,created_at,updated_at');
  expect(
    rows
      .slice(1)
      .map((row) => row.split(',')[3])
      .sort(),
  ).toEqual(['Debris', 'Good']);

  await page.locator('#parquet').click();
  await expect
    .poll(
      () =>
        page.evaluate(() => (window as unknown as { __savedFiles: unknown[] }).__savedFiles.length),
      { timeout: 30000 },
    )
    .toBe(2);
  const parquet = await page.evaluate(
    () => (window as unknown as { __savedFiles: { name: string; text: string }[] }).__savedFiles[1],
  );
  expect(parquet.name).toBe('quality_labels.parquet');
  expect(parquet.text.startsWith('PAR1')).toBe(true); // Parquet magic bytes
});

test('"Single image" opens the tile that was clicked, not the first image', async ({
  page,
  context,
}) => {
  await installIdrFixtures(context);
  await page.goto(idrUrl('/'));
  await expect(page.locator('#csv')).toBeEnabled({ timeout: 45000 });
  await page.locator('#upload-input').setInputFiles(imageQueueFolder);
  const tiles = page.locator('#mosaic button.image-tile');
  await expect(tiles).toHaveCount(2);
  const paths = await tiles.evaluateAll((els) =>
    els.map((el) => /^Image (.*), \d+ of \d+/.exec(el.getAttribute('aria-label') ?? '')![1]),
  );

  // Click the second tile, then switch to Single image: it opens that one.
  await tiles.nth(1).click();
  await page.locator('#mode-image').click();
  await expect(page.locator('#qc-path')).toHaveText(paths[1]);
  await expect(page.locator('#image-queue-position')).toHaveText('2 of 2');

  // Back to the tiles with nothing selected: Single image returns to the
  // image that was last open rather than jumping back to the first.
  await page.locator('#mode-objects').click();
  await tiles
    .nth(1)
    .getByRole('button', { name: /Deselect .* for batch/ })
    .click();
  await page.locator('#mode-image').click();
  await expect(page.locator('#qc-path')).toHaveText(paths[1]);

  // And clicking the first tile switches to it.
  await page.locator('#mode-objects').click();
  await tiles.nth(0).click();
  await page.locator('#mode-image').click();
  await expect(page.locator('#qc-path')).toHaveText(paths[0]);
});
