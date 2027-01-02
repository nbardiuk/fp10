import { test as base, expect } from '@playwright/test';
import { installFakeFP10 } from './fake-fp10.mjs';

export const test = base.extend({
  fp10: async ({ page }, use) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    let started = false;
    const snapshot = () => page.evaluate(() => window.fakeFP10.snapshot());
    await use({
      async start(options = {}, path = '/') {
        await page.addInitScript(installFakeFP10, options);
        await page.goto(path);
        started = true;
      },
      snapshot,
      async writes() {
        return (await snapshot()).traffic.filter((frame) => frame.kind === 'write').map((frame) => frame.wire);
      },
      async readCount(address) {
        return (await snapshot()).traffic.filter((frame) => frame.kind === 'read' && frame.address === address).length;
      },
      setVolume: (value) => page.evaluate((value) => window.fakeFP10.setVolume(value), value),
      setMetronomeVolume: (value) => page.evaluate((value) => window.fakeFP10.setMetronomeVolume(value), value),
      setMetronome: (on) => page.evaluate((on) => window.fakeFP10.setMetronome(on), on),
      setTempo: (value) => page.evaluate((value) => window.fakeFP10.setTempo(value), value),
      setBeat: (value) => page.evaluate((value) => window.fakeFP10.setBeat(value), value),
      delayNextBeatReply: (delay) => page.evaluate((delay) => window.fakeFP10.delayNextBeatReply(delay), delay),
      setSecondTone: (value) => page.evaluate((value) => window.fakeFP10.setSecondTone(value), value),
      setTranspose: (value) => page.evaluate((value) => window.fakeFP10.setTranspose(value), value),
      setTuning: (hz) => page.evaluate((hz) => window.fakeFP10.setTuning(hz), hz),
      setModeOnNextRead: (value) => page.evaluate((value) => window.fakeFP10.setModeOnNextRead(value), value),
      refuseNextWrite: (address) => page.evaluate((address) => window.fakeFP10.refuseNextWrite(address), address),
      disconnect: () => page.evaluate(() => window.fakeFP10.disconnect()),
      reconnect: () => page.evaluate(() => window.fakeFP10.reconnect()),
      releaseOpens: () => page.evaluate(() => window.fakeFP10.releaseOpens()),
    });
    if (started && !page.isClosed()) expect((await snapshot()).errors, 'unexpected emulated MIDI traffic').toEqual([]);
    expect(pageErrors, 'uncaught browser errors').toEqual([]);
  },
});

export { expect };
