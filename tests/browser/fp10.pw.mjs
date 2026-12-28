/* global document */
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

async function expectNoApplyingTooltip(page) {
  await expect(page.getByRole('tooltip', { includeHidden: true })).toHaveCount(0);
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
  await expect(page.getByText('Master volume', { exact: true })).toHaveCount(1);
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

test('recovers after MIDI permission denial only when Connect MIDI is clicked', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  await fp10.start({ denyRequests: 1 });
  await logged('error', 'MIDI SysEx access failed (NotAllowedError): Denied by the test fixture');
  await expect(tempoField(page)).toBeDisabled();
  expect((await fp10.snapshot()).requests).toEqual([true]);
  expect((await fp10.snapshot()).traffic).toEqual([]);
  await page.getByRole('button', { name: 'Connect MIDI' }).click();
  await waitForArming(page);
  await expect(tempoField(page)).toBeEnabled();
  expect((await fp10.snapshot()).requests).toEqual([true, true]);
  expect(await fp10.writes()).toEqual([enable]);
});

test('metronome checkbox follows readbacks and sends one guarded toggle in each direction', async ({ page, fp10 }) => {
  const logged = watchConsole(page);
  await page.clock.install();
  await fp10.start({ holdOpens: true });
  const metronome = page.getByRole('checkbox', { name: 'Metronome', exact: true });
  const status = page.getByRole('status', { name: 'Metronome', exact: true });
  const card = page.locator('#metronome-control');
  await expect(metronome).toBeDisabled();
  await expect(metronome).toHaveJSProperty('indeterminate', true);
  expect(await fp10.writes()).toEqual([]);

  await fp10.releaseOpens();
  await waitForArming(page);
  await expect(metronome).toBeEnabled();
  await expect(metronome).not.toBeChecked();
  await expect(metronome).toHaveJSProperty('indeterminate', false);
  await fp10.setMetronome(true);
  await expect(metronome).toBeChecked();
  expect(await fp10.writes()).toEqual([enable]);

  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  const before = await layoutBoxes(card, metronome);
  await card.getByText('Metronome', { exact: true }).click();
  await expect(metronome).not.toBeChecked();
  await expect(status).toHaveText('Applying Metronome');
  await expect(card).toHaveCSS('border-top-style', 'dashed');
  await expectNoApplyingTooltip(page);
  expect(await layoutBoxes(card, metronome)).toEqual(before);
  expect(await fp10.writes()).toEqual([enable]);
  await page.clock.runFor(600);
  await logged('info', 'Metronome off verified.');
  await expect(metronome).not.toBeChecked();
  await expect(status).toBeEmpty();
  await expect(card).toHaveCSS('border-top-style', 'solid');
  expect(await layoutBoxes(card, metronome)).toEqual(before);
  expect(await fp10.writes()).toEqual([enable, metronomeToggle]);

  await metronome.press('Space');
  await expect(metronome).toBeChecked();
  await expect(metronome).toBeFocused();
  await expect(status).toHaveText('Applying Metronome');
  await page.clock.runFor(600);
  await logged('info', 'Metronome on verified.');
  await expect(metronome).toBeChecked();
  await expect(status).toBeEmpty();
  expect(await fp10.writes()).toEqual([enable, metronomeToggle, metronomeToggle]);
  await fp10.disconnect();
  await expect(metronome).toBeDisabled();
  await expect(metronome).toHaveJSProperty('indeterminate', true);
  expect(await fp10.writes()).toEqual([enable, metronomeToggle, metronomeToggle]);
});

test('volume readbacks sync both fields without overwriting an exact draft or making extra writes', async ({
  page,
  fp10,
}) => {
  const logged = watchConsole(page);
  await fp10.start();
  const { slider, exact } = numericFields(page, 'Master volume');
  await waitForArming(page);
  await expect(slider).toHaveValue('33');
  await expect(exact).toHaveValue('33');
  await fp10.setVolume(47);
  await expect(slider).toHaveValue('47');
  await expect(exact).toHaveValue('47');
  await exact.fill('62');
  await fp10.setVolume(48);
  await expect(slider).toHaveValue('48');
  await expect(exact).toHaveValue('62');
  await expect(applying(page)).toHaveCount(0);
  expect(await fp10.writes()).toEqual([enable]);

  await slider.press('ArrowRight');
  await expect(exact).toHaveValue('49');
  await logged('info', 'Master volume 49 verified.');
  expect(await fp10.writes()).toEqual([enable, volume49]);

  await exact.fill('49');
  const reads = await fp10.readCount('01000213');
  await exact.press('Enter');
  await expect.poll(() => fp10.readCount('01000213')).toBeGreaterThan(reads);
  expect(await fp10.writes()).toEqual([enable, volume49]);

  await fp10.setVolume(127);
  await expect(slider).toBeDisabled();
  await expect(slider).toHaveCSS('opacity', '0');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Not read');
  await expect(exact).toBeDisabled();
  await expect(exact).toHaveValue('');
  await fp10.disconnect();
  await expect(devices(page)).toHaveValue('');
  await expect(live(page)).toBeChecked();
  await expect(slider).toBeDisabled();
  expect(await fp10.writes()).toEqual([enable, volume49]);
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
  await page.clock.runFor(51);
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
const namedField = (scope, name) => scope.getByLabel(name, { exact: true }).and(scope.locator('input, select'));
const splitPoint = (page) => page.getByRole('combobox', { name: 'Point', exact: true });
const splitLeftOctave = (page) => namedField(page, 'Left Octave (octaves)');

function numericFields(page, name) {
  const volume = name === 'Master volume';
  return {
    slider: page.getByRole('slider', { name: volume ? name : `${name} range`, exact: true }),
    exact: page.getByRole('spinbutton', { name: volume ? `${name} exact value` : name, exact: true }),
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
  for (const label of ['Key Touch', 'Keyboard transpose (semitones)', 'Master tuning (Hz)']) {
    await expect(namedField(setup, label)).toBeVisible();
  }
  for (const label of [
    'Master volume',
    'Ambience',
    'Brilliance',
    'Metronome',
    'Tempo (BPM)',
    'Metronome volume',
    'Beat',
    'Downbeat',
  ]) {
    await expect(namedField(page, label)).toBeVisible();
  }
}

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
    ['Master volume', 0, 100],
    ['Tempo (BPM)', 10, 500],
    ['Metronome volume', 1, 10],
    ['Ambience', 0, 10],
    ['Brilliance', -10, 10],
    ['Keyboard transpose (semitones)', -6, 5],
    ['Master tuning (Hz)', 415.3, 466.2, 0.1],
  ]);
  await expect(tone).toHaveValue('0');
  const mainTone = await tone.elementHandle();
  expect(await fp10.writes()).toEqual([enable]);
  await modeButton(page, 'Split').click();
  await checkVisible('Split');
  await expectNumericWidgets(page, [
    ['Left Octave (octaves)', -2, 2],
    ['Balance', -8, 8],
  ]);
  await expect(page.getByRole('combobox', { name: 'Upper Tone', exact: true })).toHaveValue('0');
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
  await expect(page.getByRole('combobox', { name: 'Second Tone', exact: true })).toBeEnabled();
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
  await expect(page.getByRole('combobox', { name: 'Main Tone', exact: true })).toHaveValue('0');
  expect(await fp10.writes()).toEqual([enable, split, splitPoint61, dual, twin, single]);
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
  await expect(namedField(page, 'Main Tone')).toHaveValue('0');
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
  await page.clock.runFor(600);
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
    await expect(field).toHaveValue('');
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

  await page.clock.runFor(51);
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
  await expect(namedField(page, 'Second Tone')).toHaveValue('4');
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

  await fp10.setModeOnNextRead(1);
  await page.clock.runFor(3_000);
  await expectModeFields(page, 'Split');
  const octave = splitLeftOctave(page);
  await expect(octave).toHaveValue('0');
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
  await page.getByText('Live reads and writes', { exact: true }).click();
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
  await page.clock.runFor(49);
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

test('a replaced device logs its unconfirmed write without affecting the new pair', async ({ page, fp10 }) => {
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
  const writes = (await fp10.snapshot()).traffic.filter((frame) => frame.kind === 'write');
  expect(writes.map(({ output, wire }) => [output, wire])).toEqual([
    ['fp10-out', enable],
    ['fp10-out', tempo128],
    ['other-out', enable],
  ]);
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
  const tone = page.getByRole('combobox', { name: 'Main Tone' });
  await expect(tone).toBeEnabled();
  await expect(tone).toHaveJSProperty('selectedIndex', -1);
  await expect(tone.locator('option[value=""]')).toHaveCount(0);
  await expect(tone).toHaveValue('');
  expect(await fp10.writes()).toEqual([enable]);
  await tone.press('ArrowDown');
  await logged('info', 'Grand Piano 1 verified.');
  await expect(tone).toHaveValue('0');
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

test('explains a manual-only write lock once without adding console advice to the page', async ({ page, fp10 }) => {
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
  await expect(page.getByText(explanation, { exact: true })).toHaveCount(0);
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
  ]);
  expect(await fp10.writes()).toEqual([enable]);
});
