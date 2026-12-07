import { test, expect } from '@playwright/test';
import { idrUrl, installIdrFixtures } from './support/idr-fixtures';
test('display controls live in the collapsed settings sidebar', async ({ page, context }) => {
  await installIdrFixtures(context);
  await page.goto(idrUrl('/'));
  await expect(page.locator('#result-count')).toHaveText('100 of 100 objects', { timeout: 15000 });
  // The mosaic scale slider is a quick, always-visible control, not tucked
  // behind "Show settings" like the rest of the display controls.
  await expect(page.locator('#size')).toBeVisible();
  for (const id of [
    'sort',
    'filter-area',
    'filter-intensity',
    'overlay',
    'context',
    'contrast',
    'display-low',
    'display-high',
  ])
    await expect(page.locator('#' + id)).toBeHidden();
  await page.getByRole('button', { name: 'Show settings', exact: true }).click();
  await expect(page.locator('#size')).toBeVisible();
  for (const id of [
    'sort',
    'filter-area',
    'filter-intensity',
    'overlay',
    'context',
    'contrast',
    'display-low',
    'display-high',
  ])
    await expect(page.locator('#' + id)).toBeVisible();
});
test('the DuckDB-WASM SQL query UI is removed', async ({ page, context }) => {
  await installIdrFixtures(context);
  await page.goto(idrUrl('/'));
  await expect(page.locator('#result-count')).toHaveText('100 of 100 objects', { timeout: 15000 });
  await page.getByRole('button', { name: 'Show settings', exact: true }).click();
  for (const id of ['sql-panel', 'sql', 'query', 'reset-query', 'query-result', 'db-status'])
    await expect(page.locator('#' + id)).toHaveCount(0);
});
test('the top bar shows an About dialog and a GitHub Source link, no tagline', async ({
  page,
  context,
}) => {
  await installIdrFixtures(context);
  await page.goto(idrUrl('/'));
  await expect(page.getByText('Microscopy, sampled.', { exact: true })).toHaveCount(0);
  const source = page.locator('a.source-link');
  await expect(source).toHaveText('Source');
  await expect(source).toHaveAttribute('href', 'https://github.com/WayScience/CytoRecorder');
  await expect(source.locator('svg')).toHaveCount(1);
  await page.getByRole('button', { name: 'About', exact: true }).click();
  const dialog = page.locator('#about');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'picture-thousand-records' })).toHaveCount(0);
  await expect(dialog.getByRole('link', { name: 'DuckDB-Zarr', exact: true })).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'zarrita' })).toHaveCount(0);
  await expect(dialog.getByRole('link', { name: 'DuckDB-WASM' })).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'ONNX Runtime Web' })).toBeVisible();
  await page.getByRole('button', { name: 'Close about dialog' }).click();
  await expect(dialog).toBeHidden();
});
test('AutoSegment shows the cell boundary role only for whole cells and cytoplasm', async ({
  page,
  context,
}) => {
  await installIdrFixtures(context);
  await page.goto(idrUrl('/'));
  await expect(page.locator('#result-count')).toHaveText('100 of 100 objects', { timeout: 15000 });
  await page.getByRole('button', { name: 'Show settings', exact: true }).click();
  await page.selectOption('#segmentation', 'cp-anywhere');
  await expect(page.locator('#cpAnywhereTarget')).toHaveValue('nuclei');
  await expect(page.locator('#cpAnywhereCellChannel')).toBeHidden();
  await page.selectOption('#cpAnywhereTarget', 'cytoplasm');
  await expect(page.locator('#cpAnywhereCellChannel')).toBeVisible();
  await expect(page.locator('#cpAnywhereThreshold')).toHaveValue('autosegment');
  await expect(page.locator('#backend-note')).toContainText('membrane or cytoplasmic');
  await page.locator('#run').click();
  await expect(page.locator('#status')).toContainText('Choose a membrane or cytoplasmic channel');
});

test('selecting cp-anywhere reveals its own config fields, settable and URL-persistent (also configurable by the Python CLI via the same keys)', async ({
  page,
  context,
}) => {
  await installIdrFixtures(context);
  await page.goto(idrUrl('/'));
  await expect(page.locator('#result-count')).toHaveText('100 of 100 objects', { timeout: 15000 });
  await page.getByRole('button', { name: 'Show settings', exact: true }).click();
  await page.getByText('Object limits & crop padding').click();
  await expect(page.locator('#cp-anywhere-field')).toBeHidden();
  await page.locator('#cpFeatures').uncheck();
  await page.selectOption('#segmentation', 'cp-anywhere');
  await expect(page.locator('#cp-anywhere-field')).toBeVisible();
  // Default threshold is "auto": unclump/watershed are ignored (each grid
  // candidate sets its own), so they stay hidden until a concrete method
  // is chosen.
  await expect(page.locator('#cpAnywhereThreshold')).toHaveValue('auto');
  await expect(page.locator('#cpAnywhereUnclump')).toBeHidden();
  await expect(page.locator('#cpAnywhereWatershed')).toBeHidden();
  await page.selectOption('#cpAnywhereThreshold', 'manual');
  await expect(page.locator('#cpAnywhereUnclump')).toBeVisible();
  await expect(page.locator('#cpAnywhereWatershed')).toBeVisible();
  await page.locator('#cpAnywhereThresholdValue').fill('0.3');
  await page.selectOption('#cpAnywhereUnclump', 'shape');
  await page.selectOption('#cpAnywhereWatershed', 'propagate');
  await page.locator('#cpAnywhereMinDiameter').fill('6');
  await page.locator('#cpAnywhereMaxDiameter').fill('40');
  await page.getByRole('button', { name: 'Sample objects' }).click();
  await expect(page.locator('#result-count')).toContainText('of', { timeout: 20000 });
  const url = new URL(page.url());
  expect(url.searchParams.get('segmentation')).toBe('cp-anywhere');
  expect(url.searchParams.get('cpFeatures')).toBe('false');
  expect(url.searchParams.get('cpAnywhereThreshold')).toBe('manual');
  expect(url.searchParams.get('cpAnywhereThresholdValue')).toBe('0.3');
  expect(url.searchParams.get('cpAnywhereUnclump')).toBe('shape');
  expect(url.searchParams.get('cpAnywhereWatershed')).toBe('propagate');
  expect(url.searchParams.get('cpAnywhereMinDiameter')).toBe('6');
  expect(url.searchParams.get('cpAnywhereMaxDiameter')).toBe('40');
  // Reloading from that exact URL restores every field, proving the Python
  // CLI can hand a user a fully preconfigured cp-anywhere URL.
  await page.goto(page.url());
  await expect(page.locator('#result-count')).toContainText('of', { timeout: 20000 });
  await page.getByRole('button', { name: 'Show settings', exact: true }).click();
  await page.getByText('Object limits & crop padding').click();
  await expect(page.locator('#segmentation')).toHaveValue('cp-anywhere');
  await expect(page.locator('#cpFeatures')).not.toBeChecked();
  await expect(page.locator('#cpAnywhereThreshold')).toHaveValue('manual');
  await expect(page.locator('#cpAnywhereThresholdValue')).toHaveValue('0.3');
  await expect(page.locator('#cpAnywhereUnclump')).toHaveValue('shape');
  await expect(page.locator('#cpAnywhereWatershed')).toHaveValue('propagate');
  await expect(page.locator('#cpAnywhereMinDiameter')).toHaveValue('6');
  await expect(page.locator('#cpAnywhereMaxDiameter')).toHaveValue('40');
});
