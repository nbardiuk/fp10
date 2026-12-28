import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { LiveLane } from '../../app/live.mjs';

async function until(check) {
  const deadline = performance.now() + 1500;
  while (!check()) {
    assert.ok(performance.now() < deadline, 'condition did not become true');
    await wait(5);
  }
}

const io = { changed() {}, result() {}, pollError() {}, applicable: () => true, canWrite: () => true };

test('due reads run one at a time without a cooldown and wait for the next poll interval', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  t.mock.method(performance, 'now', () => Date.now());
  const first = Promise.withResolvers();
  const reads = [];
  const lane = new LiveLane(
    [
      { key: 'volume', period: 500 },
      { key: 'mode', period: 500 },
    ],
    {
      ...io,
      read(key) {
        reads.push(key);
        if (reads.length === 1) return first.promise;
      },
    },
  );
  try {
    lane.setPaused(false);
    t.mock.timers.tick(0);
    assert.deepEqual(reads, ['volume']);
    lane.readSoon('mode');
    t.mock.timers.tick(100);
    assert.deepEqual(reads, ['volume']);

    first.resolve();
    await first.promise;
    t.mock.timers.tick(0);
    assert.deepEqual(reads, ['volume', 'mode']);

    await Promise.resolve();
    t.mock.timers.tick(499);
    assert.deepEqual(reads, ['volume', 'mode']);
    t.mock.timers.tick(1);
    assert.deepEqual(reads, ['volume', 'mode', 'mode']);
    await Promise.resolve();
    t.mock.timers.tick(0);
    assert.deepEqual(reads, ['volume', 'mode', 'mode', 'volume']);
  } finally {
    lane.setPaused(true);
    first.resolve();
  }
});

test('a queued write runs before polling resumes after an optional timeout', async () => {
  const calls = [];
  let rejectOptional,
    active = 0;
  const lane = new LiveLane(
    [
      { key: 'volume', period: 25 },
      { key: 'optional', period: 40 },
      { key: 'tone', period: 90 },
      { key: 'mode', period: 90 },
      { key: 'setup', static: true },
    ],
    {
      ...io,
      async read(key) {
        assert.equal(++active, 1);
        calls.push(`read ${key}`);
        try {
          if (key === 'optional')
            await new Promise((_, reject) => {
              rejectOptional = reject;
            });
        } finally {
          active--;
        }
      },
      async write(key, value) {
        assert.equal(active, 0);
        calls.push(`write ${key} ${value}`);
      },
    },
    { backoff: 2000 },
  );
  try {
    lane.setPaused(false);
    await until(() => rejectOptional);
    lane.edit('volume', 0);
    assert.deepEqual(calls, ['read volume', 'read optional']);
    rejectOptional(new Error('unsupported'));
    await until(() => calls.includes('read setup'));
    assert.deepEqual(calls.slice(2, 6), ['write volume 0', 'read tone', 'read mode', 'read setup']);
    await until(() => calls.filter((call) => call === 'read volume').length > 1);
    assert.equal(calls.filter((call) => call === 'read optional').length, 1);
    assert.equal(calls.filter((call) => call === 'read setup').length, 1);
  } finally {
    lane.setPaused(true);
  }
});

test('rapid edits keep the latest value', async () => {
  const writes = [];
  const lane = new LiveLane([], {
    ...io,
    async write(key, value) {
      writes.push([key, value]);
    },
  });
  try {
    lane.setPaused(false);
    for (let value = 60; value >= 1; value--) lane.edit('volume', value, 50);
    lane.edit('volume', 0);
    await until(() => writes.length === 1);
    assert.deepEqual(writes, [['volume', 0]]);
  } finally {
    lane.setPaused(true);
  }
});

test('losing a gate during preflight blocks the send', { timeout: 1500 }, async () => {
  const preflight = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const writes = [];
  let allow = true;
  const lane = new LiveLane([], {
    ...io,
    canWrite: () => allow,
    async write(key, value, maySend) {
      preflight.resolve();
      await resume.promise;
      if (maySend()) writes.push([key, value]);
    },
  });
  try {
    lane.setPaused(false);
    lane.edit('mode', 2);
    await preflight.promise;
    allow = false;
    resume.resolve();
    await until(() => !lane.pending('mode'));
    assert.deepEqual(writes, []);
  } finally {
    lane.setPaused(true);
    resume.resolve();
  }
});

test('gate loss drops queued edits when a sent write finishes', { timeout: 1500 }, async () => {
  const sent = Promise.withResolvers();
  const readback = Promise.withResolvers();
  const result = Promise.withResolvers();
  const writes = [];
  let allow = true;
  const lane = new LiveLane([], {
    ...io,
    canWrite: () => allow,
    async write(key, value, maySend) {
      if (!maySend()) return;
      writes.push([key, value]);
      sent.resolve();
      await readback.promise;
      return 'Mode verified.';
    },
    result: (key, message) => result.resolve([key, message]),
  });
  try {
    lane.setPaused(false);
    lane.edit('mode', 2);
    await sent.promise;
    lane.edit('volume', 40);
    assert.equal(lane.pendingValue('volume'), 40);

    allow = false;
    readback.resolve();
    assert.deepEqual(await result.promise, ['mode', 'Mode verified.']);
    assert.equal(lane.pending('volume'), false);
    assert.deepEqual(writes, [['mode', 2]]);
  } finally {
    lane.setPaused(true);
    readback.resolve();
  }
});

test('a sent mode write stays visible to the transition guard while Pause drops queued edits', async () => {
  const writes = [];
  let finishReadback;
  const lane = new LiveLane([], {
    ...io,
    async write(key, value, maySend) {
      if (!maySend()) return;
      writes.push(value);
      await new Promise((resolve) => {
        finishReadback = resolve;
      });
    },
  });
  try {
    lane.setPaused(false);
    lane.edit('mode', 2);
    assert.equal(lane.pendingValue('mode'), 2);
    await until(() => finishReadback);
    assert.equal(lane.pendingValue('mode'), 2);
    lane.edit('mode', 0);
    assert.equal(lane.pendingValue('mode'), 0);
    lane.setPaused(true);
    assert.equal(lane.pendingValue('mode'), undefined);
    assert.equal(lane.pending('mode'), false);
    const transitioning = () => lane.pending('mode', { includeDraining: true });
    assert.equal(transitioning(), true);
    finishReadback();
    await until(() => !transitioning());
    lane.setPaused(false);
    await wait(25);
    assert.deepEqual(writes, [2]);
  } finally {
    lane.setPaused(true);
  }
});

test('slider reversal to the in-flight value cancels the queued move, and release only flushes', async () => {
  const writes = [];
  let verified;
  const lane = new LiveLane([], {
    ...io,
    read() {},
    async write(key, value) {
      writes.push(value);
      if (writes.length === 1)
        await new Promise((resolve) => {
          verified = resolve;
        });
    },
  });
  try {
    lane.setPaused(false);
    lane.edit('volume', 35, 120);
    lane.flush('volume');
    await until(() => verified);
    lane.edit('volume', 12, 120);
    lane.edit('volume', 35, 120);
    lane.flush('volume');
    verified();
    await until(() => !lane.pending('volume'));
    lane.flush('volume');
    await wait(25);
    assert.deepEqual(writes, [35]);
  } finally {
    lane.setPaused(true);
  }
});
