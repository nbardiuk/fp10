/* global document, getComputedStyle, window */
import { expect, test } from './fixtures.mjs';

const darkMode = (page) => page.getByRole('checkbox', { name: 'Dark mode', exact: true });

function luminance(color) {
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
  if (!rgb) throw new Error(`Expected an opaque sRGB color, got ${color}`);
  const [r, g, b] = rgb.slice(1).map((value) => {
    const channel = Number(value) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

async function expectTheme(page, theme) {
  await expect(darkMode(page)).toBeChecked({ checked: theme === 'dark' });
  const surface = () => page.locator('.hero').evaluate((node) => getComputedStyle(node).backgroundColor);
  if (theme === 'dark') await expect.poll(async () => luminance(await surface())).toBeLessThan(0.1);
  else await expect.poll(async () => luminance(await surface())).toBeGreaterThan(0.6);
}

async function expectReadable(page) {
  for (const locator of [page.locator('.hero'), page.getByText('Live reads and writes', { exact: true })]) {
    const [text, background] = await locator.evaluate((node) => {
      const style = getComputedStyle(node);
      const surface = node.closest('.hero, .panel');
      return [style.color, getComputedStyle(surface).backgroundColor];
    });
    expect(contrast(text, background), 'text contrast').toBeGreaterThanOrEqual(4.5);
  }
}

test('follows system theme changes until a keyboard choice, persists it, and can return to system', async ({
  page,
  fp10,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await fp10.start();
  await expectTheme(page, 'light');
  await expectReadable(page);

  await page.emulateMedia({ colorScheme: 'dark' });
  await expectTheme(page, 'dark');
  await expectReadable(page);
  await page.keyboard.press('Tab');
  await expect(darkMode(page)).toBeFocused();
  await expect(darkMode(page)).toHaveCSS('outline-style', 'solid');
  const [outline, width, surface] = await darkMode(page).evaluate((node) => {
    const style = getComputedStyle(node);
    return [style.outlineColor, parseFloat(style.outlineWidth), getComputedStyle(node.labels[0]).backgroundColor];
  });
  expect(width).toBeGreaterThanOrEqual(2);
  expect(contrast(outline, surface), 'focus contrast').toBeGreaterThanOrEqual(3);

  await page.keyboard.press('Space');
  await expectTheme(page, 'light');
  // Briefly matching the OS must not clear an explicit choice.
  await page.emulateMedia({ colorScheme: 'light' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.reload();
  await expectTheme(page, 'light');

  await page.getByText('Dark mode', { exact: true }).click();
  await expectTheme(page, 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expectTheme(page, 'light');
});

test('starts in dark mode on a narrow screen without horizontal overflow', async ({ page, fp10 }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await fp10.start();
  await expectTheme(page, 'dark');
  const hasOverflow = () =>
    page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(await hasOverflow()).toBe(false);

  await expect(page.getByRole('combobox', { name: 'Main Tone' })).toBeEnabled();
  const modes = page.getByRole('group', { name: 'Keyboard mode', exact: true });
  await expect(modes.getByRole('button')).toHaveText(['Single', 'Split', 'Dual', 'Twin']);
  await expectReadable(page);
  expect(await hasOverflow()).toBe(false);
});

test('can change the theme for the current page when storage is denied', async ({ page, fp10 }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Storage denied', 'SecurityError');
      },
    });
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await fp10.start();
  await expectTheme(page, 'light');
  await darkMode(page).check();
  await expectTheme(page, 'dark');
  await page.reload();
  await expectTheme(page, 'light');
});
