import { expect, test } from './fixtures.mjs';

const exact = (page) => page.getByRole('spinbutton', { name: 'Tempo (BPM)', exact: true });
const slider = (page) => page.getByRole('slider', { name: 'Tempo (BPM) range', exact: true });
const beat = (page) => page.getByRole('combobox', { name: 'Beat', exact: true });
const midi = (page) => page.getByRole('status', { name: 'MIDI', exact: true });
const preset = (page) => page.getByRole('button', { name: '120 BPM', exact: true });
const tempoRead = '01000108';
const beatRead = '0100021F';
const tempoSend = '01000309';
const enable = 'F0 41 10 00 00 00 28 12 01 00 03 06 01 75 F7';
const beat22 = 'F0 41 10 00 00 00 28 12 01 00 02 1F 00 5E F7';
const tempo120 = 'F0 41 10 00 00 00 28 12 01 00 03 09 00 78 7B F7';

async function start(page, fp10, options = {}, width = 320) {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.install();
  await fp10.start(options);
  await expect(exact(page)).toBeEnabled();
  await expect(beat(page)).toBeEnabled();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
}

async function bounds(page, min, max) {
  for (const control of [slider(page), exact(page)]) {
    await expect(control).toHaveAttribute('min', String(min));
    await expect(control).toHaveAttribute('max', String(max));
  }
  await expect(page.locator('#tempo-control .range-limits span')).toHaveText([String(min), String(max)]);
}

async function submit(page, value) {
  await exact(page).fill(String(value));
  await exact(page).press('Enter');
}

for (const { code, min, max, allowed, denied, wire } of [
  { code: 0, min: 10, max: 250, allowed: 250, denied: 251, wire: 'F0 41 10 00 00 00 28 12 01 00 03 09 01 7A 78 F7' },
  { code: 8, min: 20, max: 500, allowed: 20, denied: 19, wire: 'F0 41 10 00 00 00 28 12 01 00 03 09 00 14 5F F7' },
]) {
  test(`uses Beat ${code} bounds and sends only the legal Tempo ${allowed}`, async ({ page, fp10 }) => {
    await start(page, fp10, { beat: code });
    await bounds(page, min, max);
    await expect(page.getByRole('group', { name: 'Tempo presets' }).getByRole('button')).toHaveCount(6);
    await submit(page, denied);
    await expect(exact(page)).toHaveAttribute('aria-invalid', 'true');
    await expect(slider(page)).toHaveValue('127');
    await page.clock.runFor(300);
    expect(await fp10.writes()).toEqual([enable]);
    const offset = (await fp10.snapshot()).traffic.length;
    await submit(page, allowed);
    await page.clock.runFor(600);
    await expect(slider(page)).toHaveValue(String(allowed));
    expect(await fp10.writes()).toEqual([enable, wire]);
    const traffic = (await fp10.snapshot()).traffic.slice(offset);
    expect(traffic.slice(0, 3).map((frame) => [frame.kind, frame.address])).toEqual([
      ['read', beatRead],
      ['write', tempoSend],
      ['read', tempoRead],
    ]);
    const stepPastLimit = allowed === max ? 'ArrowUp' : 'ArrowDown';
    await exact(page).press(stepPastLimit);
    await slider(page).press(allowed === max ? 'ArrowRight' : 'ArrowLeft');
    await page.clock.runFor(250);
    await expect(exact(page)).toHaveValue(String(allowed));
    expect(await fp10.writes()).toEqual([enable, wire]);
  });
}

test('rules change on a panel Beat read and a fresh preflight rejects an edit queued against old bounds', async ({
  page,
  fp10,
}) => {
  await start(page, fp10);
  await bounds(page, 10, 500);
  await fp10.setBeat(0);
  await submit(page, 300);
  await page.clock.runFor(600);
  await bounds(page, 10, 250);
  await expect(exact(page)).toHaveValue('127');
  await expect(midi(page)).toHaveText('MIDI writes enabled.');
  expect(await fp10.writes()).toEqual([enable]);
  await fp10.setBeat(8);
  await page.clock.runFor(1300);
  await bounds(page, 20, 500);
  expect(await fp10.writes()).toEqual([enable]);
});

test('a newly discovered Beat cancels even a legal Tempo until the refreshed value is available', async ({
  page,
  fp10,
}) => {
  await start(page, fp10, { applyDelayByAddress: { [tempoSend]: 60 } });
  await expect(beat(page)).toHaveValue('4');
  const first = (await fp10.snapshot()).traffic.length;
  await fp10.setBeat(0);
  await submit(page, 200);
  await page.clock.runFor(0);
  await expect(exact(page)).toBeDisabled();
  await expect(preset(page)).toBeDisabled();
  await page.clock.runFor(250);

  expect(await fp10.writes()).toEqual([enable]);
  await expect(beat(page)).toHaveValue('0');
  await bounds(page, 10, 250);
  await expect(exact(page)).toHaveValue('127');
  await expect(midi(page)).toHaveText('MIDI writes enabled.');
  const notice = page.getByText('Tempo not sent: Beat changed. Try again.', { exact: true });
  await expect(notice).toBeVisible();
  expect((await fp10.snapshot()).traffic.slice(first).map(({ kind, address }) => [kind, address])).toEqual([
    ['read', beatRead],
    ['read', tempoRead],
  ]);

  const second = (await fp10.snapshot()).traffic.length;
  await submit(page, 200);
  await page.clock.runFor(6);
  await expect(page.getByRole('status', { name: 'Tempo', exact: true })).toHaveText('Applying Tempo');
  await page.clock.runFor(100);
  await expect(page.getByRole('status', { name: 'Tempo', exact: true })).toBeEmpty();
  await expect(exact(page)).toHaveValue('200');
  await expect(slider(page)).toHaveValue('200');
  await expect(notice).toBeHidden();
  await expect(midi(page)).toHaveText('MIDI writes enabled.');
  expect(await fp10.writes()).toEqual([enable, 'F0 41 10 00 00 00 28 12 01 00 03 09 01 48 2A F7']);
  expect((await fp10.snapshot()).traffic.slice(second).map(({ kind, address }) => [kind, address])).toEqual([
    ['read', beatRead],
    ['write', tempoSend],
    ['read', tempoRead],
    ['read', tempoRead],
    ['read', tempoRead],
  ]);
});

test('a Beat queued during Tempo preflight cancels that Tempo intent and drops an exact draft on Beat focus', async ({
  page,
  fp10,
}) => {
  await start(page, fp10);
  const offset = (await fp10.snapshot()).traffic.length;
  await fp10.delayNextBeatReply(50);
  await submit(page, 300);
  await page.clock.runFor(0);
  expect((await fp10.snapshot()).traffic.slice(offset).map(({ address }) => address)).toEqual([beatRead]);
  await exact(page).fill('301');
  await beat(page).focus();
  await expect(exact(page)).toHaveValue('300');
  await beat(page).selectOption({ label: '2/2' });
  await expect(exact(page)).toBeDisabled();
  await expect(preset(page)).toBeDisabled();
  await page.clock.runFor(600);
  await bounds(page, 10, 250);
  await expect(exact(page)).toHaveValue('127');
  expect(await fp10.writes()).toEqual([enable, beat22]);
  const traffic = (await fp10.snapshot()).traffic.slice(offset);
  expect(traffic.map((frame) => [frame.kind, frame.address])).toEqual([
    ['read', beatRead],
    ['write', beatRead],
    ['read', beatRead],
    ['read', tempoRead],
  ]);
});

test('turning Live off while Beat preflight is outstanding drops the Tempo write', async ({ page, fp10 }) => {
  await start(page, fp10);
  const reads = await fp10.readCount(beatRead);
  await fp10.delayNextBeatReply(50);
  await submit(page, 140);
  await page.clock.runFor(0);
  expect(await fp10.readCount(beatRead)).toBe(reads + 1);
  await page.getByRole('checkbox', { name: 'Live reads and writes' }).press('Space');
  await page.clock.runFor(600);
  await expect(exact(page)).toBeDisabled();
  await expect(exact(page)).toHaveValue('127');
  expect(await fp10.writes()).toEqual([enable]);
});

test('an armed session can explicitly recover invalid Tempo without displaying a clamped thumb', async ({
  page,
  fp10,
}) => {
  await start(page, fp10, { beat: 0 });
  await fp10.setTempo(500);
  await page.clock.runFor(1200);
  await expect(exact(page)).toHaveValue('500');
  await expect(page.getByText(/Reported tempo is out of range/)).toBeVisible();
  await expect(slider(page)).toBeDisabled();
  await expect(slider(page)).toHaveCSS('opacity', '0');
  await expect(preset(page)).toBeEnabled();
  expect(await fp10.writes()).toEqual([enable]);
  await preset(page).click();
  await page.clock.runFor(600);
  await expect(slider(page)).toBeEnabled();
  await expect(slider(page)).toHaveValue('120');
  expect(await fp10.writes()).toEqual([enable, tempo120]);

  await fp10.setTempo(999);
  await page.clock.runFor(1200);
  await expect(exact(page)).toHaveValue('');
  await expect(page.locator('#tempo-readback')).toHaveText('Tempo unavailable. Enter BPM or use a preset.');
  await expect(slider(page)).toHaveCSS('opacity', '0');
  await expect(exact(page)).toBeEnabled();
  expect(await fp10.writes()).toEqual([enable, tempo120]);
  await submit(page, 125);
  await page.clock.runFor(600);
  await expect(slider(page)).toHaveValue('125');
  await expect(slider(page)).toBeEnabled();
  expect(await fp10.writes()).toEqual([enable, tempo120, 'F0 41 10 00 00 00 28 12 01 00 03 09 00 7D 76 F7']);
});

for (const width of [320, 1089]) {
  test(`8/8 verifies delayed explicit recovery after a Beat write turns 333 BPM into raw 999 at ${width}px`, async ({
    page,
    fp10,
  }) => {
    const logged = [];
    page.on('console', (message) => logged.push(message.text()));
    await start(page, fp10, { beat: 9, tempoAfterBeat: { 10: 999 }, applyDelayByAddress: { [tempoSend]: 60 } }, width);
    await expect(beat(page)).toHaveValue('9');
    await bounds(page, 10, 333);
    await submit(page, 333);
    await page.clock.runFor(250);
    const tempo333 = 'F0 41 10 00 00 00 28 12 01 00 03 09 02 4D 24 F7';
    expect(logged).toContain('[FP-10] Tempo 333 BPM verified.');
    await expect(slider(page)).toHaveValue('333');
    const offsets = (await fp10.snapshot()).traffic.length;
    const presets = page.getByRole('group', { name: 'Tempo presets' }).getByRole('button');
    const beat88 = 'F0 41 10 00 00 00 28 12 01 00 02 1F 0A 54 F7';
    const boxes = () =>
      Promise.all(
        [slider(page), exact(page), preset(page), beat(page)].map((locator) =>
          locator.evaluate((node) => {
            const { x, y, width, height } = node.getBoundingClientRect();
            const { scrollLeft, scrollTop } = node.ownerDocument.scrollingElement;
            return [x + scrollLeft, y + scrollTop, width, height];
          }),
        ),
      );
    const before = await boxes();

    await beat(page).selectOption({ label: '8/8' });
    await page.clock.runFor(0);
    await page.clock.runFor(5);
    expect(logged).toContain('[FP-10] Beat 8/8 verified.');
    expect(logged.some((line) => /Wait for a fresh Tempo reading/.test(line))).toBe(true);
    await expect(exact(page)).toBeDisabled();
    await expect(slider(page)).toBeDisabled();
    await expect(preset(page)).toBeDisabled();
    await expect(page.getByRole('status').filter({ hasText: 'Waiting for Tempo readback.' })).toBeVisible();
    expect.soft(await boxes(), 'waiting for Tempo readback').toEqual(before);
    await page.clock.runFor(100);

    expect(logged).toContain('[FP-10] Tempo: Unknown (raw 07 67).');
    await bounds(page, 20, 500);
    await expect(midi(page)).toHaveText('MIDI writes enabled.');
    await expect(exact(page)).toHaveValue('');
    await expect(exact(page)).toBeEnabled();
    await expect(slider(page)).toBeDisabled();
    await expect(slider(page)).toHaveCSS('opacity', '0');
    await expect(presets).toHaveCount(6);
    for (const button of await presets.all()) await expect(button).toBeEnabled();
    const help = 'Tempo unavailable. Enter BPM or use a preset.';
    await expect.soft(page.getByRole('status').filter({ hasText: help })).toBeVisible({ timeout: 1000 });
    await expect.soft(exact(page)).toHaveAccessibleDescription(help, { timeout: 1000 });
    expect.soft(await boxes(), 'fresh invalid readback').toEqual(before);
    expect(await fp10.writes()).toEqual([enable, tempo333, beat88]);
    expect((await fp10.snapshot()).traffic.slice(offsets).map(({ kind, address }) => [kind, address])).toEqual([
      ['write', beatRead],
      ['read', beatRead],
      ['read', tempoRead],
    ]);

    const recovery = (await fp10.snapshot()).traffic.length;
    if (width === 320) await preset(page).click();
    else await submit(page, 120);
    await page.clock.runFor(6);
    expect(logged).toContain('[FP-10] RX Reply received: F0 41 10 00 00 00 28 12 01 00 01 08 07 67 08 F7');
    await expect(midi(page)).toHaveText('MIDI writes enabled.');
    await expect(page.getByRole('status', { name: 'Tempo', exact: true })).toHaveText('Applying Tempo');
    await page.clock.runFor(250);
    expect((await fp10.snapshot()).traffic.slice(recovery).map(({ kind, address }) => [kind, address])).toEqual([
      ['read', beatRead],
      ['write', tempoSend],
      ['read', tempoRead],
      ['read', tempoRead],
      ['read', tempoRead],
    ]);
    expect(logged).toContain('[FP-10] Tempo 120 BPM verified.');
    await expect(slider(page)).toBeEnabled();
    await expect(slider(page)).toHaveValue('120');
    await expect(exact(page)).toHaveValue('120');
    expect(await fp10.writes()).toEqual([enable, tempo333, beat88, tempo120]);
    expect(await boxes(), 'after explicit recovery').toEqual(before);
  });
}

test('unknown Beat disables edits and a cold invalid Tempo cannot arm the session', async ({ page, fp10 }) => {
  await page.clock.install();
  await fp10.start({ tempo: 999, beat: 0 });
  await expect(midi(page)).toHaveText(/Waiting for valid metronome and tempo reads/);
  await expect(beat(page)).toHaveValue('0');
  await expect(page.getByText('Tempo unavailable.', { exact: true })).toBeVisible();
  await expect(exact(page)).toBeDisabled();
  await expect(preset(page)).toBeDisabled();
  expect(await fp10.writes()).toEqual([]);
  await fp10.setBeat(127);
  await fp10.setTempo(120);
  await expect(page.getByText('Waiting for confirmed Beat.', { exact: true })).toBeVisible();
  await expect(exact(page)).toBeDisabled();
  await expect(preset(page)).toBeDisabled();
  expect(await fp10.writes()).not.toContain(tempo120);
});
