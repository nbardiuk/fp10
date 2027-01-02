/* global document, getComputedStyle, NodeFilter */
import { expect, test } from './fixtures.mjs';

const tempoValue = (page) => page.getByRole('spinbutton', { name: 'Tempo (BPM)', exact: true });
const tempoRange = (page) => page.getByRole('slider', { name: 'Tempo (BPM) range', exact: true });
const play = (page) => page.getByRole('button', { name: 'Start metronome', exact: true });
const enable = 'F0 41 10 00 00 00 28 12 01 00 03 06 01 75 F7';
const tempo120 = 'F0 41 10 00 00 00 28 12 01 00 03 09 00 78 7B F7';

async function start(page, fp10, width) {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.install();
  await fp10.start();
  await expect(play(page)).toBeEnabled();
  await expect(tempoValue(page)).toHaveValue('127');
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
}

test('Tempo presets and the marking follow drafts, pending writes, and readbacks without starting playback', async ({
  page,
  fp10,
}) => {
  await start(page, fp10, 320);
  const exact = tempoValue(page);
  const slider = tempoRange(page);
  const group = page.getByRole('group', { name: 'Tempo presets' });
  const preset = (bpm) => group.getByRole('button', { name: `${bpm} BPM`, exact: true });
  const selected = group.getByRole('button', { pressed: true });
  await expect(group.getByRole('button')).toHaveText(['60', '80', '100', '120', '140', '160']);
  await expect(selected).toHaveCount(0);
  await expect(page.getByText('Allegro', { exact: true })).toBeVisible();
  for (const [bpm, marking] of [
    [39, 'Grave'],
    [40, 'Largo'],
    [59, 'Largo'],
    [60, 'Adagio'],
    [75, 'Adagio'],
    [76, 'Andante'],
    [107, 'Andante'],
    [108, 'Moderato'],
    [119, 'Moderato'],
    [120, 'Allegro'],
    [167, 'Allegro'],
    [168, 'Presto'],
    [199, 'Presto'],
    [200, 'Prestissimo'],
    [500, 'Prestissimo'],
  ]) {
    await exact.fill(String(bpm));
    await expect(page.getByText(marking, { exact: true })).toBeVisible();
    if (bpm === 60 || bpm === 120) await expect(preset(bpm)).toHaveAttribute('aria-pressed', 'true');
    else await expect(selected).toHaveCount(0);
  }
  await exact.fill('501');
  await expect(page.getByText('Allegro', { exact: true })).toBeVisible();
  expect(await fp10.writes()).toEqual([enable]);

  await exact.fill('70');
  await preset(120).click();
  await expect(exact).toHaveValue('120');
  await expect(slider).toHaveValue('120');
  await expect(preset(120)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Allegro', { exact: true })).toBeVisible();
  const applying = page.getByRole('status', { name: 'Tempo', exact: true });
  await expect(applying).toHaveText('Applying Tempo');
  expect(await fp10.writes()).toEqual([enable]);
  await page.clock.runFor(600);
  await expect(applying).toBeEmpty();
  expect(await fp10.writes()).toEqual([enable, tempo120]);
  await preset(120).press('Space');
  await page.clock.runFor(200);
  expect(await fp10.writes()).toEqual([enable, tempo120]);

  await fp10.setTempo(80);
  await page.clock.runFor(1200);
  await expect(exact).toHaveValue('80');
  await expect(slider).toHaveValue('80');
  await expect(preset(80)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Andante', { exact: true })).toBeVisible();
  await fp10.setTempo(168);
  await page.clock.runFor(1200);
  await expect(slider).toHaveValue('168');
  await expect(page.getByText('Presto', { exact: true })).toBeVisible();
  await expect(selected).toHaveCount(0);
  await expect(play(page)).toBeEnabled();
  expect(await fp10.writes()).toEqual([enable, tempo120]);
  await page.getByRole('checkbox', { name: 'Live reads and writes' }).press('Space');
  await expect(preset(120)).toBeDisabled();
  expect(await fp10.writes()).toEqual([enable, tempo120]);
});

const textRects = (locator) =>
  locator.evaluate((element) => {
    const range = document.createRange();
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const rects = [];
    while (text.nextNode()) {
      range.selectNodeContents(text.currentNode);
      for (const { x, y, width, height } of range.getClientRects()) rects.push({ x, y, width, height });
    }
    return rects;
  });
const right = (box) => box.x + box.width;
const bottom = (box) => box.y + box.height;
const overlaps = (a, b) => a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a);

for (const { width, fontSize = 16, unitsMayWrap = false } of [
  { width: 320 },
  { width: 475 },
  { width: 940 },
  { width: 1089 },
  { width: 320, fontSize: 20 },
  { width: 320, fontSize: 24, unitsMayWrap: true },
]) {
  test(`fits every Tempo marking on the Tempo line at ${width}px with ${fontSize}px text`, async ({ page, fp10 }) => {
    await start(page, fp10, width);
    if (fontSize !== 16) await page.addStyleTag({ content: `:root { font-size: ${fontSize}px; }` });
    expect(await page.locator('html').evaluate((root) => getComputedStyle(root).fontSize)).toBe(`${fontSize}px`);
    const exact = tempoValue(page);
    const slider = tempoRange(page);
    const label = page.locator('label[for="tempo"]');
    const card = page.locator('#tempo-control');
    const group = page.getByRole('group', { name: 'Tempo presets' });
    for (const [bpm, marking] of [
      [30, 'Grave'],
      [50, 'Largo'],
      [70, 'Adagio'],
      [90, 'Andante'],
      [110, 'Moderato'],
      [140, 'Allegro'],
      [180, 'Presto'],
      [220, 'Prestissimo'],
    ]) {
      await exact.fill(String(bpm));
      const mark = card.getByText(marking, { exact: true });
      await expect(mark).toBeVisible();
      const lines = await textRects(mark);
      expect(lines, marking).toHaveLength(1);
      const [ink] = lines;
      const labelInk = await textRects(label);
      expect(labelInk.length).toBeGreaterThan(0);
      for (const fragment of unitsMayWrap ? labelInk.slice(0, 1) : labelInk) {
        const centerDifference = Math.abs(fragment.y + fragment.height / 2 - (ink.y + ink.height / 2));
        expect(centerDifference, `Tempo and ${marking} should share a text line`).toBeLessThan(3);
      }
      const [markBox, cardBox, ...neighbors] = await Promise.all(
        [mark, card, label, slider, exact, group].map((item) => item.boundingBox()),
      );
      expect(ink.width).toBeGreaterThan(0);
      expect(ink.x).toBeGreaterThanOrEqual(Math.max(cardBox.x, markBox.x));
      expect(right(ink)).toBeLessThanOrEqual(Math.min(right(cardBox), right(markBox), width));
      expect(ink.y).toBeGreaterThanOrEqual(cardBox.y);
      expect(bottom(ink)).toBeLessThanOrEqual(bottom(cardBox));
      const [, ...controls] = neighbors;
      expect(controls.every((box) => !overlaps(ink, box))).toBe(true);
      for (const fragment of labelInk) {
        expect(fragment.x).toBeGreaterThanOrEqual(cardBox.x);
        expect(right(fragment)).toBeLessThanOrEqual(right(cardBox));
        expect(overlaps(ink, fragment)).toBe(false);
        expect(controls.every((box) => !overlaps(fragment, box))).toBe(true);
      }
    }

    const [labelBox, sliderBox, exactBox, markingBox] = await Promise.all(
      [label, slider, exact, card.getByText('Prestissimo', { exact: true })].map((item) => item.boundingBox()),
    );
    let previous;
    for (const bpm of [60, 80, 100, 120, 140, 160]) {
      const button = group.getByRole('button', { name: `${bpm} BPM`, exact: true });
      await expect(button).toBeVisible();
      const buttonBox = await button.boundingBox();
      const [ink] = await textRects(button);
      expect(buttonBox.y).toBeGreaterThanOrEqual(Math.max(...[labelBox, sliderBox, exactBox, markingBox].map(bottom)));
      expect(buttonBox.x).toBeGreaterThanOrEqual(0);
      expect(right(buttonBox)).toBeLessThanOrEqual(width);
      expect(ink.x).toBeGreaterThanOrEqual(buttonBox.x);
      expect(right(ink)).toBeLessThanOrEqual(right(buttonBox));
      if (previous) {
        expect(buttonBox.y).toBeCloseTo(previous.y, 1);
        expect(buttonBox.x).toBeGreaterThanOrEqual(right(previous));
      }
      previous = buttonBox;
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(await fp10.writes()).toEqual([enable]);
  });
}

for (const width of [320, 1089]) {
  test(`puts Downbeat before Beat on one row with independent writes at ${width}px`, async ({ page, fp10 }) => {
    await start(page, fp10, width);
    const beat = page.getByRole('combobox', { name: 'Beat', exact: true });
    const downbeat = page.getByRole('checkbox', { name: 'Downbeat', exact: true });
    const bellTarget = page.locator('label[for="downbeat"]');
    await expect(beat).toBeEnabled();
    await expect(downbeat).toBeChecked();
    await expect(bellTarget.getByText('Downbeat', { exact: true })).toBeVisible();
    await beat.scrollIntoViewIfNeeded();
    const selectBox = await beat.boundingBox();
    const labelBox = await bellTarget.boundingBox();
    expect(right(labelBox)).toBeLessThan(selectBox.x);
    expect(selectBox.y + selectBox.height / 2).toBeCloseTo(labelBox.y + labelBox.height / 2, 0);
    expect(selectBox.width).toBeGreaterThanOrEqual(80);
    for (const { x, width: targetWidth, height } of [selectBox, labelBox]) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x + targetWidth).toBeLessThanOrEqual(width);
      expect(targetWidth).toBeGreaterThanOrEqual(44);
      expect(height).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

    await downbeat.focus();
    await page.keyboard.press('Tab');
    await expect(beat).toBeFocused();
    await beat.selectOption({ label: '12/8' });
    await page.clock.runFor(600);
    await expect(beat).toHaveValue('12');
    await expect(downbeat).toBeChecked();
    const beat128 = 'F0 41 10 00 00 00 28 12 01 00 02 1F 0C 52 F7';
    expect(await fp10.writes()).toEqual([enable, beat128]);
    await bellTarget.locator('svg').click();
    await page.clock.runFor(600);
    await expect(downbeat).not.toBeChecked();
    await expect(beat).toHaveValue('12');
    await expect(play(page)).toBeEnabled();
    expect(await fp10.writes()).toEqual([enable, beat128, 'F0 41 10 00 00 00 28 12 01 00 02 23 00 5A F7']);
  });
}
