import { test, expect } from '@playwright/test';
import { idrUrl, installIdrFixtures } from './support/idr-fixtures';

test.use({ viewport: { width: 1440, height: 1000 } });

// Saved-note counts load asynchronously after a tile opens and re-render the
// mosaic. That used to drop keyboard focus, so a following Enter went nowhere.
test('re-rendering the mosaic keeps keyboard focus on the same tile and its buttons', async ({
  page,
  context,
}) => {
  await installIdrFixtures(context);
  await page.goto(idrUrl('/'));
  await expect(page.locator('#csv')).toBeEnabled({ timeout: 45000 });
  const id = await page.locator('#mosaic .object-tile').nth(1).getAttribute('data-id');
  for (const role of ['object-tile', 'tile-select', 'tile-voice-notes']) {
    const target = page.locator(`#mosaic .${role}[data-id="${id}"]`);
    await target.focus();
    const old = await target.elementHandle();
    await page.locator('#overlay').evaluate((el) => el.dispatchEvent(new Event('input')));
    // The button was replaced by the re-render, yet focus is on its successor.
    await expect.poll(() => old!.evaluate((el) => el.isConnected)).toBe(false);
    await expect(target).toBeFocused();
  }
});
