import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

import { demoSignIn } from './helpers/session';

/**
 * The Data app's light/dark switch (issue #87), in the practice build
 * (`chromium-demo`), where the Data app is open without the `upland_data`
 * flag service. Dark is the default and FORGE's own look; light is scoped to
 * the Data app's wrapper and remembered in localStorage under
 * `forge-data-theme`, so it survives a reload and never reaches a page outside
 * /apps/data.
 */

const DARK_BG = 'rgb(6, 10, 18)';
const LIGHT_BG = 'rgb(244, 246, 250)';
const KEY = 'forge-data-theme';
const PAGES = ['/apps/data', '/apps/data/actions', '/apps/data/sales'] as const;

function themeSwitch(page: Page): Locator {
  return page.getByRole('switch', { name: 'Dark mode' });
}

function wrapper(page: Page): Locator {
  return page.locator('[data-theme]').first();
}

async function background(locator: Locator): Promise<string> {
  return locator.evaluate((element) => getComputedStyle(element).backgroundColor);
}

async function pageBackground(page: Page): Promise<string> {
  return page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
}

/** The switch once the stored choice has been read: enabled, no longer busy. */
async function settled(page: Page): Promise<Locator> {
  const control = themeSwitch(page);
  await expect(control).toBeEnabled();
  await expect(control).toHaveAttribute('aria-busy', 'false');
  return control;
}

test.describe('the Data app theme switch', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/signin');
    await demoSignIn(page);
  });

  for (const path of PAGES) {
    test(`${path} shows the switch beside the Data sections tabs`, async ({ page }) => {
      await page.goto(path);
      const control = await settled(page);
      await expect(control).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Data sections' })).toBeVisible();
      // Beside the tabs: the same strip, not somewhere else on the page.
      const strip = page.getByRole('navigation', { name: 'Data sections' }).locator('..');
      await expect(strip.getByRole('switch', { name: 'Dark mode' })).toBeVisible();
    });
  }

  test('with no stored choice it starts dark and looks as it does today', async ({ page }) => {
    await page.goto('/apps/data');
    const control = await settled(page);
    await expect(control).toHaveAttribute('aria-checked', 'true');
    await expect(wrapper(page)).toHaveAttribute('data-theme', 'dark');
    expect(await background(wrapper(page))).toBe(DARK_BG);
    expect(await page.evaluate((key) => window.localStorage.getItem(key), KEY)).toBeNull();
  });

  test('turning it off goes light, and the choice survives a reload', async ({ page }) => {
    await page.goto('/apps/data');
    await (await settled(page)).click();

    await expect(themeSwitch(page)).toHaveAttribute('aria-checked', 'false');
    await expect(wrapper(page)).toHaveAttribute('data-theme', 'light');
    await expect.poll(() => background(wrapper(page))).toBe(LIGHT_BG);
    expect(await page.evaluate((key) => window.localStorage.getItem(key), KEY)).toBe('light');

    await page.reload();
    await expect(await settled(page)).toHaveAttribute('aria-checked', 'false');
    await expect(wrapper(page)).toHaveAttribute('data-theme', 'light');
    await expect.poll(() => background(wrapper(page))).toBe(LIGHT_BG);
  });

  test('in light, the AppBar and accent text stay readable', async ({ page }) => {
    await page.goto('/apps/data');
    await (await settled(page)).click();
    await expect(wrapper(page)).toHaveAttribute('data-theme', 'light');
    // The AppBar's own glass turns light with the palette, so its dark title reads.
    await expect
      .poll(() => background(page.locator('[data-theme="light"] > header')))
      .toBe('rgba(244, 246, 250, 0.85)');
    // Gold used as text is the dark light-mode gold, not the night gold.
    const accent = await wrapper(page).evaluate((element) => getComputedStyle(element).getPropertyValue('--accent').trim());
    expect(accent).toBe('#8a5a00');
  });

  test('turning it back on restores dark after a reload', async ({ page }) => {
    await page.goto('/apps/data');
    await (await settled(page)).click();
    await expect(themeSwitch(page)).toHaveAttribute('aria-checked', 'false');
    await themeSwitch(page).click();
    await expect(themeSwitch(page)).toHaveAttribute('aria-checked', 'true');
    expect(await page.evaluate((key) => window.localStorage.getItem(key), KEY)).toBe('dark');

    await page.reload();
    await expect(await settled(page)).toHaveAttribute('aria-checked', 'true');
    await expect(wrapper(page)).toHaveAttribute('data-theme', 'dark');
    expect(await background(wrapper(page))).toBe(DARK_BG);
  });

  test('a light choice stays inside the Data app: / and /apps keep the dark palette', async ({ page }) => {
    await page.goto('/apps/data');
    await (await settled(page)).click();
    await expect(wrapper(page)).toHaveAttribute('data-theme', 'light');

    await page.goto('/');
    expect(await pageBackground(page)).toBe(DARK_BG);
    await expect(page.locator('[data-theme="light"]')).toHaveCount(0);

    await page.goto('/apps');
    expect(await pageBackground(page)).toBe(DARK_BG);
    await expect(page.locator('[data-theme="light"]')).toHaveCount(0);
  });

  test('works by keyboard: Tab reaches it and Space and Enter toggle it', async ({ page }) => {
    await page.goto('/apps/data');
    const control = await settled(page);
    await control.focus();
    await expect(control).toBeFocused();
    await page.keyboard.press('Space');
    await expect(control).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Enter');
    await expect(control).toHaveAttribute('aria-checked', 'true');

    // And it is in the Tab order, after the section tabs.
    await page.getByRole('navigation', { name: 'Data sections' }).getByRole('link', { name: 'Sales' }).focus();
    await page.keyboard.press('Tab');
    await expect(control).toBeFocused();
  });
});
