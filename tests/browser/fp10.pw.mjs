/* global document, getComputedStyle */
import { expect, test } from './fixtures.mjs';

// Literal expected DT1 packets, independent of the emulator's encoder.
const enable = 'F0 41 10 00 00 00 28 12 01 00 03 06 01 75 F7';
const metronomeToggle = 'F0 41 10 00 00 00 28 12 01 00 05 09 00 71 F7';
const tempo128 = 'F0 41 10 00 00 00 28 12 01 00 03 09 01 00 72 F7';
const tempo129 = 'F0 41 10 00 00 00 28 12 01 00 03 09 01 01 71 F7';
const volume49 = 'F0 41 10 00 00 00 28 12 01 00 02 13 31 39 F7';
const tuning4402 = 'F0 41 10 00 00 00 28 12 01 00 02 18 02 02 61 F7';
const tuning4401 = 'F0 41 10 00 00 00 28 12 01 00 02 18 02 01 62 F7';
const brillianceMinus3 = 'F0 41 10 00 00 00 28 12 01 00 02 1C 3D 24 F7';
const brillianceMinus4 = 'F0 41 10 00 00 00 28 12 01 00 02 1C 3C 25 F7';
const grandPiano = 'F0 41 10 00 00 00 28 12 01 00 02 07 00 00 00 76 F7';
const split = 'F0 41 10 00 00 00 28 12 01 00 02 00 01 7C F7';
const dual = 'F0 41 10 00 00 00 28 12 01 00 02 00 02 7B F7';
const twin = 'F0 41 10 00 00 00 28 12 01 00 02 00 03 7A F7';
const single = 'F0 41 10 00 00 00 28 12 01 00 02 00 00 7D F7';
const splitPoint61 = 'F0 41 10 00 00 00 28 12 01 00 02 01 3D 3F F7';
const splitPoint60 = 'F0 41 10 00 00 00 28 12 01 00 02 01 3C 40 F7';
const tempoField = (page) => page.getByRole('spinbutton', { name: 'Tempo (BPM)', exact: true });
const applying = (page) => page.getByRole('status').filter({ hasText: /^Applying / });

function layoutBoxes(...locators) {
  return Promise.all(
    locators.map((locator) =>
      locator.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        const { scrollLeft, scrollTop } = document.scrollingElement;
        return [x + scrollLeft, y + scrollTop, width, height];
      }),
    ),
  );
}
const live = (page) => page.getByRole('checkbox', { name: 'Live reads and writes', exact: true });
const devices = (page) => page.getByRole('combobox', { name: 'MIDI device' });
const midiStatus = (page) => page.getByRole('status', { name: 'MIDI', exact: true });

async function expectNoApplyingTooltip(page) {
  await expect(page.locator('.control').getByRole('tooltip', { includeHidden: true })).toHaveCount(0);
  await expect(page.locator('[data-applying][title], [data-applying] [title]')).toHaveCount(0);
}

function captureConsole(page) {
  const messages = [];
  page.on('console', (message) => messages.push({ type: message.type(), text: message.text() }));
  return messages;
}

function watchConsole(page) {
  const messages = captureConsole(page);
  return (type, text) => expect.poll(() => messages).toContainEqual({ type, text: `[FP-10] ${text}` });
}

async function waitForArming(page) {
  await expect(live(page)).toBeChecked();
  await expect(tempoField(page)).toBeEnabled();
}

test('starts live reads and arms the unique FP-10 without writing settings', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  await fp10.start();
  await waitForArming(page);
  await expect(devices(page)).toHaveValue('["fp10-in","fp10-out"]');
  await expect(devices(page).locator('option')).toHaveCount(1);
  await expect(modeButton(page, 'Single')).toBeEnabled();
  await expectSelectedMode(page, 'Single');
  await expect(page.getByText(/^Set /)).toHaveCount(0);
  await expect(volumeSlider(page, 'Master volume')).toHaveCount(1);
  await logged('info', 'FP-10 setup family CF15C, map 01 confirmed.');
  await logged('debug', 'Beat: 4/4 (raw 04).');
  await logged('debug', 'Downbeat: On (raw 01).');
  await expect(page.getByText('Diagnostics', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Beat: 4/4 (raw 04).', { exact: true })).toHaveCount(0);
  expect((await fp10.snapshot()).requests).toEqual([true]);
  expect(await fp10.writes()).toEqual([enable]);
});

test('restarting due polls continues the rotation without preferring Volume', async ({ page, fp10 }) => {
  const start = Date.UTC(2026, 0, 1);
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start + 1_000);
  await fp10.start();
  const readAddresses = async () =>
    (await fp10.snapshot()).traffic.filter(({ kind }) => kind === 'read').map(({ address }) => address);

  await page.clock.runFor(0);
  expect(await readAddresses()).toEqual(['01000213']);
  await live(page).press('Space');
  await live(page).press('Space');
  await page.clock.runFor(0);
  expect(await readAddresses()).toEqual(['01000213', '0100010F']);
});

test('polls Volume and Tempo every second but reads Setup and Map only once', async ({ page, fp10 }) => {
  const start = Date.UTC(2026, 0, 1);
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start + 1_000);
  await fp10.start();
  await page.clock.runFor(2_100);

  const reads = (await fp10.snapshot()).traffic.filter(({ kind }) => kind === 'read');
  const times = (address) => reads.filter((read) => read.address === address).map(({ at }) => at);
  const elapsed = (address) => {
    const stamps = times(address);
    return stamps.map((at) => at - stamps[0]);
  };
  expect({ volume: elapsed('01000213'), tempo: elapsed('01000108') }).toEqual({
    volume: [0, 1_000, 2_000],
    tempo: [0, 1_000, 2_000],
  });
  expect(times('01000000')).toHaveLength(1);
  expect(times('01000800')).toHaveLength(1);
});

test('keeps MIDI device selection named without a second visible header label', async ({ page, fp10 }) => {
  await fp10.start();
  await waitForArming(page);
  const connection = page.getByRole('region', { name: 'MIDI', exact: true });
  await expect(connection.getByRole('heading', { name: 'MIDI', exact: true })).toBeVisible();
  const picker = devices(page);
  await expect(picker).toHaveAccessibleName('MIDI device');
  await expect(picker).toBeEnabled();
  await expect(midiStatus(page)).toHaveText('MIDI writes enabled.');
  const label = connection.getByText('MIDI device', { exact: true });
  for (const width of [1200, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const { width: labelWidth, height: labelHeight } = await label.boundingBox();
    expect(labelWidth).toBeLessThanOrEqual(1);
    expect(labelHeight).toBeLessThanOrEqual(1);
    await expect(picker).toBeInViewport({ ratio: 1 });
    await expect(live(page)).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

for (const width of [1200, 320]) {
  test(`keeps controls in place while the MIDI status changes at ${width}px`, async ({ page, fp10 }) => {
    await page.setViewportSize({ width, height: 800 });
    await fp10.start();
    const status = midiStatus(page);
    await expect(status).toHaveText('MIDI writes enabled.');
    const boxes = () => layoutBoxes(volumeSlider(page, 'Master volume'), tempoField(page), modeButton(page, 'Single'));
    const before = await boxes();
    await fp10.setModeOnNextRead(127);
    await expect(status).toHaveText(/Keyboard mode changes locked: Read a recognized value/);
    await expect(status).toBeVisible();
    if (width === 320) {
      expect(
        await status.evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getClientRects().length;
        }),
      ).toBeGreaterThan(1);
    }
    expect(await boxes()).toEqual(before);
    await fp10.setModeOnNextRead(0);
    await expect(status).toHaveText('MIDI writes enabled.');
    expect(await boxes()).toEqual(before);
    await live(page).press('Space');
    await expect(status).toHaveText(/Writes paused/);
    expect(await boxes()).toEqual(before);
    await live(page).press('Space');
    await expect(status).toHaveText('MIDI writes enabled.');
    expect(await boxes()).toEqual(before);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(await fp10.writes()).toEqual([enable]);
  });
}

test('keeps the compact screenshot controls and explanations accessible at 320px', async ({ page, fp10 }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await fp10.start();
  await waitForArming(page);
  const liveControl = live(page);
  const liveIcon = page.locator('label[for="live"] svg[aria-hidden="true"]');
  const tooltip = page.getByRole('tooltip', { name: 'Read settings and send edits to the piano when checked.' });
  await expect(liveIcon).toBeVisible();
  await expect(liveControl).toHaveAccessibleDescription('Read settings and send edits to the piano when checked.');
  await expect(tooltip).toBeHidden();
  await liveIcon.hover();
  await expect(tooltip).toBeInViewport({ ratio: 1 });
  await tooltip.hover();
  await expect(tooltip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await page.getByRole('heading', { level: 1 }).hover();
  await devices(page).press('Tab');
  await expect(liveControl).toBeFocused();
  await expect(tooltip).toBeInViewport({ ratio: 1 });
  await expect(liveControl).toBeChecked();
  await page.keyboard.press('Space');
  await expect(liveControl).not.toBeChecked();
  await expect(midiStatus(page)).toHaveText(/Writes paused/);
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await expect(liveControl).toBeFocused();

  const strip = page.getByRole('toolbar', { name: 'Transpose keys', exact: true });
  await expect(strip).toHaveAccessibleDescription(
    'Labels preview sounding pitches. Pick a key to make it sound as C4.',
  );
  await expect(page.getByRole('button', { name: 'Start metronome', exact: true })).toBeVisible();
  for (const hidden of [
    page.getByText('Live reads and writes', { exact: true }),
    page.getByRole('heading', { name: 'Settings', exact: true }),
    page.locator('#metronome-heading'),
    page.locator('#transpose-key-help'),
  ]) {
    const { width, height } = await hidden.boundingBox();
    expect(width).toBeLessThanOrEqual(1);
    expect(height).toBeLessThanOrEqual(1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('recovers after MIDI permission denial only when Connect MIDI is clicked', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  await fp10.start({ denyRequests: 1 });
  await logged('error', 'MIDI SysEx access failed (NotAllowedError): Denied by the test fixture');
  await expect(midiStatus(page)).toHaveText(/MIDI SysEx permission denied/);
  await expect(tempoField(page)).toBeDisabled();
  expect((await fp10.snapshot()).requests).toEqual([true]);
  expect((await fp10.snapshot()).traffic).toEqual([]);
  await page.getByRole('button', { name: 'Connect MIDI' }).click();
  await waitForArming(page);
  await expect(tempoField(page)).toBeEnabled();
  expect((await fp10.snapshot()).requests).toEqual([true, true]);
  await expect(midiStatus(page)).toHaveText(/MIDI writes enabled/);
  expect(await fp10.writes()).toEqual([enable]);

  await live(page).press('Space');
  await expect(midiStatus(page)).toHaveText(/Writes paused/);
  await fp10.disconnect();
  await expect(midiStatus(page)).toHaveText(/No MIDI device/);
  await fp10.reconnect();
  await expect(midiStatus(page)).toHaveText(/Select a MIDI device/);
});

test('metronome Play and Stop follow readbacks and send one guarded toggle each', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  await page.clock.install();
  await fp10.start({ holdOpens: true });
  const status = page.getByRole('status', { name: 'Metronome', exact: true });
  const card = page.locator('#metronome-control');
  const metronome = card.getByRole('button');
  const icon = (action) => metronome.locator(`[data-metronome-icon="${action}"]`);
  const expectAction = async (action, name) => {
    await expect(metronome).toHaveAccessibleName(name);
    await expect(icon(action)).toBeVisible();
    for (const other of ['start', 'stop', 'unknown'].filter((value) => value !== action)) {
      await expect(icon(other)).toBeHidden();
    }
  };
  await expectAction('unknown', 'Metronome state unavailable');
  await expect(metronome).toBeDisabled();
  expect(await fp10.writes()).toEqual([]);

  await fp10.releaseOpens();
  await waitForArming(page);
  await expect(metronome).toBeEnabled();
  await expectAction('start', 'Start metronome');

  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  const before = await layoutBoxes(card, metronome);
  await metronome.click();
  await expectAction('stop', 'Stop metronome');
  await expect(status).toHaveText('Applying Metronome');
  await expect(card).toHaveCSS('border-top-style', 'dashed');
  await expectNoApplyingTooltip(page);
  expect(await layoutBoxes(card, metronome)).toEqual(before);
  expect(await fp10.writes()).toEqual([enable]);
  await page.clock.runFor(600);
  await logged('info', 'Metronome on verified.');
  await expectAction('stop', 'Stop metronome');
  await expect(status).toBeEmpty();
  await expect(card).toHaveCSS('border-top-style', 'solid');
  expect(await layoutBoxes(card, metronome)).toEqual(before);
  expect(await fp10.writes()).toEqual([enable, metronomeToggle]);

  await metronome.press('Space');
  await expectAction('start', 'Start metronome');
  await expect(metronome).toBeFocused();
  await expect(metronome).toHaveCSS('outline-style', 'solid');
  await expect(status).toHaveText('Applying Metronome');
  await page.clock.runFor(600);
  await logged('info', 'Metronome off verified.');
  await expect(status).toBeEmpty();
  await fp10.setMetronome(true);
  await page.clock.runFor(1200);
  await expectAction('stop', 'Stop metronome');
  expect(await fp10.writes()).toEqual([enable, metronomeToggle, metronomeToggle]);

  await page.setViewportSize({ width: 320, height: 800 });
  const downbeat = namedField(page, 'Downbeat');
  await expect(downbeat).toBeChecked();
  await expect(downbeat).toBeEnabled();
  const bell = page.locator('label[for="downbeat"] svg[aria-hidden="true"]');
  await expect(bell).toBeVisible();
  const { width, height } = await metronome.boundingBox();
  expect(width).toBeGreaterThanOrEqual(44);
  expect(height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await bell.click();
  await page.clock.runFor(600);
  await logged('info', 'Downbeat Off verified.');
  await expect(downbeat).not.toBeChecked();

  await fp10.disconnect();
  await expect(metronome).toBeDisabled();
  await expectAction('unknown', 'Metronome state unavailable');
  const downbeatOff = 'F0 41 10 00 00 00 28 12 01 00 02 23 00 5A F7';
  expect(await fp10.writes()).toEqual([enable, metronomeToggle, metronomeToggle, downbeatOff]);
});

for (const width of [1089, 320]) {
  test(`places Play before Metronome volume and Tempo without shifting controls at ${width}px`, async ({
    page,
    fp10,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const logged = watchConsole(page);
    await page.clock.install();
    await fp10.start({ mode: 2 });
    const volume = volumeSlider(page, 'Metronome volume');
    const master = volumeSlider(page, 'Master volume');
    const play = page.getByRole('button', { name: /^(Start|Stop) metronome$/ });
    const tempo = numericFields(page, 'Tempo (BPM)').slider;
    const beat = namedField(page, 'Beat');
    const downbeat = namedField(page, 'Downbeat');
    await expect(play).toBeEnabled();
    await expect(tempo).toBeEnabled();
    await expect(volume).toBeEnabled();
    await expect(volume).toHaveCount(1);
    await expect(master).toHaveValue('33');
    const boxes = () => layoutBoxes(volume, play, tempo, beat, downbeat, master);
    const before = await boxes();
    const [[vx, vy, vw, vh], [px, py, pw, ph], [, ty]] = before;
    if (width === 1089) {
      expect(px + pw).toBeLessThan(vx);
      expect(vy + vh / 2).toBeCloseTo(py + ph / 2, 0);
    } else {
      expect(py + ph).toBeLessThanOrEqual(vy);
    }
    expect(vw).toBeGreaterThanOrEqual(44);
    expect(pw).toBeGreaterThanOrEqual(44);
    expect(vy + vh).toBeLessThan(ty);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
    await play.focus();
    await page.keyboard.press('Tab');
    await expect(volume).toBeFocused();
    await volume.press('ArrowRight');
    await expect(volume).toBeFocused();
    await expect(volume).toHaveValue('6');
    await expect(page.getByRole('status', { name: 'Metronome volume', exact: true })).toHaveText(
      'Applying Metronome volume',
    );
    await page.keyboard.press('Tab');
    await expect(tempo).toBeFocused();
    expect(await boxes()).toEqual(before);
    await page.clock.runFor(600);
    await logged('info', 'Metronome volume 6 verified.');
    expect(await fp10.writes()).toEqual([enable, 'F0 41 10 00 00 00 28 12 01 00 02 21 06 56 F7']);
    expect(await boxes()).toEqual(before);

    await fp10.setMetronomeVolume(127);
    await page.clock.runFor(1200);
    await expect(volume).toBeDisabled();
    await expect(volume).toHaveCSS('opacity', '0');
    expect(await boxes()).toEqual(before);
    await expect(play).toBeEnabled();
    await expect(master).toHaveValue('33');
  });
}

test('compact volume sliders sync independently and honor the live write guard at 320px', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.clock.install();
  await fp10.start();
  const master = volumeSlider(page, 'Master volume');
  const metronome = volumeSlider(page, 'Metronome volume');
  const metronomeVolume8 = 'F0 41 10 00 00 00 28 12 01 00 02 21 08 54 F7';
  for (const [slider, min, max, initial] of [
    [master, '0', '100', '33'],
    [metronome, '1', '10', '5'],
  ]) {
    await expect(slider).toBeEnabled();
    await expect(slider).toHaveValue(initial);
    await expect(slider).toHaveAttribute('type', 'range');
    await expect(slider).toHaveAttribute('min', min);
    await expect(slider).toHaveAttribute('max', max);
    await expect(slider).toHaveAttribute('step', '1');
    const row = page.locator('.control').filter({ has: slider });
    const icon = row.locator('svg[aria-hidden="true"]');
    await expect(icon).toBeVisible();
    await expect(row.locator('output, .range-limits, input[type="number"], [title]')).toHaveCount(0);
    await expect(row.getByText(initial, { exact: true })).toHaveCount(0);
    const [glyph, input] = await layoutBoxes(icon, slider);
    expect(glyph[0] + glyph[2]).toBeLessThan(input[0]);
    expect(glyph[1]).toBeGreaterThan(input[1]);
    expect(glyph[1] + glyph[3]).toBeLessThanOrEqual(input[1] + input[3]);
    expect(input[2]).toBeGreaterThanOrEqual(44);
    expect(input[3]).toBeGreaterThanOrEqual(44);
    expect(input[0] + input[2]).toBeLessThanOrEqual(320);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await fp10.setVolume(48);
  await expect(master).toHaveValue('48');
  await expect(metronome).toHaveValue('5');
  await fp10.setMetronomeVolume(7);
  await expect(metronome).toHaveValue('7');
  await expect(master).toHaveValue('48');
  expect(await fp10.writes()).toEqual([enable]);

  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  await master.press('ArrowRight');
  await expect(master).toBeFocused();
  await expect(master).toHaveCSS('outline-style', 'solid');
  await expect(master).toHaveValue('49');
  await expect(metronome).toHaveValue('7');
  await expect(applying(page)).toHaveText('Applying Master volume');
  await page.clock.runFor(600);
  await page.clock.resume();
  await logged('info', 'Master volume 49 verified.');
  await metronome.press('ArrowRight');
  await expect(metronome).toHaveValue('8');
  await expect(master).toHaveValue('49');
  await logged('info', 'Metronome volume 8 verified.');
  expect(await fp10.writes()).toEqual([enable, volume49, metronomeVolume8]);

  await live(page).press('Space');
  await expect(master).toBeDisabled();
  await expect(metronome).toBeDisabled();
  await metronome.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await metronome.boundingBox();
  await page.mouse.click(x + width / 2, y + height / 2);
  await expect(metronome).toHaveValue('8');
  expect(await fp10.writes()).toEqual([enable, volume49, metronomeVolume8]);
  await live(page).press('Space');
  await fp10.setVolume(127);
  await expect(master).toBeDisabled();
  await expect(master).toHaveCSS('opacity', '0');
  await expect(master).toHaveAttribute('aria-valuetext', 'Not read');
  await expect(metronome).toBeEnabled();
  await fp10.disconnect();
  await expect(devices(page)).toHaveValue('');
  await expect(live(page)).toBeChecked();
  await expect(master).toBeDisabled();
  await expect(metronome).toBeDisabled();
  expect(await fp10.writes()).toEqual([enable, volume49, metronomeVolume8]);
});

test('exact edits and slider steps share signed and fractional values without rounding invalid drafts', async ({
  page,
  fp10,
}) => {
  const logged = watchConsole(page);
  await page.setViewportSize({ width: 320, height: 740 });
  await fp10.start();
  await waitForArming(page);
  const tuning = numericFields(page, 'Master tuning (Hz)');
  const brilliance = numericFields(page, 'Brilliance');
  await expect(tuning.slider).toHaveValue('440');
  await expect(tuning.exact).toHaveValue('440');
  await expect(brilliance.exact).toHaveValue('0');

  await tuning.exact.fill('440.25');
  await tuning.exact.press('Enter');
  await logged('warning', 'Master tuning: invalid value. Nothing sent.');
  await expect(tuning.exact).toHaveValue('440.25');
  await expect(tuning.slider).toHaveValue('440');
  expect(await fp10.writes()).toEqual([enable]);
  await tuning.exact.fill('440.2');
  await tuning.exact.press('Enter');
  await expect(tuning.slider).toHaveValue('440.2');
  await logged('info', 'Master tuning 440.2 Hz verified.');
  await tuning.slider.press('ArrowLeft');
  await expect(tuning.exact).toHaveValue('440.1');
  await logged('info', 'Master tuning 440.1 Hz verified.');

  await brilliance.exact.fill('-3');
  await expect(brilliance.slider).toHaveValue('0');
  await tempoField(page).focus();
  await expect(brilliance.slider).toHaveValue('-3');
  await logged('info', 'Brilliance -3 verified.');
  await brilliance.slider.press('ArrowLeft');
  await expect(brilliance.exact).toHaveValue('-4');
  await logged('info', 'Brilliance -4 verified.');
  await expect(applying(page)).toHaveCount(0);
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  expect(fits).toBe(true);
  expect(await fp10.writes()).toEqual([enable, tuning4402, tuning4401, brillianceMinus3, brillianceMinus4]);
});

test('Master tuning presets select exact values and stay in sync without changing the existing write guards', async ({
  page,
  fp10,
}) => {
  const logged = watchConsole(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.clock.install();
  await fp10.start();
  const presets = page.getByRole('group', { name: 'A4 tuning presets' });
  const button = (hz) => presets.getByRole('button', { name: `${hz} Hz`, exact: true });
  const selected = presets.getByRole('button', { pressed: true });
  const { exact, slider } = numericFields(page, 'Master tuning (Hz)');
  const status = page.getByRole('status', { name: 'Master tuning', exact: true });
  const tuning441 = 'F0 41 10 00 00 00 28 12 01 00 02 18 02 0A 59 F7';
  const tuning442 = 'F0 41 10 00 00 00 28 12 01 00 02 18 02 14 4F F7';
  const tuning443 = 'F0 41 10 00 00 00 28 12 01 00 02 18 02 1E 45 F7';
  await expect(presets.getByRole('button')).toHaveText(['440 Hz', '442 Hz']);
  await expect(button(440)).toBeEnabled();
  await expect(selected).toHaveText('440 Hz');
  await expect(exact).toHaveValue('440');
  await expect(slider).toHaveValue('440');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await exact.fill('445.1');
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  await button(442).click();
  await expect(status).toHaveText('Applying Master tuning');
  await expect(selected).toHaveText('442 Hz');
  await expect(exact).toHaveValue('442');
  await expect(slider).toHaveValue('442');
  expect(await fp10.writes()).toEqual([enable]);
  await page.clock.runFor(600);
  await page.clock.resume();
  await logged('info', 'Master tuning 442.0 Hz verified.');
  await button(442).click();
  await expect(status).toBeEmpty();
  expect(await fp10.writes()).toEqual([enable, tuning442]);
  for (const hz of [441, 443]) {
    await exact.fill(String(hz));
    await exact.press('Enter');
    await expect(exact).toHaveValue(String(hz));
    await expect(slider).toHaveValue(String(hz));
    await expect(selected).toHaveCount(0);
    await logged('info', `Master tuning ${hz}.0 Hz verified.`);
  }
  expect(await fp10.writes()).toEqual([enable, tuning442, tuning441, tuning443]);

  await exact.fill('440.2');
  await exact.press('Enter');
  await expect(slider).toHaveValue('440.2');
  await expect(selected).toHaveCount(0);
  await logged('info', 'Master tuning 440.2 Hz verified.');
  await fp10.setTuning(440);
  await expect(selected).toHaveText('440 Hz');
  await expect(exact).toHaveValue('440');
  await expect(slider).toHaveValue('440');

  await live(page).press('Space');
  await expect(button(442)).toBeDisabled();
  await expect(selected).toHaveText('440 Hz');
  await button(442).scrollIntoViewIfNeeded();
  const { x, y, width, height } = await button(442).boundingBox();
  expect(width).toBeGreaterThanOrEqual(44);
  expect(height).toBeGreaterThanOrEqual(44);
  await page.mouse.click(x + width / 2, y + height / 2);
  await expect(selected).toHaveText('440 Hz');
  expect(await fp10.writes()).toEqual([enable, tuning442, tuning441, tuning443, tuning4402]);
});

test('a submitted setting keeps its geometry and dashed border until the latest edit confirms', async ({
  page,
  fp10,
}) => {
  const logged = watchConsole(page);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.clock.install();
  await fp10.start();
  await waitForArming(page);
  const tempo = tempoField(page);
  const card = page.locator('#tempo-control');
  const status = page.getByRole('status', { name: 'Tempo', exact: true });
  const boxes = () => layoutBoxes(tempo, card, page.locator('#metronome-control'));
  await expect(tempo).toHaveValue('127');
  await expect(page.getByText(/^Piano:/)).toHaveCount(0);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);

  await tempo.fill('128');
  await expect(tempo).toBeFocused();
  await expect(applying(page)).toHaveCount(0);
  expect(await fp10.writes()).toEqual([enable]);
  const before = await boxes();
  await expect(card).toHaveCSS('border-top-style', 'solid');

  await tempo.press('Enter');
  await expect(status).toHaveText('Applying Tempo');
  await expect(status).toHaveCSS('clip-path', 'inset(50%)');
  await expect(applying(page)).toHaveCount(1);
  await expect(card).toHaveCSS('border-top-style', 'dashed');
  await expect(tempo).toBeFocused();
  await expect(tempo).toHaveCSS('outline-style', 'solid');
  await expect(tempo).toHaveAccessibleDescription('');
  await expectNoApplyingTooltip(page);
  await tempo.hover();
  await expectNoApplyingTooltip(page);
  expect(await boxes()).toEqual(before);
  expect(await fp10.writes()).toEqual([enable]);
  await page.clock.runFor(0);
  await expect(status).toHaveText('Applying Tempo');
  expect(await fp10.writes()).toEqual([enable, tempo128]);
  await tempo.fill('129');
  await tempo.press('Enter');
  await page.clock.runFor(6);
  expect(await fp10.writes()).toEqual([enable, tempo128, tempo129]);
  await expect(status).toHaveText('Applying Tempo');
  await expect(tempo).toHaveValue('129');
  await page.clock.runFor(500);
  await logged('info', 'Tempo 129 BPM verified.');
  await expect(applying(page)).toHaveCount(0);
  await expect(card).toHaveCSS('border-top-style', 'solid');
  await expect(tempo).toHaveAccessibleDescription('');
  await expect(tempo).toHaveValue('129');
  expect(await boxes()).toEqual(before);
});

test('steps tempo immediately, does not repeat on blur, and locks writes on a mismatched reply', async ({
  page,
  fp10,
}) => {
  const logged = watchConsole(page);
  await fp10.start();
  const tempo = tempoField(page);
  await waitForArming(page);
  await expect(tempo).toHaveValue('127');
  await tempo.press('ArrowUp');
  await logged('info', 'Tempo 128 BPM verified.');
  await expect(tempo).toBeFocused();
  await expect(tempo).toHaveValue('128');
  expect(await fp10.writes()).toEqual([enable, tempo128]);
  const reads = await fp10.readCount('01000108');
  await tempo.press('Tab');
  await expect.poll(() => fp10.readCount('01000108')).toBeGreaterThan(reads);
  expect(await fp10.writes()).toEqual([enable, tempo128]);

  await fp10.refuseNextWrite('01000309');
  await tempo.press('ArrowUp');
  await logged('error', 'Readback mismatch: Tempo expected 129 BPM, received 128 BPM.');
  await expect(tempo).toBeDisabled();
  await expect(tempo).toHaveValue('128');
  await expect(applying(page)).toHaveCount(0);
  const readsAfterMismatch = await fp10.readCount('01000213');
  await expect.poll(() => fp10.readCount('01000213')).toBeGreaterThan(readsAfterMismatch);
  expect(await fp10.writes()).toEqual([enable, tempo128, tempo129]);

  await live(page).press('Space');
  await live(page).press('Space');
  await expect(tempo).toBeEnabled();
  expect(await fp10.writes()).toEqual([enable, tempo128, tempo129, enable]);
});

const modeButtons = (page) => page.getByRole('group', { name: 'Keyboard mode', exact: true });
const modeButton = (page, name) => modeButtons(page).getByRole('button', { name, exact: true });
const modeStatus = (page, name) => modeButtons(page).getByRole('status', { name, exact: true });

async function expectSelectedMode(page, name) {
  const pressed = modeButtons(page).getByRole('button', { pressed: true });
  if (name) {
    await expect(pressed).toHaveCount(1);
    await expect(pressed).toHaveAccessibleName(name);
  } else {
    await expect(pressed).toHaveCount(0);
  }
}

async function expectModeButtonsDisabled(page) {
  for (const name of ['Single', 'Split', 'Dual', 'Twin']) await expect(modeButton(page, name)).toBeDisabled();
}
const namedField = (scope, name) =>
  name.endsWith(' Tone')
    ? scope.getByRole('button', { name: new RegExp(`^${name} `) })
    : scope.getByLabel(name, { exact: true }).and(scope.locator('input, select'));
const splitPoint = (page) => page.getByRole('combobox', { name: 'Point', exact: true });
const splitLeftOctave = (page) => namedField(page, 'Left Octave (octaves)');

function volumeSlider(page, name) {
  return page.getByRole('slider', { name, exact: true });
}

function numericFields(page, name) {
  return {
    slider: page.getByRole('slider', { name: `${name} range`, exact: true }),
    exact: page.getByRole('spinbutton', { name, exact: true }),
  };
}

async function expectNumericWidgets(page, specs) {
  for (const [name, min, max, step = 1] of specs) {
    const { slider, exact } = numericFields(page, name);
    await expect(slider).toBeVisible();
    await expect(exact).toBeVisible();
    for (const input of [slider, exact]) {
      await expect(input).toHaveAttribute('min', String(min));
      await expect(input).toHaveAttribute('max', String(max));
      await expect(input).toHaveAttribute('step', String(step));
    }
    const card = page.locator('.control').filter({ has: slider });
    await expect(card).toHaveCount(1);
    await expect(card.locator('.range-limits span')).toHaveText([String(min), String(max)]);
    await expect(card.locator('.range-limits')).toBeVisible();
  }
}

async function expectModeFields(page, active) {
  const labels = {
    Single: ['Main Tone'],
    Split: ['Upper Tone', 'Lower Tone', 'Point', 'Left Octave (octaves)', 'Balance'],
    Dual: ['Main Tone', 'Second Tone', 'Second Octave (octaves)', 'Balance'],
    Twin: ['Main Tone', 'Submode'],
  };
  const keyboard = page.getByRole('group', { name: 'Keyboard', exact: true });
  await expect(page.locator('#keyboard-heading')).toHaveCount(0);
  await expect(keyboard.getByText('Keyboard', { exact: true })).toHaveCount(0);
  const layout = keyboard.locator('#keyboard-settings');
  const buttons = layout.getByRole('group', { name: 'Keyboard mode', exact: true });
  await expect(buttons.getByRole('button')).toHaveText(['Single', 'Split', 'Dual', 'Twin']);
  await expect(buttons).toBeVisible();
  await expect(page.getByRole('heading', { name: /^(Single|Split|Dual|Twin) settings$/ })).toHaveCount(0);
  await expect(layout.locator('label:visible').filter({ hasText: /^(Split|Dual|Twin) / })).toHaveCount(0);
  for (const label of new Set(Object.values(labels).flat())) {
    const field = namedField(page, label).filter({ visible: true });
    const count = labels[active]?.includes(label) ? 1 : 0;
    await expect(field).toHaveCount(count);
    await expect(namedField(layout, label).filter({ visible: true })).toHaveCount(count);
  }
}

async function expectGlobalFields(page) {
  const setup = page.getByRole('group', { name: 'Keyboard setup', exact: true });
  await expect(setup.getByText('Keyboard setup', { exact: true })).toBeVisible();
  await expect(setup.getByRole('toolbar', { name: 'Transpose keys' })).toBeVisible();
  for (const label of ['Key Touch', 'Keyboard transpose (semitones)', 'Master tuning (Hz)']) {
    await expect(namedField(setup, label)).toBeVisible();
  }
  await expect(
    page.getByRole('button', { name: /^(Start metronome|Stop metronome|Metronome state unavailable)$/ }),
  ).toBeVisible();
  for (const name of ['Master volume', 'Metronome volume']) await expect(volumeSlider(page, name)).toBeVisible();
  for (const label of ['Ambience', 'Brilliance', 'Tempo (BPM)', 'Beat', 'Downbeat']) {
    await expect(namedField(page, label)).toBeVisible();
  }
}

test('reflows compact settings rows while keeping readable labels and usable controls', async ({ page, fp10 }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await fp10.start();
  await waitForArming(page);
  const tempo = numericFields(page, 'Tempo (BPM)');
  const tempoLabel = page.locator('label').filter({ hasText: 'Tempo (BPM)' });
  const [label, slider, exact] = await layoutBoxes(tempoLabel, tempo.slider, tempo.exact);
  expect(label[0] + label[2]).toBeLessThanOrEqual(slider[0]);
  expect(slider[0] + slider[2]).toBeLessThanOrEqual(exact[0]);
  expect(label[1]).toBeGreaterThanOrEqual(slider[1]);
  expect(label[1] + label[3]).toBeLessThanOrEqual(slider[1] + slider[3]);

  await page.setViewportSize({ width: 320, height: 800 });
  await modeButton(page, 'Split').click();
  await expect(splitPoint(page)).toBeEnabled();
  await expectGlobalFields(page);
  for (const [x, , width, height] of await layoutBoxes(
    devices(page),
    tempo.slider,
    tempo.exact,
    splitPoint(page),
    modeButton(page, 'Split'),
  )) {
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x + width).toBeLessThanOrEqual(320);
    expect(width).toBeGreaterThanOrEqual(44);
    expect(height).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await tempo.slider.focus();
  await tempo.slider.press('Tab');
  await expect(tempo.exact).toBeFocused();
  await expect(tempo.exact).toHaveCSS('outline-style', 'solid');
  await tempo.exact.fill('128');
  await tempo.exact.press('Enter');
  await expect.poll(() => fp10.writes()).toEqual([enable, split, tempo128]);
});

const transposeWritePlusOne = 'F0 41 10 00 00 00 28 12 01 00 03 07 41 34 F7';
const transposeReadAddress = '01000101';
const transposeKey = (page, pitch) =>
  page.getByRole('toolbar', { name: 'Transpose keys' }).getByRole('button', { name: pitch, exact: true });
const transposeStatus = (page) => page.getByRole('status', { name: 'Keyboard transpose', exact: true });
const transposeFields = (page) => numericFields(page, 'Keyboard transpose (semitones)');

async function startTransposeCheck(page, fp10, options = {}) {
  await page.clock.install();
  await fp10.start({ mode: 1, ...options });
  await expect(transposeKey(page, 'B3')).toBeEnabled();
  await expect(transposeFields(page).exact).toHaveValue('0');
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  return fp10.readCount(transposeReadAddress);
}

test('verifies a delayed Transpose change with one write and keeps it pending until readback', async ({
  page,
  fp10,
}) => {
  const logged = watchConsole(page);
  const reads = await startTransposeCheck(page, fp10, { applyDelayByAddress: { '01000307': 600 } });
  const { exact, slider } = transposeFields(page);
  await transposeKey(page, 'B3').click();
  await page.clock.runFor(6);
  await logged('debug', 'RX Reply received: F0 41 10 00 00 00 28 12 01 00 01 01 40 3D F7');
  expect(await fp10.readCount(transposeReadAddress)).toBe(reads + 1);
  expect(await fp10.writes()).toEqual([enable, transposeWritePlusOne]);
  expect.soft(await transposeStatus(page).textContent()).toBe('Applying Keyboard transpose');
  expect.soft(await midiStatus(page).textContent()).toBe('MIDI writes enabled.');
  expect.soft(await exact.inputValue()).toBe('1');
  expect.soft(await slider.inputValue()).toBe('1');

  await page.clock.runFor(785);
  expect(await fp10.readCount(transposeReadAddress)).toBe(reads + 6);
  await logged('info', 'Keyboard transpose 1 semitones verified.');
  await expect(transposeStatus(page)).toBeEmpty();
  await expect(midiStatus(page)).toHaveText('MIDI writes enabled.');
  await expect(transposeKey(page, 'C4')).toHaveAttribute('aria-pressed', 'true');
  await expect(exact).toHaveValue('1');
  expect(await fp10.writes()).toEqual([enable, transposeWritePlusOne]);
});

for (const reported of [0, -1]) {
  test(`locks Transpose writes when readback stays at ${reported} instead of the requested offset`, async ({
    page,
    fp10,
  }) => {
    const logged = watchConsole(page);
    const reads = await startTransposeCheck(page, fp10);
    await fp10.refuseNextWrite('01000307');
    await transposeKey(page, 'B3').click();
    await page.clock.runFor(1);
    if (reported !== 0) await fp10.setTranspose(reported);
    await page.clock.runFor(5);
    expect(await fp10.readCount(transposeReadAddress)).toBe(reads + 1);
    if (reported === 0) {
      await expect(transposeStatus(page)).toHaveText('Applying Keyboard transpose');
      await page.clock.runFor(785);
      expect(await fp10.readCount(transposeReadAddress)).toBe(reads + 6);
    }
    await logged(
      'error',
      `Readback mismatch: Keyboard transpose expected 1 semitones, received ${reported} semitones.`,
    );
    await expect(midiStatus(page)).toHaveText(/Remote writes locked: Write verification failed or was lost/);
    await expect(transposeStatus(page)).toBeEmpty();
    await expect(transposeFields(page).exact).toHaveValue(String(reported));
    await expect(transposeFields(page).slider).toBeDisabled();
    await expect(tempoField(page)).toBeDisabled();
    expect(await fp10.writes()).toEqual([enable, transposeWritePlusOne]);
  });
}

test('serializes a queued Transpose selection behind delayed verification without replacing its preview', async ({
  page,
  fp10,
}) => {
  const logged = watchConsole(page);
  const reads = await startTransposeCheck(page, fp10, { applyDelayByAddress: { '01000307': 600 } });
  const { exact } = transposeFields(page);
  await transposeKey(page, 'B3').click();
  await page.clock.runFor(6);
  // The key sounding B3 now was originally A♯3; it requests +2.
  await transposeKey(page, 'B3').click();
  await expect(exact).toHaveValue('2');
  await page.clock.runFor(624);
  expect(await fp10.readCount(transposeReadAddress)).toBe(reads + 5);
  expect(await fp10.writes()).toEqual([enable, transposeWritePlusOne]);
  await page.clock.runFor(151);
  const plusTwo = 'F0 41 10 00 00 00 28 12 01 00 03 07 42 33 F7';
  expect(await fp10.readCount(transposeReadAddress)).toBe(reads + 6);
  expect(await fp10.writes()).toEqual([enable, transposeWritePlusOne, plusTwo]);
  await expect(transposeStatus(page)).toHaveText('Applying Keyboard transpose');
  await expect(exact).toHaveValue('2');
  await page.clock.runFor(785);
  await logged('info', 'Keyboard transpose 2 semitones verified.');
  await expect(transposeStatus(page)).toBeEmpty();
  await expect(exact).toHaveValue('2');
  expect(await fp10.writes()).toEqual([enable, transposeWritePlusOne, plusTwo]);
});

test('turning Live off cancels the unsent Transpose recheck and drops the queued selection', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  const reads = await startTransposeCheck(page, fp10, { applyDelayByAddress: { '01000307': 600 } });
  await transposeKey(page, 'B3').click();
  await page.clock.runFor(6);
  await transposeKey(page, 'B3').click();
  await expect(transposeFields(page).exact).toHaveValue('2');
  await live(page).press('Space');
  await expect(transposeStatus(page)).toBeEmpty();
  await page.clock.runFor(650);
  await logged('error', 'Readback mismatch: Keyboard transpose expected 1 semitones, received 0 semitones.');
  await expect(midiStatus(page)).toHaveText('Writes paused. Live reads and writes is off.');
  await expect(transposeFields(page).exact).toHaveValue('0');
  expect(await fp10.readCount(transposeReadAddress)).toBe(reads + 1);
  expect(await fp10.writes()).toEqual([enable, transposeWritePlusOne]);
});

test.describe('transpose keys at 320px', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 800 } });

  test('shows a decorative F♯3 between the left frame and G3 without taking input', async ({ page, fp10 }) => {
    await fp10.start();
    const strip = page.getByRole('toolbar', { name: 'Transpose keys' });
    const g3 = strip.getByRole('button', { name: 'G3', exact: true });
    await expect(g3).toBeEnabled();
    await strip.scrollIntoViewIfNeeded();
    const artwork = strip.locator('svg[aria-hidden="true"]');
    const black = artwork.locator('.black-key');
    const white = artwork.locator('.white-key');
    await expect(black).toHaveCount(6);
    await expect(artwork.locator('[tabindex]')).toHaveCount(0);
    await expect(strip.getByRole('button')).toHaveCount(12);
    await expect(strip.getByRole('button', { name: 'F♯3', exact: true })).toHaveCount(0);
    const [frame, neighbor, overlay, nextBlack] = await layoutBoxes(
      white.nth(0),
      white.nth(1),
      black.first(),
      black.nth(1),
    );
    expect(overlay[0] + overlay[2] / 2).toBeCloseTo(frame[0] + frame[2], 0);
    expect(overlay[0] + overlay[2] / 2).toBeCloseTo(neighbor[0], 0);
    expect(overlay[2]).toBeCloseTo(nextBlack[2], 0);
    expect(overlay[3]).toBeCloseTo(nextBlack[3], 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

    const bounds = await black.first().boundingBox();
    // Tap both halves, including the part painted over G3's top-left corner.
    for (const fraction of [0.25, 0.75]) {
      await page.touchscreen.tap(bounds.x + bounds.width * fraction, bounds.y + bounds.height / 2);
    }
    const { exact } = numericFields(page, 'Keyboard transpose (semitones)');
    await expect(exact).toHaveValue('0');
    await expect(strip.getByRole('button', { pressed: true })).toHaveAccessibleName('C4');
    expect(await fp10.writes()).toEqual([enable]);

    await exact.press('Tab');
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowLeft');
    await expect(g3).toBeFocused();
    await expect(g3).toHaveCSS('outline-style', 'solid');
    await strip.scrollIntoViewIfNeeded();
    const exposed = await g3.boundingBox();
    await page.touchscreen.tap(exposed.x + exposed.width * 0.5, exposed.y + exposed.height * 0.25);
    await expect(exact).toHaveValue('5');
    await expect.poll(() => fp10.writes()).toEqual([enable, 'F0 41 10 00 00 00 28 12 01 00 03 07 45 30 F7']);
  });

  test('relabels sounding pitches without changing which physical key selects middle C', async ({ page, fp10 }) => {
    const logged = watchConsole(page);
    await page.clock.install();
    await fp10.start();
    const strip = page.getByRole('toolbar', { name: 'Transpose keys' });
    // Physical positions are chromatic from G3 to F♯4, even as the labels change.
    const keys = strip.getByRole('button');
    const { slider, exact } = numericFields(page, 'Keyboard transpose (semitones)');
    const low = keys.nth(0);
    const aSharp3 = keys.nth(3);
    const zero = keys.nth(5);
    const cSharp4 = keys.nth(6);
    const d4 = keys.nth(7);
    const e4 = keys.nth(9);
    const high = keys.nth(11);
    const transposeD4 = 'F0 41 10 00 00 00 28 12 01 00 03 07 3E 37 F7';
    const transposeASharp3 = 'F0 41 10 00 00 00 28 12 01 00 03 07 42 33 F7';
    const transposeZero = 'F0 41 10 00 00 00 28 12 01 00 03 07 40 35 F7';
    const transposeCSharp4 = 'F0 41 10 00 00 00 28 12 01 00 03 07 3F 36 F7';
    const transposeHigh = 'F0 41 10 00 00 00 28 12 01 00 03 07 45 30 F7';
    const transposeFour = 'F0 41 10 00 00 00 28 12 01 00 03 07 44 31 F7';
    const expectPitch = async (key, name) => {
      await expect(key).toHaveText(name.slice(0, -1));
      await expect(key).toHaveAccessibleName(name);
    };
    const expectSelection = async (value, selected) => {
      await expectPitch(selected, 'C4');
      await expect(selected).toHaveAttribute('aria-pressed', 'true');
      await expect(strip.getByRole('button', { pressed: true })).toHaveCount(1);
      await expect(exact).toHaveValue(String(value));
      await expect(slider).toHaveValue(String(value));
    };
    await expect(keys).toHaveText(['G', 'G♯', 'A', 'A♯', 'B', 'C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯']);
    await expect(zero).toBeEnabled();
    await expectSelection(0, zero);
    await strip.scrollIntoViewIfNeeded();
    await expect(low).toBeInViewport({ ratio: 1 });
    await expect(high).toBeInViewport({ ratio: 1 });
    const whites = strip.locator('svg[aria-hidden="true"] .white-key');
    await expect(whites).toHaveCount(9);
    const leftFrame = whites.first();
    const rightFrame = whites.last();
    await expect(leftFrame).toBeVisible();
    await expect(rightFrame).toBeVisible();
    const [left, right, center, stripBox] = await layoutBoxes(leftFrame, rightFrame, zero, strip);
    expect(left[0]).toBeCloseTo(stripBox[0], 0);
    expect(right[0] + right[2]).toBeCloseTo(stripBox[0] + stripBox[2], 0);
    expect(left[2]).toBeCloseTo(right[2], 0);
    expect(left[2]).toBeCloseTo(center[2], 0);
    expect(center[0] + center[2] / 2).toBeCloseTo((left[0] + right[0] + right[2]) / 2, 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

    const tap = async (button, yFraction) => {
      const { x, y, width, height } = await button.boundingBox();
      await page.touchscreen.tap(x + width / 2, y + height * yFraction);
    };
    await tap(leftFrame, 0.8);
    await tap(rightFrame, 0.8);
    await expectSelection(0, zero);
    expect(await fp10.writes()).toEqual([enable]);

    await exact.fill('3');
    await expectPitch(zero, 'D♯4');
    await expect(slider).toHaveValue('0');
    expect(await fp10.writes()).toEqual([enable]);
    await exact.fill('6');
    await expectPitch(zero, 'C4');
    await exact.fill('3');
    const positions = await layoutBoxes(d4, zero, e4);
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
    await tap(d4, 0.8);
    await expectSelection(-2, d4);
    await expectPitch(e4, 'D4');
    await expectPitch(zero, 'A♯3');
    expect(await layoutBoxes(d4, zero, e4)).toEqual(positions);
    await expect(strip).toHaveAccessibleDescription(
      'Labels preview sounding pitches. Pick a key to make it sound as C4.',
    );
    await expect(page.getByRole('status', { name: 'Keyboard transpose', exact: true })).toHaveText(
      'Applying Keyboard transpose',
    );
    expect(await fp10.writes()).toEqual([enable]);
    await page.clock.runFor(600);
    await page.clock.resume();
    await logged('info', 'Keyboard transpose -2 semitones verified.');
    await tap(d4, 0.8);
    await expectSelection(-2, d4);
    expect(await fp10.writes()).toEqual([enable, transposeD4]);
    await expectPitch(aSharp3, 'G♯3');
    await tap(aSharp3, 0.5);
    await expectSelection(2, aSharp3);
    await expectPitch(zero, 'D4');
    await logged('info', 'Keyboard transpose 2 semitones verified.');

    await exact.fill('0');
    await exact.press('Enter');
    await expectSelection(0, zero);
    await logged('info', 'Keyboard transpose 0 semitones verified.');
    await exact.press('Tab');
    await expect(zero).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(cSharp4).toBeFocused();
    await expect(cSharp4).toHaveCSS('outline-style', 'solid');
    await expectSelection(0, zero);
    expect(await fp10.writes()).toEqual([enable, transposeD4, transposeASharp3, transposeZero]);
    await page.keyboard.press('Space');
    await expectSelection(-1, cSharp4);
    await logged('info', 'Keyboard transpose -1 semitones verified.');
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowLeft');
    await expect(low).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowRight');
    await expect(high).toBeFocused();
    await expectSelection(-1, cSharp4);
    await page.keyboard.press('Tab');
    await expect(numericFields(page, 'Master tuning (Hz)').slider).toBeFocused();

    await exact.fill('5');
    await exact.press('Enter');
    await expectSelection(5, low);
    await logged('info', 'Keyboard transpose 5 semitones verified.');
    await slider.press('ArrowLeft');
    await expectSelection(4, keys.nth(1));
    await logged('info', 'Keyboard transpose 4 semitones verified.');
    await fp10.setTranspose(-6);
    await expectSelection(-6, high);
    await expectPitch(low, 'C♯3');

    await live(page).press('Space');
    await expect(low).toBeDisabled();
    await strip.scrollIntoViewIfNeeded();
    await tap(low, 0.5);
    await expectSelection(-6, high);
    expect(await fp10.writes()).toEqual([
      enable,
      transposeD4,
      transposeASharp3,
      transposeZero,
      transposeCSharp4,
      transposeHigh,
      transposeFour,
    ]);
  });
});

for (const width of [320, 1129]) {
  test(`matches Split tone label weight to other setting labels at ${width}px`, async ({ page, fp10 }) => {
    await page.setViewportSize({ width, height: 900 });
    await fp10.start({ mode: 1 });
    const pointLabel = page.locator('label[for="splitPoint"]');
    const weight = (locator) => locator.evaluate((node) => getComputedStyle(node).fontWeight);
    await expect(pointLabel).toBeVisible();
    const labelWeight = await weight(pointLabel);
    expect(Number(labelWeight)).toBeGreaterThanOrEqual(600);
    for (const name of ['Upper Tone', 'Lower Tone']) {
      const label = page.getByText(name, { exact: true });
      const trigger = namedField(page, name);
      await expect(label).toBeVisible();
      await expect(label).toHaveCSS('font-weight', labelWeight);
      await expect(trigger).toBeEnabled();
      expect(Number(await weight(trigger))).toBeLessThan(Number(labelWeight));
      await trigger.press('Enter');
      const dialog = page.getByRole('dialog', { name: `Choose ${name}`, exact: true });
      await expect(dialog).toBeVisible();
      const selectedTone = dialog.getByRole('button', { pressed: true });
      await expect(selectedTone).toBeFocused();
      expect(Number(await weight(selectedTone))).toBeLessThan(Number(labelWeight));
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(await fp10.writes()).toEqual([enable]);
  });
}

test('opens the compact tone grid, moves focus without writing, and cancels back to the trigger', async ({
  page,
  fp10,
}) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await fp10.start();
  const trigger = page.getByRole('button', { name: 'Main Tone Grand Piano 1', exact: true });
  await expect(trigger).toBeEnabled();
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Choose Main Tone', exact: true });
  const toolbar = dialog.getByRole('toolbar', { name: 'Tone choices' });
  const options = toolbar.getByRole('button');
  const groups = toolbar.getByRole('group');
  await expect(dialog).toBeVisible();
  await expect(options).toHaveCount(36);
  await expect(groups).toHaveCount(3);
  const expected = [
    ['Piano', 7, 'Grand Piano 1', 'Harpsichord 2'],
    ['E. Piano', 7, 'E. Piano 1', 'Synth Bell'],
    ['Other', 22, 'Strings 1', 'Thum Voice'],
  ];
  for (const [index, [name, count, first, last]] of expected.entries()) {
    const group = groups.nth(index);
    await expect(group).toHaveAccessibleName(name);
    await expect(dialog.getByRole('heading', { name, exact: true })).toBeVisible();
    const tones = group.getByRole('button');
    await expect(tones).toHaveCount(count);
    await expect(tones.first()).toHaveText(first);
    await expect(tones.last()).toHaveText(last);
  }
  await expect(groups.nth(0).getByRole('button', { name: 'Ragtime Piano', exact: true })).toBeVisible();
  await expect(groups.nth(1).getByRole('button', { name: 'Vibraphone', exact: true })).toBeVisible();
  await expect(groups.nth(2).getByRole('button', { name: 'Jazz Organ 1', exact: true })).toBeVisible();
  await expect(options.first()).toHaveAccessibleName('Grand Piano 1');
  await expect(options.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(options.first()).toBeFocused();
  const expectColumnFlow = async (columns) => {
    for (const [index, [, count]] of expected.entries()) {
      const rows = Math.ceil(count / columns);
      const positions = await groups
        .nth(index)
        .getByRole('button')
        .evaluateAll((items) =>
          items.map((item) => {
            const { x, y } = item.getBoundingClientRect();
            return { x, y };
          }),
        );
      const [first, second] = positions;
      expect(second.x).toBe(first.x);
      expect(second.y).toBeGreaterThan(first.y);
      expect(positions[rows].y).toBe(first.y);
      expect(positions[rows].x).toBeGreaterThan(first.x);
      expect(positions.filter(({ y }) => y === first.y)).toHaveLength(columns);
    }
    const rows = Math.ceil(7 / columns);
    for (const [direction, index] of [
      ['ArrowDown', 1],
      ['ArrowRight', rows + 1],
      ['ArrowUp', rows],
      ['ArrowLeft', 0],
      ['ArrowLeft', 0],
    ]) {
      await page.keyboard.press(direction);
      await expect(options.nth(index)).toBeFocused();
    }
    for (let row = 0; row < rows; row++) await page.keyboard.press('ArrowDown');
    await expect(groups.nth(1).getByRole('button').first()).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(
      groups
        .nth(0)
        .getByRole('button')
        .nth(rows - 1),
    ).toBeFocused();
    await page.keyboard.press('ArrowDown');
    for (let row = 0; row < rows; row++) await page.keyboard.press('ArrowDown');
    await expect(groups.nth(2).getByRole('button').first()).toBeFocused();

    await page.keyboard.press('Home');
    for (let col = 1; col < columns; col++) await page.keyboard.press('ArrowRight');
    const lastColumn = (columns - 1) * rows;
    await expect(groups.nth(0).getByRole('button').nth(lastColumn)).toBeFocused();
    for (let row = lastColumn; row < 7; row++) await page.keyboard.press('ArrowDown');
    await expect(groups.nth(1).getByRole('button').nth(lastColumn)).toBeFocused();
    await page.keyboard.press('ArrowUp');
    // The last column is short; Up enters the last row in the nearest filled column.
    await expect(
      groups
        .nth(0)
        .getByRole('button')
        .nth(Math.floor(7 / rows) * rows - 1),
    ).toBeFocused();
    await expect(options.first()).toHaveAttribute('aria-pressed', 'true');
    expect(await fp10.writes()).toEqual([enable]);
  };
  await expectColumnFlow(4);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(await fp10.writes()).toEqual([enable]);

  await page.setViewportSize({ width: 720, height: 860 });
  await trigger.press('Enter');
  await expectColumnFlow(3);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(trigger).toBeFocused();
  await page.setViewportSize({ width: 320, height: 640 });
  await trigger.click();
  await expectColumnFlow(2);
  expect(
    await dialog.evaluate((node) => [node.scrollWidth === node.clientWidth, node.scrollHeight > node.clientHeight]),
  ).toEqual([true, true]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  expect(await fp10.writes()).toEqual([enable]);
});

for (const scenario of [
  {
    mode: 0,
    field: 'Main Tone',
    from: 'Grand Piano 1',
    to: 'Grand Piano 2',
    family: 'keys',
    wire: 'F0 41 10 00 00 00 28 12 01 00 02 07 00 00 01 75 F7',
  },
  {
    mode: 2,
    field: 'Second Tone',
    from: 'E. Piano 1',
    to: 'Strings 1',
    family: 'strings',
    other: 'Main Tone',
    wire: 'F0 41 10 00 00 00 28 12 01 00 02 0D 02 00 00 6E F7',
  },
  {
    mode: 1,
    field: 'Lower Tone',
    from: 'Grand Piano 2',
    to: 'Jazz Organ 1',
    family: 'organ',
    other: 'Upper Tone',
    wire: 'F0 41 10 00 00 00 28 12 01 00 02 0A 02 00 03 6E F7',
  },
]) {
  const { mode, field, from, to, family, other, wire } = scenario;
  test(`selects ${to} only for ${field} through the shared picker`, async ({ page, fp10 }) => {
    await page.clock.install();
    await fp10.start({ mode });
    const trigger = namedField(page, field);
    const dialog = page.getByRole('dialog', { name: `Choose ${field}`, exact: true });
    const status = page.getByRole('status', { name: field, exact: true });
    const oldTone = dialog.getByRole('button', { name: from, exact: true });
    const newTone = dialog.getByRole('button', { name: to, exact: true });
    await expect(trigger).toBeEnabled();
    await trigger.click();
    await expect(oldTone).toBeFocused();
    await expect(oldTone).toHaveAttribute('aria-pressed', 'true');
    await expect(newTone.locator('use')).toHaveAttribute('href', `#tone-icon-${family}`);
    await newTone.scrollIntoViewIfNeeded();
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
    await newTone.click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveText(to);
    await expect(trigger.locator('use')).toHaveAttribute('href', `#tone-icon-${family}`);
    await expect(status).toHaveText(`Applying ${field}`);
    expect(await fp10.writes()).toEqual([enable]);
    await page.clock.runFor(600);
    await page.clock.resume();
    await expect(status).toBeEmpty();
    await expect(trigger).toHaveText(to);
    if (other) await expect(namedField(page, other)).toHaveText('Grand Piano 1');
    expect(await fp10.writes()).toEqual([enable, wire]);

    await trigger.click();
    await expect(newTone).toBeFocused();
    await expect(newTone).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    expect(await fp10.writes()).toEqual([enable, wire]);
  });
}

test('dismisses the tone picker when a piano-originated mode change removes its field', async ({ page, fp10 }) => {
  await fp10.start({ mode: 1 });
  const trigger = namedField(page, 'Lower Tone');
  await expect(trigger).toBeEnabled();
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Choose Lower Tone', exact: true });
  await expect(dialog).toBeVisible();
  await fp10.setModeOnNextRead(0);
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeHidden();
  await expect(modeButton(page, 'Single')).toBeFocused();
  expect(await fp10.writes()).toEqual([enable]);
});

test('keeps the confirmed mode fields in one Keyboard group and leaves global settings visible', async ({
  page,
  fp10,
}) => {
  const logged = watchConsole(page);
  await page.clock.install();
  await fp10.start();
  await waitForArming(page);
  const checkVisible = async (active) => {
    await expectSelectedMode(page, active);
    await expect(applying(page)).toHaveCount(0);
    await expectModeFields(page, active);
    await expectGlobalFields(page);
  };
  const tone = page.locator('#tone');
  await checkVisible('Single');
  await expectNumericWidgets(page, [
    ['Tempo (BPM)', 10, 500],
    ['Ambience', 0, 10],
    ['Brilliance', -10, 10],
    ['Keyboard transpose (semitones)', -6, 5],
    ['Master tuning (Hz)', 415.3, 466.2, 0.1],
  ]);
  await expect(tone).toHaveText('Grand Piano 1');
  const mainTone = await tone.elementHandle();
  expect(await fp10.writes()).toEqual([enable]);
  await modeButton(page, 'Split').click();
  await checkVisible('Split');
  await expectNumericWidgets(page, [
    ['Left Octave (octaves)', -2, 2],
    ['Balance', -8, 8],
  ]);
  await expect(namedField(page, 'Upper Tone')).toHaveText('Grand Piano 1');
  expect(await namedField(page, 'Upper Tone').evaluate((field, mainTone) => field === mainTone, mainTone)).toBe(true);
  const point = splitPoint(page);
  await expect(point).toBeEnabled();
  await expect(point.locator('option:checked')).toHaveText('C4');
  const notes = point.locator('option');
  await expect(notes).toHaveCount(61);
  await expect(notes.first()).toHaveText('B1');
  await expect(notes.last()).toHaveText('B6');
  expect(await fp10.writes()).toEqual([enable, split]);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  await point.selectOption({ label: 'C#4' });
  await expect(page.getByRole('status', { name: 'Point', exact: true })).toHaveText('Applying Point');
  await page.clock.runFor(600);
  await page.clock.resume();
  await logged('info', 'Split point C♯4 (61) verified.');
  await expect(point.locator('option:checked')).toHaveText('C#4');
  expect(await fp10.writes()).toEqual([enable, split, splitPoint61]);

  await splitLeftOctave(page).fill('1');
  await modeButton(page, 'Dual').click();
  await checkVisible('Dual');
  await expectNumericWidgets(page, [
    ['Second Octave (octaves)', -2, 2],
    ['Balance', -8, 8],
  ]);
  await expect(namedField(page, 'Second Tone')).toBeEnabled();
  expect(await fp10.writes()).toEqual([enable, split, splitPoint61, dual]);
  await modeButton(page, 'Twin').press('Enter');
  await checkVisible('Twin');
  await expect(page.getByRole('combobox', { name: 'Submode', exact: true })).toBeEnabled();
  const twinMainTone = namedField(page, 'Main Tone');
  await expect(twinMainTone).toBeEnabled();
  expect(await twinMainTone.evaluate((field, mainTone) => field === mainTone, mainTone)).toBe(true);
  expect(await fp10.writes()).toEqual([enable, split, splitPoint61, dual, twin]);
  await modeButton(page, 'Single').press('Space');
  await checkVisible('Single');
  await expect(namedField(page, 'Main Tone')).toHaveText('Grand Piano 1');
  expect(await fp10.writes()).toEqual([enable, split, splitPoint61, dual, twin, single]);
});

test('keeps the Split guide live and shows Dual tones only on their actual controls', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  await fp10.start();
  await waitForArming(page);
  const keyboard = page.getByRole('group', { name: 'Keyboard', exact: true });
  const splitGuide = keyboard.getByRole('figure', { name: 'Split keyboard' });
  const splitStatus = splitGuide.getByRole('status');
  const dualGuide = page.locator('#dual-guide');
  await expect(splitGuide).toBeHidden();
  await expect(dualGuide).toHaveCount(0);

  await modeButton(page, 'Split').click();
  const point = splitPoint(page);
  await expect(point).toBeEnabled();
  await expect(splitStatus).toHaveText('Split point: C4');
  await expect(splitGuide.getByText('Lower', { exact: true })).toBeVisible();
  await expect(splitGuide.getByText('Upper', { exact: true })).toBeVisible();
  await expect(splitGuide.getByRole('button')).toHaveCount(61);
  const splitGeometry = () =>
    layoutBoxes(
      splitGuide.locator('.selected-key'),
      splitGuide.locator('.lower-zone'),
      splitGuide.locator('.upper-zone'),
    );
  await expectSplitHighlight(page, splitKey(page, 'C4'));
  const [keyAtC4, lowerAtC4, upperAtC4] = await splitGeometry();
  await point.selectOption({ label: 'C#4' });
  await logged('info', 'Split point C♯4 (61) verified.');
  await expect(splitStatus).toHaveText('Split point: C♯4');
  await expectSplitHighlight(page, splitKey(page, 'C♯4'));
  const [keyAtSharp, lowerAtSharp, upperAtSharp] = await splitGeometry();
  expect(keyAtSharp[0]).toBeGreaterThan(keyAtC4[0]);
  expect(lowerAtSharp[2]).toBeGreaterThan(lowerAtC4[2]);
  expect(upperAtSharp[2]).toBeLessThan(upperAtC4[2]);
  await point.selectOption({ label: 'C4' });
  await logged('info', 'Split point C4 (60) verified.');
  await expect(splitStatus).toHaveText('Split point: C4');
  expect(await splitGeometry()).toEqual([keyAtC4, lowerAtC4, upperAtC4]);
  await expectGlobalFields(page);
  await expect(dualGuide).toHaveCount(0);

  await modeButton(page, 'Dual').click();
  await expect(splitGuide).toBeHidden();
  await expect(dualGuide).toHaveCount(0);
  await expect(namedField(page, 'Main Tone')).toHaveText('Grand Piano 1');
  const secondTone = namedField(page, 'Second Tone');
  await expect(secondTone).toHaveText('E. Piano 1');
  await expect(numericFields(page, 'Balance').slider).toBeEnabled();
  await fp10.setSecondTone([2, 0, 0]);
  await expect(secondTone).toHaveText('Strings 1');
  await expect(secondTone.locator('use')).toHaveAttribute('href', '#tone-icon-strings');
  await expect(dualGuide).toHaveCount(0);
  await expectGlobalFields(page);

  await modeButton(page, 'Single').click();
  await expect(splitGuide).toBeHidden();
  await expect(dualGuide).toHaveCount(0);
  expect(await fp10.writes()).toEqual([enable, split, splitPoint61, splitPoint60, dual, single]);
});

const splitKeys = (page) => page.getByRole('toolbar', { name: 'Split point keys' });
const splitKey = (page, name) => splitKeys(page).getByRole('button', { name, exact: true });

async function expectSplitHighlight(page, key) {
  const strip = splitKeys(page);
  const shape = strip.locator('.selected-key');
  const reference = page.locator('#transpose-keys .selected-key');
  await expect(key).toHaveAttribute('aria-pressed', 'true');
  await expect(reference).toBeVisible();
  await expect(shape).toHaveCount(1);
  await expect(shape).toBeVisible();
  for (const property of ['fill', 'stroke', 'stroke-width']) {
    await expect(shape).toHaveCSS(
      property,
      await reference.evaluate((node, prop) => getComputedStyle(node).getPropertyValue(prop), property),
    );
  }
  await expect(strip.locator('.split-marker')).toHaveCount(0);
  const [highlighted, target] = await layoutBoxes(shape, key);
  for (let i = 0; i < target.length; i++) expect(highlighted[i]).toBeCloseTo(target[i], 1);
  const lowerZone = strip.locator('.lower-zone');
  const upperZone = strip.locator('.upper-zone');
  const [lower, upper] = await layoutBoxes(lowerZone, upperZone);
  expect(lower[0] + lower[2], 'Lower should meet Upper with no gap').toBeCloseTo(upper[0], 1);
  expect(lower[1]).toBeCloseTo(upper[1], 1);
  expect(upper[0], 'The selected key should be fully within Lower').toBeCloseTo(highlighted[0] + highlighted[2], 1);
  // Start the dashed stroke at the join so its first dash touches the solid stroke.
  await expect(lowerZone).toHaveAttribute('x1', (await upperZone.getAttribute('x1')) ?? '');
  await expect(lowerZone).toHaveAttribute('x2', '0');
}

test('clicks the painted C4 and C♯4 keys and selects with Enter and Space, not arrow keys', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  await page.clock.install();
  await fp10.start({ mode: 1 });
  const picker = splitPoint(page);
  await expect(picker).toBeEnabled();
  const natural = splitKey(page, 'C4');
  const sharp = splitKey(page, 'C♯4');
  // B1 is the first white key; C♯2 is the first black key in the selectable range.
  const paintedNatural = splitKeys(page).locator('.white-key').nth(15);
  const paintedSharp = splitKeys(page).locator('.black-key').nth(10);
  const clickPaintedKey = async (key, yFraction) => {
    const { x, y, width, height } = await key.boundingBox();
    await page.mouse.click(x + width / 2, y + height * yFraction);
  };
  await expectSplitHighlight(page, natural);
  await picker.press('Tab');
  await expect(natural).toBeFocused();
  await picker.selectOption({ label: 'C#4' });
  await logged('info', 'Split point C♯4 (61) verified.');
  await expect(sharp).toHaveAttribute('aria-pressed', 'true');
  await expectSplitHighlight(page, sharp);
  await splitKeys(page).scrollIntoViewIfNeeded();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  await clickPaintedKey(paintedNatural, 0.8);
  await expect(picker).toHaveValue('60');
  await expect(page.getByRole('status', { name: 'Point', exact: true })).toHaveText('Applying Point');
  await expectSplitHighlight(page, natural);
  expect(await fp10.writes()).toEqual([enable, splitPoint61]);
  await page.clock.runFor(600);
  await page.clock.resume();
  await logged('info', 'Split point C4 (60) verified.');
  await clickPaintedKey(paintedSharp, 0.5);
  await expect(picker).toHaveValue('61');
  await expectSplitHighlight(page, sharp);
  await expect.poll(() => fp10.writes()).toEqual([enable, splitPoint61, splitPoint60, splitPoint61]);

  await picker.press('Tab');
  await expect(sharp).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(natural).toBeFocused();
  await expect(natural).toHaveCSS('outline-style', 'solid');
  await expect(natural).toHaveAttribute('aria-pressed', 'false');
  await expectSplitHighlight(page, sharp);
  await expect(picker).toHaveValue('61');
  expect(await fp10.writes()).toEqual([enable, splitPoint61, splitPoint60, splitPoint61]);
  await page.keyboard.press('Enter');
  await expect(picker).toHaveValue('60');
  await expect(natural).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => fp10.writes()).toEqual([enable, splitPoint61, splitPoint60, splitPoint61, splitPoint60]);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await expect(picker).toHaveValue('61');
  await expect(sharp).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Tab');
  await expect(numericFields(page, 'Left Octave (octaves)').slider).toBeFocused();
  await expect
    .poll(() => fp10.writes())
    .toEqual([enable, splitPoint61, splitPoint60, splitPoint61, splitPoint60, splitPoint61]);
  await live(page).press('Space');
  await expect(picker).toBeDisabled();
  await expect(natural).toBeDisabled();
  await splitKeys(page).scrollIntoViewIfNeeded();
  await clickPaintedKey(paintedNatural, 0.8);
  await expect(picker).toHaveValue('61');
  expect(await fp10.writes()).toEqual([enable, splitPoint61, splitPoint60, splitPoint61, splitPoint60, splitPoint61]);
});

for (const { width, colorScheme = 'light', forcedColors = 'none' } of [
  { width: 320 },
  { width: 1200 },
  { width: 1092, colorScheme: 'dark' },
  { width: 1200, forcedColors: 'active' },
]) {
  const variant = forcedColors === 'active' ? `${width}px with forced colors` : `${width}px in ${colorScheme} mode`;
  test(`keeps the Split Point layout stable while a clicked key is applying at ${variant}`, async ({ page, fp10 }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme, forcedColors });
    const logged = watchConsole(page);
    await page.clock.install();
    await fp10.start({ mode: 1 });
    const picker = splitPoint(page);
    await expect(picker).toBeEnabled();
    await expect(picker).toHaveValue('60');
    const row = page.locator('.control').filter({ has: picker });
    const status = row.getByRole('status', { name: 'Point', exact: true });
    const strip = splitKeys(page);
    const natural = splitKey(page, 'C4');
    const sharp = splitKey(page, 'C♯4');
    const octave = numericFields(page, 'Left Octave (octaves)');
    const balance = numericFields(page, 'Balance');
    const boxes = () => layoutBoxes(row, picker, strip, octave.slider, octave.exact, balance.slider, balance.exact);
    const endBorder = () => row.evaluate((element) => getComputedStyle(element).borderBlockEnd);

    await balance.exact.scrollIntoViewIfNeeded();
    await expect(picker).toBeInViewport();
    await expect(sharp).toBeInViewport();
    await expect(octave.slider).toBeInViewport();
    await expect(balance.slider).toBeInViewport();
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
    const before = await boxes();
    const idleBorder = await endBorder();
    expect(idleBorder).toMatch(/^0px |rgba\(0, 0, 0, 0\)$/);
    await expect(status).toBeEmpty();
    await expectSplitHighlight(page, natural);

    await sharp.click();
    await expect(picker).toHaveValue('61');
    await expect(sharp).toHaveAttribute('aria-pressed', 'true');
    await expect(sharp).toBeFocused();
    await expect(status).toHaveText('Applying Point');
    const pendingBorder = await endBorder();
    expect(pendingBorder).toMatch(/^[1-9]\d*px dashed rgb\(/);
    expect
      .soft(await boxes(), `layout while the Point border changes from ${idleBorder} to ${pendingBorder}`)
      .toEqual(before);
    await expectSplitHighlight(page, sharp);
    expect(await fp10.writes()).toEqual([enable]);

    await page.clock.runFor(600);
    await logged('info', 'Split point C♯4 (61) verified.');
    await expect(status).toBeEmpty();
    expect(await endBorder()).toBe(idleBorder);
    expect(await boxes()).toEqual(before);
    await expect(picker).toHaveValue('61');
    await expect(sharp).toHaveAttribute('aria-pressed', 'true');
    await expect(sharp).toBeFocused();
    await expectSplitHighlight(page, sharp);
    await picker.press('Tab');
    await expect(sharp).toBeFocused();
    await expect(sharp).toHaveCSS('outline-style', 'solid');
    const highlightFill = await strip.locator('.selected-key').evaluate((node) => getComputedStyle(node).fill);
    await expect(sharp).not.toHaveCSS('outline-color', highlightFill);
    await page.keyboard.press('ArrowLeft');
    await expect(natural).toBeFocused();
    await expect(natural).toHaveCSS('outline-style', 'solid');
    await expect(natural).toHaveAttribute('aria-pressed', 'false');
    await expectSplitHighlight(page, sharp);
    expect(await fp10.writes()).toEqual([enable, splitPoint61]);
  });
}

test.describe('touch at 320px', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 800 } });

  test('fits all 61 Split keys without horizontal scrolling and keeps Point usable for exact touch selection', async ({
    page,
    fp10,
  }) => {
    await fp10.start({ mode: 1 });
    const picker = splitPoint(page);
    await expect(picker).toBeEnabled();
    const strip = splitKeys(page);
    await strip.scrollIntoViewIfNeeded();
    expect(await strip.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await expect(strip.getByRole('button')).toHaveCount(61);
    const b6 = splitKey(page, 'B6');
    await expect(splitKey(page, 'B1')).toBeInViewport({ ratio: 1 });
    await expect(b6).toBeInViewport({ ratio: 1 });
    const { width, height } = await picker.boundingBox();
    expect(width).toBeGreaterThanOrEqual(44);
    expect(height).toBeGreaterThanOrEqual(44);

    const tapKey = async (name, yFraction) => {
      const key = splitKey(page, name);
      const { x, y, width, height } = await key.boundingBox();
      await page.touchscreen.tap(x + width / 2, y + height * yFraction);
      return key;
    };
    const sharp = await tapKey('C♯4', 0.5);
    await expect(picker).toHaveValue('61');
    await expect(sharp).toBeInViewport({ ratio: 1 });
    await expectSplitHighlight(page, sharp);
    await expect.poll(() => fp10.writes()).toEqual([enable, splitPoint61]);
    const natural = await tapKey('C4', 0.8);
    await expect(picker).toHaveValue('60');
    await expect(natural).toBeInViewport({ ratio: 1 });
    await expectSplitHighlight(page, natural);
    await expect.poll(() => fp10.writes()).toEqual([enable, splitPoint61, splitPoint60]);

    await picker.scrollIntoViewIfNeeded();
    await picker.focus();
    const before = await page.evaluate(() => document.scrollingElement.scrollTop);
    await picker.selectOption({ label: 'B6' });
    await expect(b6).toHaveAttribute('aria-pressed', 'true');
    await expect(b6).toBeInViewport({ ratio: 1 });
    await expectSplitHighlight(page, b6);
    expect(await page.evaluate(() => document.scrollingElement.scrollTop)).toBe(before);
    expect(await strip.evaluate((node) => node.scrollLeft)).toBe(0);
    await expectGlobalFields(page);
  });
});

test('shows disabled requested fields immediately and restores confirmed fields after rejection', async ({
  page,
  fp10,
}) => {
  const logged = watchConsole(page);
  await page.clock.install();
  await fp10.start();
  await waitForArming(page);
  const splitButton = modeButton(page, 'Split');
  const buttonBoxes = () =>
    layoutBoxes(
      page.locator('#mode-control'),
      modeButtons(page),
      ...['Single', 'Split', 'Dual', 'Twin'].map((name) => modeButton(page, name)),
    );
  await expect(splitButton).toBeEnabled();
  await expectModeFields(page, 'Single');
  await expect(namedField(page, 'Main Tone')).toHaveText('Grand Piano 1');
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  await modeButton(page, 'Single').click();
  await modeButton(page, 'Single').press('Tab');
  await expect(splitButton).toBeFocused();
  await expect(splitButton).toHaveCSS('outline-style', 'solid');
  await splitButton.press('ArrowRight');
  await expectSelectedMode(page, 'Single');
  await expect(applying(page)).toHaveCount(0);
  await page.clock.runFor(100);
  expect(await fp10.writes()).toEqual([enable]);
  const before = await buttonBoxes();
  await expect(splitButton).toHaveCSS('border-top-style', 'solid');

  await fp10.refuseNextWrite('01000200');
  await splitButton.press('Space');
  await expectSelectedMode(page, 'Split');
  await expect(modeStatus(page, 'Split')).toHaveText('Applying Split mode');
  await expect(modeStatus(page, 'Split')).toHaveCSS('clip-path', 'inset(50%)');
  await expect(splitButton).toHaveAccessibleDescription('');
  await expect(splitButton).toHaveCSS('border-top-style', 'dashed');
  await expect(splitButton).toHaveCSS('text-decoration-line', 'underline');
  await expect(splitButton).toHaveCSS('outline-style', 'solid');
  await expectNoApplyingTooltip(page);
  await splitButton.hover();
  await expectNoApplyingTooltip(page);
  expect(await buttonBoxes()).toEqual(before);
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(splitButton).toHaveCSS('border-top-style', 'dashed');
  await expect(splitButton).toHaveCSS('outline-style', 'solid');
  await page.emulateMedia({ forcedColors: 'none' });
  await expectModeFields(page, 'Split');
  await expectPreviewFields(page, ['Upper Tone', 'Lower Tone', 'Point', 'Left Octave (octaves)', 'Balance']);
  await expect(splitKey(page, 'C4')).toBeDisabled();
  const octaveSlider = numericFields(page, 'Left Octave (octaves)').slider;
  await expect(octaveSlider).toBeDisabled();
  await expect(octaveSlider).toHaveCSS('opacity', '0');
  await expect(octaveSlider).toHaveAttribute('aria-valuetext', 'Not read');
  await expectGlobalFields(page);
  await expect(tempoField(page)).toBeEnabled();
  expect(await fp10.writes()).toEqual([enable]);

  await page.clock.runFor(0);
  expect(await fp10.writes()).toEqual([enable, split]);
  await expectModeFields(page, 'Split');
  await expectSelectedMode(page, 'Split');
  await expect(modeStatus(page, 'Split')).toHaveText('Applying Split mode');
  await page.clock.runFor(785);
  await logged('error', 'Readback mismatch: Keyboard mode expected Split, received Single.');
  await expect(applying(page)).toHaveCount(0);
  await expectSelectedMode(page, 'Single');
  await expectModeButtonsDisabled(page);
  await expectModeFields(page, 'Single');
  await expect(splitButton).toHaveCSS('border-top-style', 'solid');
  expect(await buttonBoxes()).toEqual(before);
  expect(await fp10.writes()).toEqual([enable, split]);
});

async function expectPreviewFields(page, names) {
  for (const name of names) {
    const field = namedField(page, name).filter({ visible: true });
    await expect(field).toBeVisible();
    await expect(field).toBeDisabled();
    if (name.endsWith(' Tone')) await expect(field).toHaveText('Choose a tone');
    else await expect(field).toHaveValue('');
  }
}

test('a newer mode preview stays visible when an older write confirms', async ({ page, fp10 }) => {
  await page.clock.install();
  await fp10.start();
  await waitForArming(page);
  await expect(modeButton(page, 'Split')).toBeEnabled();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  await modeButton(page, 'Split').click();
  await page.clock.runFor(0);
  expect(await fp10.writes()).toEqual([enable, split]);

  await modeButton(page, 'Dual').click();
  await expectSelectedMode(page, 'Dual');
  await expect(modeStatus(page, 'Dual')).toHaveText('Applying Dual mode');
  await expect(modeStatus(page, 'Split')).toBeEmpty();
  await expectModeFields(page, 'Dual');
  await expectPreviewFields(page, ['Main Tone', 'Second Tone', 'Second Octave (octaves)', 'Balance']);

  await page.clock.runFor(6);
  expect(await fp10.writes()).toEqual([enable, split, dual]);
  await expectSelectedMode(page, 'Dual');
  await expect(modeStatus(page, 'Dual')).toHaveText('Applying Dual mode');
  await expectPreviewFields(page, ['Main Tone', 'Second Tone', 'Second Octave (octaves)', 'Balance']);
  await page.clock.runFor(2_000);
  await expect(applying(page)).toHaveCount(0);
  await expectSelectedMode(page, 'Dual');
  await expectModeFields(page, 'Dual');
  await expect(namedField(page, 'Main Tone')).toBeEnabled();
  await expect(namedField(page, 'Second Tone')).toBeEnabled();
  await expect(namedField(page, 'Second Tone')).toHaveText('E. Piano 1');
  expect(await fp10.writes()).toEqual([enable, split, dual]);
});

test('turning Live off or disconnecting discards a queued mode preview', async ({ page, fp10 }) => {
  await page.clock.install();
  await fp10.start();
  await waitForArming(page);
  await expect(modeButton(page, 'Split')).toBeEnabled();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  await modeButton(page, 'Split').press('Enter');
  await expectSelectedMode(page, 'Split');
  await expectPreviewFields(page, ['Upper Tone']);
  await live(page).press('Space');
  await expectSelectedMode(page, 'Single');
  await expectModeFields(page, 'Single');
  await expect(namedField(page, 'Main Tone')).toBeDisabled();
  await expect(applying(page)).toHaveCount(0);

  await live(page).press('Space');
  await expect(modeButton(page, 'Twin')).toBeEnabled();
  await modeButton(page, 'Twin').press('Enter');
  await expectSelectedMode(page, 'Twin');
  await expectPreviewFields(page, ['Main Tone', 'Submode']);
  await fp10.disconnect();
  await page.clock.runFor(600);
  await expectSelectedMode(page);
  await expectModeFields(page);
  await expect(applying(page)).toHaveCount(0);
  expect(await fp10.writes()).toEqual([enable]);
});

test('unknown mode hides specific fields and a piano-originated change discards a focused Split draft', async ({
  page,
  fp10,
}) => {
  await page.clock.install();
  await fp10.start({ mode: 127 });
  await waitForArming(page);
  await expectSelectedMode(page);
  await expectModeButtonsDisabled(page);
  await expectModeFields(page);
  await expectGlobalFields(page);
  await expect(tempoField(page)).toBeEnabled();
  await expect(midiStatus(page)).toHaveText(
    'MIDI writes enabled for other settings. Keyboard mode changes locked: Read a recognized value for this setting first.',
  );

  await fp10.setModeOnNextRead(1);
  await page.clock.runFor(3_000);
  await expectModeFields(page, 'Split');
  const octave = splitLeftOctave(page);
  await expect(octave).toHaveValue('0');
  await expect(midiStatus(page)).toHaveText('MIDI writes enabled.');
  await octave.fill('1');
  await expect(octave).toBeFocused();

  await fp10.setModeOnNextRead(2);
  await page.clock.runFor(3_000);
  await expectSelectedMode(page, 'Dual');
  await expectModeFields(page, 'Dual');
  await expect(modeButton(page, 'Dual')).toBeFocused();
  await fp10.setModeOnNextRead(1);
  await page.clock.runFor(3_000);
  await expect(octave).toBeVisible();
  await expect(octave).toHaveValue('0');
  await octave.fill('1');
  await fp10.setModeOnNextRead(127);
  await page.clock.runFor(3_000);
  await expectModeFields(page);
  await expectSelectedMode(page);
  await expectModeButtonsDisabled(page);
  await expect(page.getByRole('group', { name: 'Keyboard', exact: true })).toBeFocused();
  await expect(applying(page)).toHaveCount(0);
  expect(await fp10.writes()).toEqual([enable]);
});

test('switching off drops a focused draft and stops reads until keyboard resume', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  await page.clock.install();
  await fp10.start();
  const tempo = tempoField(page);
  await waitForArming(page);
  await tempo.fill('140');
  await expect(tempo).toBeFocused();
  await page.locator('label[for="live"] svg').click();
  await expect(live(page)).not.toBeChecked();
  await expect(tempo).toBeDisabled();
  await expect(tempo).toHaveValue('127');
  const traffic = (await fp10.snapshot()).traffic;
  await page.clock.runFor(1_000);
  expect((await fp10.snapshot()).traffic).toEqual(traffic);
  expect(await fp10.writes()).toEqual([enable]);

  const volumeReads = await fp10.readCount('01000213');
  await live(page).press('Space');
  await waitForArming(page);
  await expect.poll(() => fp10.readCount('01000213')).toBeGreaterThan(volumeReads);
  await expect(modeButton(page, 'Single')).toBeEnabled();
  await tempo.press('ArrowUp');
  await logged('info', 'Tempo 128 BPM verified.');
  await expect(tempo).toHaveValue('128');
  expect(await fp10.writes()).toEqual([enable, tempo128]);
});

test('turning Live off clears Applying and drops a queued edit but logs the sent write failure', async ({
  page,
  fp10,
}) => {
  const messages = captureConsole(page);
  await page.clock.install();
  await fp10.start();
  await waitForArming(page);
  const tempo = tempoField(page);
  await expect(tempo).toHaveValue('127');
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  await fp10.refuseNextWrite('01000309');
  await tempo.press('ArrowUp');
  await page.clock.runFor(0);
  expect(await fp10.writes()).toEqual([enable, tempo128]);
  await tempo.fill('140');
  await tempo.press('Enter');
  await expect(applying(page)).toHaveCount(1);
  await live(page).press('Space');
  await expect(tempo).toBeDisabled();
  await expect(applying(page)).toHaveCount(0);
  const tempoReads = await fp10.readCount('01000108');
  await page.clock.runFor(4);
  expect(await fp10.readCount('01000108')).toBe(tempoReads);
  await page.clock.runFor(1);
  expect(await fp10.readCount('01000108')).toBe(tempoReads + 1);
  expect(await fp10.writes()).toEqual([enable, tempo128]);
  await expect
    .poll(() => messages.filter((message) => message.type === 'error' && message.text.startsWith('[FP-10]')))
    .toEqual([{ type: 'error', text: '[FP-10] Readback mismatch: Tempo expected 128 BPM, received 127 BPM.' }]);
  await expect(tempo).toHaveValue('127');
  await expect(applying(page)).toHaveCount(0);
});

test('replacing a device during verification backoff leaves the new pair unaffected', async ({ page, fp10 }) => {
  const messages = captureConsole(page);
  await page.clock.install();
  await fp10.start({ secondPair: true });
  await devices(page).press('ArrowDown');
  await expect(devices(page)).toHaveValue('["fp10-in","fp10-out"]');
  await waitForArming(page);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  await fp10.refuseNextWrite('01000309');
  await tempoField(page).press('ArrowUp');
  await page.clock.runFor(0);
  expect(await fp10.writes()).toEqual([enable, tempo128]);

  await page.clock.runFor(6);
  await expect(applying(page)).toHaveCount(1);
  await devices(page).selectOption('["other-in","other-out"]');
  await expect(applying(page)).toHaveCount(0);
  await page.clock.runFor(2_000);
  await expect
    .poll(() => messages)
    .toContainEqual({
      type: 'error',
      text: '[FP-10] Previous device (Roland — FP-10 MIDI IN ↔ Roland — FP-10 MIDI OUT), Tempo write unconfirmed: MIDI ports changed or disconnected. Select both ports and probe again.',
    });
  await expect(tempoField(page)).toBeEnabled();
  await expect(tempoField(page)).toHaveValue('127');
  const { traffic } = await fp10.snapshot();
  const writes = traffic.filter((frame) => frame.kind === 'write');
  expect(writes.map(({ output, wire }) => [output, wire])).toEqual([
    ['fp10-out', enable],
    ['fp10-out', tempo128],
    ['other-out', enable],
  ]);
  const verificationReads = traffic
    .slice(traffic.indexOf(writes[1]) + 1)
    .filter((frame) => frame.kind === 'read' && frame.output === 'fp10-out' && frame.address === '01000108');
  expect(verificationReads).toHaveLength(1);
});

test('switching off during port open prevents the first MIDI request', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  await page.clock.install();
  await fp10.start({ holdOpens: true });
  await logged('debug', 'Master volume: waiting for MIDI ports (input connected/closed, output connected/closed).');
  await live(page).press('Space');
  await fp10.releaseOpens();
  await page.clock.runFor(1_000);
  expect((await fp10.snapshot()).traffic).toEqual([]);

  await live(page).press('Space');
  await waitForArming(page);
  expect(await fp10.writes()).toEqual([enable]);
});

test('requires a real first choice for ambiguous devices and unrecognized tones', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  await fp10.start({ secondPair: true, mainTone: [127, 127, 127] });
  await expect(devices(page).locator('option')).toHaveCount(2);
  await expect(devices(page)).toHaveJSProperty('selectedIndex', -1);
  expect((await fp10.snapshot()).traffic).toEqual([]);

  await devices(page).press('ArrowDown');
  await expect(devices(page)).toHaveValue('["fp10-in","fp10-out"]');
  const tone = namedField(page, 'Main Tone');
  await expect(tone).toBeEnabled();
  await expect(tone).toHaveText('Choose a tone');
  expect(await fp10.writes()).toEqual([enable]);
  await tone.press('Enter');
  const picker = page.getByRole('dialog', { name: 'Choose Main Tone' });
  await expect(picker.getByRole('button', { pressed: true })).toHaveCount(0);
  await expect(picker.getByRole('button', { name: 'Grand Piano 1' })).toBeFocused();
  await page.keyboard.press('Space');
  await logged('info', 'Grand Piano 1 verified.');
  await expect(tone).toHaveText('Grand Piano 1');
  expect(await fp10.writes()).toEqual([enable, grandPiano]);

  await fp10.disconnect();
  await expect(devices(page).locator('option')).toHaveCount(1);
  await expect(devices(page)).toHaveJSProperty('selectedIndex', -1);
  await fp10.reconnect();
  await expect(devices(page).locator('option')).toHaveCount(2);
  await expect(devices(page)).toHaveJSProperty('selectedIndex', -1);
  await expect(tone).toBeHidden();
  await expect(applying(page)).toHaveCount(0);
});

test('only a real off/on cycle arms a manual-only pair, without enabling advanced settings', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  await fp10.start({ setup: 'OTHER_PIANO' });
  const tempo = tempoField(page);
  await logged('warning', 'Advanced write compatibility not confirmed.');
  await expect(tempo).toHaveValue('127');
  await expect(tempo).toBeDisabled();
  expect(await fp10.writes()).toEqual([]);

  await live(page).evaluate((checkbox) => {
    checkbox.click();
    checkbox.click();
  });
  const setHidden = (hidden) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await setHidden(true);
  await logged('info', 'Live reads paused. Unsent edits discarded.');
  await expect(live(page)).toBeChecked();
  const volumeReads = await fp10.readCount('01000213');
  await setHidden(false);
  await expect.poll(() => fp10.readCount('01000213')).toBeGreaterThan(volumeReads);
  await expect(live(page)).toBeChecked();
  await expect(tempo).toBeDisabled();
  expect(await fp10.writes()).toEqual([]);

  await live(page).press('Space');
  await live(page).press('Space');
  await expect(tempo).toBeEnabled();
  await expectModeButtonsDisabled(page);
  await tempo.press('ArrowUp');
  await logged('info', 'Tempo 128 BPM verified.');
  await expect(tempo).toHaveValue('128');
  expect(await fp10.writes()).toEqual([enable, tempo128]);

  await live(page).press('Space');
  await fp10.disconnect();
  await fp10.reconnect();
  await devices(page).press('ArrowDown');
  const mapReads = await fp10.readCount('01000800');
  await live(page).press('Space');
  await expect.poll(() => fp10.readCount('01000800')).toBeGreaterThan(mapReads);
  await expect(tempo).toHaveValue('128');
  await expect(tempo).toBeDisabled();
  expect(await fp10.writes()).toEqual([enable, tempo128]);
});

test('shows why manual-only writes are locked and logs the reason once', async ({ page, fp10 }) => {
  const messages = captureConsole(page);
  await fp10.start({ setup: 'OTHER_PIANO' });
  const explanation =
    'Remote writes locked: automatic arming requires a confirmed FP-10 setup. Turn Live reads and writes off, then on to arm this device.';
  const lockMessages = () => messages.filter((message) => message.text === `[FP-10] ${explanation}`);
  await expect.poll(lockMessages).toEqual([{ type: 'info', text: `[FP-10] ${explanation}` }]);
  const volumeReads = await fp10.readCount('01000213');
  await expect.poll(() => fp10.readCount('01000213')).toBeGreaterThan(volumeReads);
  expect(lockMessages()).toHaveLength(1);
  await expect(tempoField(page)).toBeDisabled();
  expect(await fp10.writes()).toEqual([]);
  await expect(midiStatus(page)).toHaveText(explanation);
});

test('an explicit off/on cycle still waits for valid probe readbacks', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  await fp10.start({ setup: 'OTHER_PIANO', tempo: 0 });
  await logged('debug', 'Tempo: Unknown (raw 00 00).');
  await expect(tempoField(page)).toHaveValue('');
  const tempoReads = await fp10.readCount('01000108');
  await live(page).press('Space');
  await live(page).press('Space');
  await expect.poll(() => fp10.readCount('01000108')).toBeGreaterThan(tempoReads);
  await expect(tempoField(page)).toBeDisabled();
  expect(await fp10.writes()).toEqual([]);

  await fp10.setTempo(127);
  await expect(tempoField(page)).toBeEnabled();
  await expect(tempoField(page)).toHaveValue('127');
  expect(await fp10.writes()).toEqual([enable]);
});

test('pending manual consent does not arm a replacement pair', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  await fp10.start({ secondPair: true, setup: 'OTHER_PIANO', tempo: 0 });
  await devices(page).press('ArrowDown');
  await expect(devices(page)).toHaveValue('["fp10-in","fp10-out"]');
  await logged('debug', 'Tempo: Unknown (raw 00 00).');
  await expect(tempoField(page)).toHaveValue('');
  const tempoReads = await fp10.readCount('01000108');
  await live(page).press('Space');
  await live(page).press('Space');
  await expect.poll(() => fp10.readCount('01000108')).toBeGreaterThan(tempoReads);
  expect(await fp10.writes()).toEqual([]);

  await devices(page).selectOption('["other-in","other-out"]');
  await fp10.setTempo(127);
  await expect(tempoField(page)).toHaveValue('127');
  const replacementMapReads = async () =>
    (await fp10.snapshot()).traffic.filter(
      (frame) => frame.kind === 'read' && frame.output === 'other-out' && frame.address === '01000800',
    ).length;
  await expect.poll(replacementMapReads).toBe(1);
  await expect(tempoField(page)).toBeDisabled();
  expect(await fp10.writes()).toEqual([]);

  await live(page).press('Space');
  await live(page).press('Space');
  await expect(tempoField(page)).toBeEnabled();
  const writes = (await fp10.snapshot()).traffic.filter((frame) => frame.kind === 'write');
  expect(writes.map(({ output, wire }) => [output, wire])).toEqual([['other-out', enable]]);
});

test('can arm standard writes while a mismatched map leaves advanced writes disabled', async ({ page, fp10 }) => {
  const messages = captureConsole(page);
  await fp10.start({ map: 2 });
  await waitForArming(page);
  await expect
    .poll(() => messages)
    .toContainEqual({
      type: 'warning',
      text: '[FP-10] Advanced write compatibility not confirmed.',
    });
  const modeBlocks = () =>
    messages.filter(
      ({ type, text }) =>
        type === 'info' && /Writes blocked for .*Keyboard mode.*: Requires setup family CF15C and map 01\./.test(text),
    );
  await expect.poll(modeBlocks).toHaveLength(1);
  const volumeReads = await fp10.readCount('01000213');
  await expect.poll(() => fp10.readCount('01000213')).toBeGreaterThan(volumeReads);
  expect(modeBlocks()).toHaveLength(1);
  await expect(midiStatus(page)).toHaveText(/Keyboard mode changes locked: Requires setup family CF15C and map 01/);
  await expectSelectedMode(page, 'Single');
  await expectModeButtonsDisabled(page);
  expect(await fp10.writes()).toEqual([enable]);
});

test('loads the Pages document root under a project URL without escaping that path', async ({ page, fp10 }) => {
  const prefix = '/fp10/';
  const assets = [];
  // Model Pages mounting app/ at the project URL. The local server mounts it at /.
  await page.route('**/fp10/**', async (route) => {
    const url = new URL(route.request().url());
    assets.push(url.pathname.slice(prefix.length));
    url.pathname = `/${url.pathname.slice(prefix.length)}`;
    await route.fulfill({ response: await route.fetch({ url: url.href }) });
  });
  await fp10.start(undefined, prefix);
  await waitForArming(page);
  await expect(tempoField(page)).toBeEnabled();
  expect(assets.sort()).toEqual([
    '',
    'app.mjs',
    'devices.mjs',
    'live.mjs',
    'piano.mjs',
    'settings.mjs',
    'style.css',
    'theme.mjs',
    'tone-picker.mjs',
  ]);
  expect(await fp10.writes()).toEqual([enable]);
});
