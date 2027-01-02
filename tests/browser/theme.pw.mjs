/* global document, getComputedStyle, window */
import { expect, test } from './fixtures.mjs';

const appearance = (page) => page.getByRole('group', { name: 'Appearance', exact: true });
const modeRadio = (page, name) => appearance(page).getByRole('radio', { name, exact: true });
const segment = (page, name) => appearance(page).locator(`label[for="theme-${name.toLowerCase()}"]`);
const tip = (page, name) => appearance(page).getByText(name, { exact: true });
const thumb = (page) => appearance(page).locator('.theme-thumb');

async function expectThumbAt(page, name) {
  const target = await segment(page, name).boundingBox();
  await expect
    .poll(async () => {
      const indicator = await thumb(page).boundingBox();
      return indicator.x + indicator.width / 2;
    })
    .toBeCloseTo(target.x + target.width / 2, 0);
}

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

async function expectTheme(page, mode, theme) {
  await expect(modeRadio(page, mode)).toBeChecked();
  await expect(appearance(page).getByRole('radio', { checked: true })).toHaveCount(1);
  const surface = () => page.locator('html').evaluate((node) => getComputedStyle(node).backgroundColor);
  if (theme === 'dark') await expect.poll(async () => luminance(await surface())).toBeLessThan(0.1);
  else await expect.poll(async () => luminance(await surface())).toBeGreaterThan(0.6);
}

async function expectReadable(page) {
  for (const locator of [
    page.getByRole('heading', { level: 1 }),
    page.getByText('Live reads and writes', { exact: true }),
    page.getByRole('status', { name: 'MIDI', exact: true }),
  ]) {
    const [text, background] = await locator.evaluate((node) => {
      const style = getComputedStyle(node);
      const surface = node.closest('.panel') ?? document.documentElement;
      return [style.color, getComputedStyle(surface).backgroundColor];
    });
    expect(contrast(text, background), 'text contrast').toBeGreaterThanOrEqual(4.5);
  }
}

test('selects and persists Light, Dark and System independently of the current OS theme', async ({ page, fp10 }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await fp10.start();
  await expectTheme(page, 'System', 'dark');
  await expectReadable(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await expectTheme(page, 'System', 'light');
  await expectReadable(page);

  await page.keyboard.press('Tab');
  await expect(modeRadio(page, 'System')).toBeFocused();
  const [outline, width, surface] = await modeRadio(page, 'System').evaluate((node) => {
    const label = node.labels[0];
    const style = getComputedStyle(label);
    const track = getComputedStyle(label.parentElement);
    return [style.outlineColor, parseFloat(style.outlineWidth), track.backgroundColor];
  });
  expect(width).toBeGreaterThanOrEqual(2);
  expect(contrast(outline, surface), 'focus contrast').toBeGreaterThanOrEqual(3);
  await page.keyboard.press('ArrowLeft');
  await expect(modeRadio(page, 'Dark')).toBeFocused();
  await expectTheme(page, 'Dark', 'dark');
  await expectThumbAt(page, 'Dark');
  // Briefly matching the OS must not clear an explicit choice.
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });
  await expectTheme(page, 'Dark', 'dark');
  await page.reload();
  await expectTheme(page, 'Dark', 'dark');

  // Deliberately choosing the current OS theme must still pin it.
  await segment(page, 'Light').click();
  await expectTheme(page, 'Light', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectTheme(page, 'Light', 'light');
  await page.reload();
  await expectTheme(page, 'Light', 'light');

  await segment(page, 'System').click();
  await expectTheme(page, 'System', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expectTheme(page, 'System', 'light');
  await page.reload();
  await expectTheme(page, 'System', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectTheme(page, 'System', 'dark');
});

test('slides one thumb without shifting the narrow header', async ({ page, fp10 }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
  await fp10.start();
  await expect(thumb(page)).toHaveCount(1);
  await expectTheme(page, 'System', 'dark');
  await expectThumbAt(page, 'System');
  const header = page.locator('main > header');
  const baseline = await header.boundingBox();
  await thumb(page).evaluate((node) => {
    node.addEventListener(
      'transitionrun',
      (event) => {
        node.dataset.observedMotion = event.propertyName;
      },
      { once: true },
    );
  });
  await segment(page, 'Light').click();
  await expectTheme(page, 'Light', 'light');
  await expect(thumb(page)).toHaveAttribute('data-observed-motion', 'translate');
  await expectThumbAt(page, 'Light');
  expect(await header.boundingBox()).toEqual(baseline);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.keyboard.press('ArrowRight');
  await expectTheme(page, 'Dark', 'dark');
  await expect(modeRadio(page, 'Dark')).toBeFocused();
  await expectThumbAt(page, 'Dark');
  await expect(thumb(page)).toHaveCSS('transition-duration', '0s');
  expect(await header.boundingBox()).toEqual(baseline);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('names each icon on hover or keyboard focus without persistent text or changing selection on hover', async ({
  page,
  fp10,
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await fp10.start();
  await expectTheme(page, 'System', 'dark');
  const names = ['Light', 'Dark', 'System'];
  for (const name of names) await expect(tip(page, name)).toBeHidden();
  const header = page.locator('main > header');
  const baseline = await header.boundingBox();

  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    for (const name of names) {
      await segment(page, name).hover();
      const tooltip = tip(page, name);
      await expect(tooltip).toBeInViewport({ ratio: 1 });
      for (const other of names.filter((other) => other !== name)) await expect(tip(page, other)).toBeHidden();
      const [ink, surface] = await tooltip.evaluate((node) => {
        const style = getComputedStyle(node);
        return [style.color, style.backgroundColor];
      });
      expect(contrast(ink, surface), 'tooltip contrast').toBeGreaterThanOrEqual(4.5);
      await expectTheme(page, 'System', colorScheme);
      await expectThumbAt(page, 'System');
    }
    await tip(page, 'System').hover();
    await expect(tip(page, 'System')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tip(page, 'System')).toBeHidden();
  }
  await page.getByRole('heading', { level: 1 }).hover();
  await page.keyboard.press('Tab');
  await expect(modeRadio(page, 'System')).toBeFocused();
  await expect(tip(page, 'System')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tip(page, 'System')).toBeHidden();
  await expect(modeRadio(page, 'System')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expectTheme(page, 'Dark', 'dark');
  await expect(tip(page, 'Dark')).toBeVisible();
  await expectThumbAt(page, 'Dark');
  expect(await header.boundingBox()).toEqual(baseline);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('honors an existing explicit preference before the appearance module loads', async ({ page, fp10 }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => window.localStorage.setItem('fp10.color-scheme', 'dark'));
  const holdModule = (route) => route.abort();
  await page.route('**/theme.mjs', holdModule);
  await fp10.start();
  await expect.poll(() => page.locator('html').evaluate((node) => getComputedStyle(node).colorScheme)).toBe('dark');
  await expect(appearance(page)).toBeHidden();
  await page.unroute('**/theme.mjs', holdModule);
  await page.reload();
  await expectTheme(page, 'Dark', 'dark');
});

test('starts in dark mode on a narrow screen without horizontal overflow', async ({ page, fp10 }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await fp10.start();
  await expectTheme(page, 'System', 'dark');
  expect(
    await appearance(page)
      .locator('label')
      .evaluateAll((labels) => labels.map((label) => label.control.ariaLabel)),
  ).toEqual(['Light', 'Dark', 'System']);
  const hasOverflow = () =>
    page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(await hasOverflow()).toBe(false);

  await expect(page.getByRole('button', { name: /^Main Tone / })).toBeEnabled();
  const modes = page.getByRole('group', { name: 'Keyboard mode', exact: true });
  await expect(modes.getByRole('button')).toHaveText(['Single', 'Split', 'Dual', 'Twin']);
  await expectReadable(page);
  for (const mode of ['Dark', 'Light']) {
    await segment(page, mode).click();
    await expectTheme(page, mode, mode.toLowerCase());
    for (const label of await appearance(page).locator('label').all()) {
      await expect(label).toBeInViewport({ ratio: 1 });
      const { width, height } = await label.boundingBox();
      expect(width).toBeGreaterThanOrEqual(44);
      expect(height).toBeGreaterThanOrEqual(44);
      const [icon, background] = await label.evaluate((node) => {
        const track = node.parentElement;
        const surface = node.control.checked ? track.querySelector('.theme-thumb') : track;
        return [getComputedStyle(node.querySelector('svg')).stroke, getComputedStyle(surface).backgroundColor];
      });
      expect(contrast(icon, background), 'segment icon contrast').toBeGreaterThanOrEqual(3);
    }
  }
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
  await expectTheme(page, 'System', 'light');
  await segment(page, 'Dark').click();
  await expectTheme(page, 'Dark', 'dark');
  await page.reload();
  await expectTheme(page, 'System', 'light');
});
