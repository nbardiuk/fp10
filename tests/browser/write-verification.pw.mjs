import { expect, test } from './fixtures.mjs';

const status = (page) => page.getByRole('status', { name: 'MIDI', exact: true });
const volume = (page) => page.getByRole('slider', { name: 'Master volume', exact: true });
const transposeB = (page) =>
  page.getByRole('toolbar', { name: 'Transpose keys' }).getByRole('button', { name: 'B3', exact: true });
const metronome = (page) => page.getByRole('button', { name: 'Start metronome', exact: true });
const split = (page) => page.getByRole('button', { name: 'Split', exact: true });

const volumeSetting = {
  title: 'Volume',
  write: '01000213',
  read: '01000213',
  control: volume,
  act: (x) => x.press('ArrowRight'),
};
const transposeSetting = {
  title: 'Transpose',
  write: '01000307',
  read: '01000101',
  control: transposeB,
  act: (x) => x.click(),
};

async function startWrite(page, fp10, setting, options = {}, refuse = false) {
  await page.clock.install();
  await fp10.start(options);
  await expect(status(page)).toHaveText('MIDI writes enabled.');
  const control = setting.control(page);
  await expect(control).toBeEnabled();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  if (refuse) await fp10.refuseNextWrite(setting.write);
  await setting.act(control);
  await page.clock.runFor(0);
  return async () => {
    const { traffic } = await fp10.snapshot();
    const writes = traffic.filter((frame) => frame.kind === 'write' && frame.address === setting.write);
    expect(writes).toHaveLength(1);
    const sent = writes[0];
    return traffic
      .slice(traffic.indexOf(sent) + 1)
      .filter((frame) => frame.kind === 'read' && frame.address === setting.read)
      .map((frame) => frame.at - sent.at);
  };
}

const modeSetting = {
  title: 'Keyboard mode',
  write: '01000200',
  read: '01000200',
  control: split,
  act: (x) => x.click(),
};

for (const setting of [
  volumeSetting,
  transposeSetting,
  { title: 'Metronome', write: '01000509', read: '0100010F', control: metronome, act: (x) => x.click() },
  modeSetting,
]) {
  test(`${setting.title} verifies with one addressed read at 5 ms when the value is ready`, async ({ page, fp10 }) => {
    const readTimes = await startWrite(page, fp10, setting);
    await page.clock.runFor(4);
    expect(await readTimes()).toEqual([]);
    await page.clock.runFor(1);
    expect(await readTimes()).toEqual([5]);
    await expect(page.getByRole('status').filter({ hasText: /^Applying / })).toHaveCount(0);
    await expect(status(page)).toHaveText('MIDI writes enabled.');
  });
}

for (const setting of [volumeSetting, transposeSetting, modeSetting]) {
  test(`${setting.title} verifies a slow write after exactly five read-only backoffs`, async ({ page, fp10 }) => {
    const readTimes = await startWrite(page, fp10, setting, { applyDelayByAddress: { [setting.write]: 700 } });
    const applying = page.getByRole('status').filter({ hasText: /^Applying / });
    const times = [];
    for (const delay of [5, 25, 50, 100, 200, 400]) {
      await page.clock.runFor(delay - 1);
      expect(await readTimes()).toEqual(times);
      await expect(applying).toHaveCount(1);
      await page.clock.runFor(1);
      times.push((times.at(-1) ?? 0) + delay);
      expect(await readTimes()).toEqual(times);
    }
    await expect(applying).toHaveCount(0);
    await expect(status(page)).toHaveText('MIDI writes enabled.');
  });
}

test('Volume locks after six old replies without resending the write', async ({ page, fp10 }) => {
  const readTimes = await startWrite(page, fp10, volumeSetting, {}, true);
  await page.clock.runFor(780);
  expect(await readTimes()).toEqual([5, 30, 80, 180, 380, 780]);
  await expect(status(page)).toHaveText(/Remote writes locked: Write verification failed or was lost/);
  await expect(volume(page)).toBeDisabled();
});
