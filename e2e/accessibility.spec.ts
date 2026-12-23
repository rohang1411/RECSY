/**
 * Accessibility checks on the key public pages (Plan 35 WP-43).
 *
 * Contents: an axe scan per page, the skip link, and reaching the recommender by keyboard.
 * Notes: fails on serious and critical violations only. Contrast is computed by axe on what is rendered.
 * Used by: `pnpm e2e` and the Playwright CI job.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const pages = [
  '/',
  '/browse',
  '/recommend',
  '/compare',
  '/about',
  '/settings',
  '/privacy',
  '/p/apple-iphone-16-pro',
];

for (const url of pages) {
  test(`no serious accessibility violations on ${url}`, async ({ page }) => {
    // The dev server compiles each page on first visit.
    test.slow();
    // Entry animations would otherwise be scanned half faded in.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(url, { waitUntil: 'load' });
    await page.locator('main').first().waitFor();
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    const serious = results.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => ({
        id: v.id,
        help: v.help,
        nodes: v.nodes
          .slice(0, 5)
          .map(
            (n) => `${n.target.join(' ')} :: ${n.any[0]?.message ?? ''} (${n.html.slice(0, 160)})`,
          ),
      }));
    expect(serious).toEqual([]);
  });
}

test('the first tab stop skips to the content', async ({ page }) => {
  test.slow();
  await page.goto('/about', { waitUntil: 'load' });
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('main#content')).toBeFocused();
});

test('the recommender message box can be reached by keyboard and shows focus', async ({ page }) => {
  test.slow();
  await page.goto('/recommend', { waitUntil: 'load' });
  const box = page.locator('#rec-input');
  await box.waitFor();
  for (let i = 0; i < 60; i += 1) {
    if (await box.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(box).toBeFocused();
  const indicator = await box.evaluate((el) => {
    const style = getComputedStyle(el);
    return { outline: style.outlineStyle, shadow: style.boxShadow };
  });
  expect(indicator.outline !== 'none' || indicator.shadow !== 'none').toBe(true);
});
