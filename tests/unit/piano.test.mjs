import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PianoSession } from '../../app/piano.mjs';
import { formatValue, settings, tempoRangeForBeat } from '../../app/settings.mjs';

const identityReply = 'F0 7E 10 06 02 41 19 03 00 00 10 01 00 00 F7';
const enable = 'F0 41 10 00 00 00 28 12 01 00 03 06 01 75 F7';
const readState = 'F0 41 10 00 00 00 28 11 01 00 01 0F 00 00 00 01 6E F7';
const stateOff = 'F0 41 10 00 00 00 28 12 01 00 01 0F 00 6F F7';
const stateOn = 'F0 41 10 00 00 00 28 12 01 00 01 0F 01 6E F7';
const toggle = 'F0 41 10 00 00 00 28 12 01 00 05 09 00 71 F7';
const readTempo = 'F0 41 10 00 00 00 28 11 01 00 01 08 00 00 00 02 74 F7';
const tempo108 = 'F0 41 10 00 00 00 28 12 01 00 01 08 00 6C 0A F7';
const tempo120 = 'F0 41 10 00 00 00 28 12 01 00 01 08 00 78 7E F7';
const tempo144 = 'F0 41 10 00 00 00 28 12 01 00 01 08 01 10 65 F7';
const set144 = 'F0 41 10 00 00 00 28 12 01 00 03 09 01 10 62 F7';
const readTone = 'F0 41 10 00 00 00 28 11 01 00 02 07 00 00 00 03 73 F7';
const piano2 = 'F0 41 10 00 00 00 28 12 01 00 02 07 00 00 01 75 F7';
const modeRead = 'F0 41 10 00 00 00 28 11 01 00 02 00 00 00 00 01 7C F7';
const singleMode = [modeRead, 'F0 41 10 00 00 00 28 12 01 00 02 00 00 7D F7'];
const splitMode = [modeRead, 'F0 41 10 00 00 00 28 12 01 00 02 00 01 7C F7'];
const readVolume = 'F0 41 10 00 00 00 28 11 01 00 02 13 00 00 00 01 69 F7';
const volume0 = 'F0 41 10 00 00 00 28 12 01 00 02 13 00 6A F7';

function receive(input, wire) {
  const event = new Event('midimessage');
  event.data = Uint8Array.from(wire.split(' '), (byte) => parseInt(byte, 16));
  input.dispatchEvent(event);
}

// Feed literal wire vectors back on the input. Synchronous replies catch listeners
// installed too late; the test does not share the production packet encoder.
function emulate(steps, options = {}) {
  const port = () =>
    Object.assign(new EventTarget(), {
      state: 'connected',
      connection: 'closed',
      async open() {
        this.connection = 'open';
      },
    });
  const input = port();
  const sent = [];
  const log = [];
  const output = Object.assign(port(), {
    send(data) {
      assert.equal(input.connection, 'open');
      assert.equal(this.connection, 'open');
      const wire = Buffer.from(data).toString('hex').match(/../g).join(' ').toUpperCase();
      sent.push(wire);
      const [expected, ...replies] = steps[sent.length - 1] ?? [];
      assert.equal(wire, expected, 'output packet');
      for (const reply of replies) receive(input, reply);
    },
  });
  const session = new PianoSession(input, output, (line) => log.push(line), {
    timeout: 35,
    pollTimeout: 35,
    openTimeout: 35,
    settle: 1,
    ...options,
  });
  return { session, input, output, sent, log };
}

const probe = [
  [readState, stateOff],
  [readTempo, tempo120],
];

async function pollWritePrerequisites(session) {
  await session.poll('metronome');
  await session.poll('tempo');
}

test('both prerequisite polls are read-only and enabling is explicit', async () => {
  const { session, sent } = emulate([...probe, [enable]]);
  assert.equal(session.canEnable, false);
  await assert.rejects(session.enableWrites(), /probe/i);
  await session.poll('metronome');
  assert.deepEqual(session.reading('metronome'), { raw: '00', value: 0 });
  await assert.rejects(session.enableWrites(), /probe/i);
  await session.poll('tempo');
  assert.deepEqual(session.reading('tempo'), { raw: '00 78', value: 120 });
  assert.equal(session.canEnable, true);
  assert.equal(session.writesEnabled, false);
  await assert.rejects(session.apply('tempo', 144), /locked/i);
  assert.equal(await session.enableWrites(() => false), undefined);
  assert.deepEqual(sent, [readState, readTempo]);
  await session.enableWrites();
  assert.equal(session.writesEnabled, true);
  assert.deepEqual(sent, [readState, readTempo, enable]);
});

test('repeated polls and remote enable reuse the same open ports', async () => {
  const captured = [
    [readState, stateOff],
    [readTempo, tempo108],
  ];
  const { session, input, output, sent } = emulate([...captured, ...captured, [enable]]);
  const opens = [0, 0];
  for (const [i, port] of [input, output].entries()) {
    const open = port.open.bind(port);
    port.open = () => (++opens[i] === 1 ? open() : new Promise(() => {}));
  }
  await pollWritePrerequisites(session);
  await pollWritePrerequisites(session);
  assert.deepEqual(session.reading('tempo'), { raw: '00 6C', value: 108 });
  await session.enableWrites();
  assert.equal(session.writesEnabled, true);
  assert.deepEqual(opens, [1, 1]);
  assert.deepEqual(sent, [readState, readTempo, readState, readTempo, enable]);
});

test('a genuinely closed input is reopened without reopening the output', async () => {
  const { session, input, output, sent, log } = emulate([...probe, [enable]]);
  await pollWritePrerequisites(session);
  input.connection = 'closed';
  output.open = () => assert.fail('an open output must not reopen when only the input closes');
  await session.enableWrites();
  assert.equal(input.connection, 'open');
  assert.ok(log.some((line) => /Remote enable.*input connected\/closed.*output connected\/open/.test(line)));
  assert.deepEqual(sent, [readState, readTempo, enable]);
});

test('an open promise that resolves while a port is still pending does not permit a send', async () => {
  const { session, output, sent } = emulate([]);
  output.connection = 'pending';
  output.open = async () => {};
  await assert.rejects(session.poll('metronome'), /Metronome.*output connected\/pending/);
  assert.deepEqual(sent, []);
  assert.equal(session.canEnable, false);
});

test('metronome reads first, toggles once on difference, then checks state', async () => {
  const { session, sent } = emulate([
    ...probe,
    [enable],
    [readState, stateOff],
    [readState, stateOff],
    [toggle],
    [readState, stateOn],
    [readState, stateOn],
    [readState, stateOn],
    [toggle],
    [readState, stateOff],
  ]);
  await pollWritePrerequisites(session);
  await session.enableWrites();
  assert.match(await session.apply('metronome', 0), /already off/i);
  assert.match(await session.apply('metronome', 1), /on verified/i);
  assert.match(await session.apply('metronome', 1), /already on/i);
  assert.match(await session.apply('metronome', 0), /off verified/i);
  assert.deepEqual(sent.slice(3), [readState, readState, toggle, readState, readState, readState, toggle, readState]);
});

test('tempo, Grand Piano 2 and zero volume use exact vectors and verify readback', async () => {
  const { session, sent } = emulate([
    ...probe,
    [enable],
    pair(beatAddress, '04'),
    [set144],
    [readTempo, tempo144],
    singleMode,
    [readTone, piano2],
    singleMode,
    [piano2, piano2],
    [readTone, piano2],
    singleMode,
    [volume0],
    [readVolume, volume0],
  ]);
  await pollWritePrerequisites(session);
  await session.enableWrites();
  for (const invalid of [9, 501, 44.5, NaN, '120']) {
    await assert.rejects(session.apply('tempo', invalid), /10 to 500/);
  }
  for (const invalid of [-1, 101, 2.5, NaN, '0']) {
    await assert.rejects(session.apply('volume', invalid), /0 to 100/);
  }
  await assert.rejects(session.apply('tone', 36), /listed value/);
  assert.match(await session.apply('tempo', 144), /144 BPM verified/);
  await session.poll('mode');
  await session.poll('tone');
  assert.match(await session.apply('tone', 1), /Grand Piano 2 verified/);
  assert.match(await session.apply('volume', 0), /0 verified/);
  assert.deepEqual(sent.slice(3), [
    rq(beatAddress),
    set144,
    readTempo,
    modeRead,
    readTone,
    modeRead,
    piano2,
    readTone,
    modeRead,
    volume0,
    readVolume,
  ]);
});

test('ignores wrong address, command, length and checksum', async () => {
  const malformed = [
    tempo120,
    stateOn.replace('28 12', '28 11'),
    stateOn.replace('28 12', '29 12'),
    stateOn.replace(' 01 6E F7', ' 00 01 6E F7'),
    stateOn.replace(' 6E F7', ' 00 F7'),
    stateOn.replace(' 01 6E F7', ' 81 6E F7'),
    stateOn.replace(' F7', ' F0'),
  ];
  const { session, sent } = emulate([[readState, ...malformed, stateOff]]);
  await session.poll('metronome');
  assert.deepEqual(session.reading('metronome'), { raw: '00', value: 0 });
  assert.deepEqual(sent, [readState]);
});

test('wrong input and unwanted identity do not satisfy a vendor read; busy commands do not send', async () => {
  const { session, sent } = emulate([[readState, identityReply]]);
  const otherInput = new EventTarget();
  const pending = session.poll('metronome');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, [readState]);
  receive(otherInput, stateOff);
  await assert.rejects(session.poll('tempo'), /in progress/i);
  await assert.rejects(pending, /Read timeout.*Metronome/);
  assert.deepEqual(sent, [readState]);
  assert.match(session.reading('metronome').error, /Read timeout/);
  assert.equal(session.canEnable, false);
  assert.equal(session.writesEnabled, false);
});

test('a stalled port open ends without sending; a late open cannot revive the poll', async () => {
  const { session, input, sent } = emulate([...probe, ...probe, [enable]]);
  await pollWritePrerequisites(session);
  const open = input.open.bind(input);
  input.connection = 'closed';
  let finishOpen;
  let openCount = 0;
  input.open = () =>
    new Promise((resolve) => {
      openCount++;
      finishOpen = () => resolve(open());
    });

  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(
      session.poll('metronome'),
      /Port open timeout.*Metronome.*input connected\/closed.*output connected\/open.*No MIDI message sent/,
    );
    assert.deepEqual(sent, [readState, readTempo]);
    assert.equal(session.canEnable, false);
  }
  assert.equal(openCount, 1);
  finishOpen();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, [readState, readTempo]);

  await pollWritePrerequisites(session);
  await session.enableWrites();
  assert.deepEqual(sent, [readState, readTempo, readState, readTempo, enable]);
});

test('disconnect while opening cancels immediately without sending', async () => {
  const { session, input, output, sent } = emulate([], { openTimeout: 1000 });
  input.open = () => new Promise(() => {});
  const pending = session.poll('metronome');
  output.state = 'disconnected';
  output.dispatchEvent(new Event('statechange'));
  await assert.rejects(pending, /ports changed or disconnected/i);
  assert.deepEqual(sent, []);
});

test('an immediate write echo is not readback; a readback timeout locks writes', async () => {
  const { session, sent } = emulate([
    ...probe,
    [enable],
    singleMode,
    [readTone, piano2],
    singleMode,
    [piano2, piano2],
    [readTone],
  ]);
  await pollWritePrerequisites(session);
  await session.enableWrites();
  await session.poll('mode');
  await session.poll('tone');
  await assert.rejects(session.apply('tone', 1), /Read timeout.*Main tone/);
  assert.equal(session.writesEnabled, false);
  assert.deepEqual(sent.slice(3), [modeRead, readTone, modeRead, piano2, readTone]);
});

test('a same-address echo at 4 ms is ignored before the 5 ms read listener', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const steps = [...probe, [enable], singleMode, [readTone, piano2], singleMode, [piano2], [readTone]];
  const { session, input, sent } = emulate(steps, { settle: undefined });
  await pollWritePrerequisites(session);
  await session.enableWrites();
  await session.poll('mode');
  await session.poll('tone');
  const failed = assert.rejects(session.apply('tone', 1), /Read timeout.*Main tone/);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(4);
  assert.deepEqual(sent, framesOf(steps.slice(0, -1)));
  receive(input, piano2);
  t.mock.timers.tick(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, framesOf(steps));
  t.mock.timers.tick(35);
  await failed;
  assert.equal(session.writesEnabled, false);
});

test('an unexpected readback locks writes without rechecking or resending', async () => {
  const { session, sent } = emulate([...probe, [enable], pair(beatAddress, '04'), [set144], [readTempo, tempo108]]);
  await pollWritePrerequisites(session);
  await session.enableWrites();
  await assert.rejects(session.apply('tempo', 144), /Readback mismatch.*144.*108/);
  assert.equal(session.writesEnabled, false);
  assert.equal(session.canEnable, false);
  assert.deepEqual(sent.slice(3), [rq(beatAddress), set144, readTempo]);
});

test('switching pairs cancels an active read and never carries write permission to the new pair', async () => {
  const { session, input, sent } = emulate([...probe, [enable], [readState]]);
  const next = emulate([]);
  await pollWritePrerequisites(session);
  await session.enableWrites();
  const pending = session.apply('metronome', 1);
  await new Promise((resolve) => setImmediate(resolve));
  session.invalidate();
  receive(input, stateOff);
  await assert.rejects(pending, /ports changed or disconnected/i);
  await assert.rejects(next.session.apply('metronome', 1), /locked/i);
  assert.equal(session.writesEnabled, false);
  assert.deepEqual(sent.slice(3), [readState]);
  assert.deepEqual(next.sent, []);
});

test('a port that finishes opening after a selection change cannot send on the old pair', async () => {
  const { session, input, sent } = emulate([]);
  const next = emulate(probe);
  let finishOpen;
  input.open = () =>
    new Promise((resolve) => {
      finishOpen = () => {
        input.connection = 'open';
        resolve();
      };
    });
  const pending = session.poll('metronome');
  session.invalidate();
  await assert.rejects(pending, /ports changed or disconnected/i);
  finishOpen();
  await pollWritePrerequisites(next.session);
  assert.deepEqual(sent, []);
  assert.deepEqual(next.sent, [readState, readTempo]);
  assert.equal(next.session.writesEnabled, false);
});

test('a connection closing after a write does not implicitly reopen for readback', async () => {
  const { session, input, sent } = emulate([...probe, [enable], [volume0]], { settle: 20 });
  await pollWritePrerequisites(session);
  await session.enableWrites();
  const pending = session.apply('volume', 0);
  await new Promise((resolve) => setImmediate(resolve));
  input.connection = 'closed';
  await assert.rejects(pending, /Master volume.*input connected\/closed/);
  assert.equal(session.writesEnabled, false);
  assert.deepEqual(sent.slice(3), [volume0]);
});

test('a disconnect after sending a write prevents readback and locks the session', async () => {
  const { session, input, sent } = emulate([...probe, [enable], [volume0]], { settle: 50 });
  await pollWritePrerequisites(session);
  await session.enableWrites();
  const pending = session.apply('volume', 0);
  await new Promise((resolve) => setImmediate(resolve));
  input.state = 'disconnected';
  input.dispatchEvent(new Event('statechange'));
  await assert.rejects(pending, /ports changed or disconnected/i);
  assert.equal(session.canEnable, false);
  assert.equal(session.writesEnabled, false);
  assert.deepEqual(sent.slice(3), [volume0]);
});

// Reference fixtures: literal addresses, sizes and payloads, with independent checksums.
const ascii = (text) => Array.from(text, (char) => char.charCodeAt(0).toString(16)).join(' ');
function frame(command, address, data) {
  const body = `${address} ${data}`;
  const sum = body
    .split(' ')
    .map((byte) => parseInt(byte, 16))
    .reduce((a, b) => a + b);
  const check = ((128 - (sum % 128)) % 128).toString(16).padStart(2, '0');
  return `F0 41 10 00 00 00 28 ${command} ${body} ${check} F7`.toUpperCase();
}
const rq = (addr, size = '01') => frame('11', addr, `00 00 00 ${size}`);
const dt = (addr, data) => frame('12', addr, data);
const pair = (addr, data, size) => [rq(addr, size), dt(addr, data)];
const setup = [pair('01 00 00 00', ascii('CF15C_0001_GL'.padEnd(32)), '20'), pair('01 00 08 00', '01')];
const framesOf = (steps) => steps.map(([wire]) => wire);

async function pollCompatibility(session) {
  await session.poll('setup');
  await session.poll('map');
}

async function armAdvanced(session) {
  await pollWritePrerequisites(session);
  await session.enableWrites();
  await pollCompatibility(session);
  session.setExperimental(true);
}

for (const cancel of [false, true]) {
  const scenario = cancel ? 'the write epoch ends before the reply arrives' : 'the recheck reply is lost';
  test(`Transpose remains unverified when ${scenario}`, async () => {
    const read = rq('01 00 01 01');
    const old = dt('01 00 01 01', '40');
    const expected = dt('01 00 01 01', '41');
    const write = dt('01 00 03 07', '41');
    const steps = [...probe, [enable], ...setup, [read, old], [write], [read, old], [read]];
    const { session, input, output, sent } = emulate(steps);
    await armAdvanced(session);
    await session.poll('transpose');
    let current = true;
    const send = output.send.bind(output);
    if (cancel) {
      output.send = (bytes) => {
        send(bytes);
        if (sent.length === steps.length) {
          current = false;
          receive(input, expected);
        }
      };
    }
    await assert.rejects(
      session.apply('transpose', 1, undefined, { current: () => current }),
      cancel ? /Readback mismatch.*received 0 semitones/ : /Read timeout: Keyboard transpose/,
    );
    assert.deepEqual(sent, framesOf(steps));
    assert.equal(session.writesEnabled, false);
    if (cancel) {
      assert.deepEqual(session.reading('transpose'), { raw: '40', value: 0 });
    } else {
      assert.match(session.reading('transpose').error, /Read timeout/);
    }
  });
}

test('a cached reading from before Pause cannot justify verification backoff', async () => {
  const old = dt('01 00 02 13', '21');
  const steps = [...probe, [enable], [readVolume, old], [volume0], [readVolume, old]];
  const { session, sent } = emulate(steps);
  await pollWritePrerequisites(session);
  await session.enableWrites();
  await session.poll('volume');
  session.resetWriteBaselines();
  assert.equal(session.reading('volume').value, 33);
  await assert.rejects(session.apply('volume', 0), /Readback mismatch/);
  assert.deepEqual(sent, framesOf(steps));
  assert.equal(session.writesEnabled, false);
});

test('prerequisite polls log changed readbacks and a late reply cannot authorize remote enable', async () => {
  const { session, input, sent, log } = emulate([...probe, probe[1], [readState], [readState, stateOff], [enable]], {
    pollTimeout: 25,
  });
  await session.poll('metronome');
  assert.equal(session.canEnable, false);
  await session.poll('tempo');
  assert.equal(session.canEnable, true);
  await session.poll('tempo');
  assert.deepEqual(sent, [readState, readTempo, readTempo]);
  const opening = 'Metronome: waiting for MIDI ports (input connected/closed, output connected/closed).';
  const stateReading = 'Metronome: Off (raw 00).';
  const tempoReading = 'Tempo: 120 BPM (raw 00 78).';
  assert.deepEqual(log, [opening, stateReading, tempoReading]);
  await assert.rejects(session.poll('metronome'), /Read timeout/);
  assert.equal(session.canEnable, false);
  await assert.rejects(session.enableWrites(), /probe/i);
  await assert.rejects(session.poll('metronome'), /earlier reply outstanding/);
  receive(input, stateOff);
  assert.equal(session.canEnable, false);
  await assert.rejects(session.enableWrites(), /probe/i);
  await session.poll('metronome');
  assert.deepEqual(session.reading('metronome'), { raw: '00', value: 0 });
  assert.equal(session.canEnable, true);
  await session.enableWrites();
  assert.equal(session.writesEnabled, true);
  assert.deepEqual(sent, [readState, readTempo, readTempo, readState, readState, enable]);
  assert.deepEqual(log, [
    opening,
    stateReading,
    tempoReading,
    'Metronome: late reply discarded. A fresh read can now run.',
    stateReading,
    `TX Output sent: ${enable}`,
  ]);
});

test('a late Off cannot authorize toggling an already-On metronome', async () => {
  const { session, input, output, sent } = emulate([...probe, [enable], [readState], [readState, stateOn]], {
    pollTimeout: 15,
  });
  await pollWritePrerequisites(session);
  await session.enableWrites();
  await assert.rejects(session.poll('metronome'), /Read timeout/);
  assert.equal(session.writesEnabled, true);
  const send = output.send.bind(output);
  output.send = (bytes) => {
    // The old reply would win if the app sent a new preflight before draining it.
    if (bytes[7] === 0x11) receive(input, stateOff);
    send(bytes);
  };
  await assert.rejects(session.apply('metronome', 1), /outstanding|late reply/i);
  assert.deepEqual(sent, [readState, readTempo, enable, readState]);
  output.send = send;
  receive(input, stateOff);
  assert.match(await session.apply('metronome', 1), /already on/);
  assert.deepEqual(sent, [readState, readTempo, enable, readState, readState]);
});

test('a timed-out value read or mode read blocks writes to its dependents, not unrelated settings', async () => {
  const mode = '01 00 02 00';
  const steps = [
    ...probe,
    [enable],
    ...setup,
    pair(mode, '00'),
    [rq(mode)],
    pair(mode, '7F'),
    [readVolume],
    pair(beatAddress, '04'),
    [set144],
    [readTempo, tempo144],
  ];
  const { session, input, sent } = emulate(steps, { pollTimeout: 15 });
  await armAdvanced(session);
  await session.poll('mode');
  await assert.rejects(session.poll('mode'), /Read timeout/);
  await assert.rejects(session.apply('mode', 1), /outstanding|late reply/i);
  receive(input, dt(mode, '01'));
  await assert.rejects(session.apply('mode', 1), /recognized value/);
  await session.poll('mode');
  await assert.rejects(session.apply('mode', 1), /recognized value/);
  await assert.rejects(session.poll('volume'), /Read timeout/);
  await assert.rejects(session.apply('volume', 0), /outstanding|late reply/i);
  await session.apply('tempo', 144);
  assert.deepEqual(sent, framesOf(steps));
});

test('possible write echoes cannot clear a timeout, even after reselecting the same input', async () => {
  const { session, input, output, sent } = emulate([...probe, [enable], [volume0], [readVolume]]);
  await pollWritePrerequisites(session);
  await session.enableWrites();
  await assert.rejects(session.apply('volume', 0), /Read timeout/);
  receive(input, volume0);
  session.invalidate();
  const next = new PianoSession(input, output, () => {});
  await assert.rejects(next.poll('volume'), /Reconnect the piano to clear possible write echoes/);
  receive(input, volume0);
  await assert.rejects(next.poll('volume'), /earlier reply outstanding/);
  assert.deepEqual(sent, [readState, readTempo, enable, volume0, readVolume]);
});

test('unknown tone and missing volume polls do not block remote enable', async () => {
  const unknown = dt('01 00 02 07', '00 00 07');
  const steps = [...probe, [readTone, unknown], [readVolume], [enable], [readTone, piano2], [readVolume, volume0]];
  const { session, input, sent } = emulate(steps);
  await pollWritePrerequisites(session);
  await session.poll('tone');
  await assert.rejects(session.poll('volume'), /Read timeout/);
  assert.deepEqual(session.reading('tone'), { value: undefined, raw: '00 00 07' });
  assert.match(session.reading('volume').error, /Read timeout/);
  assert.equal(session.canEnable, true);
  assert.equal(session.writesEnabled, false);
  await session.enableWrites();
  receive(input, volume0);
  await session.poll('tone');
  await session.poll('volume');
  assert.deepEqual(session.reading('volume'), { value: 0, raw: '00' });
  assert.equal(session.writesEnabled, true);
  assert.deepEqual(sent, framesOf(steps));
});

test('all 36 catalog tones write and read back distinct FP-10 SysEx tuples at stable selector values', async () => {
  const catalog = [
    ['Grand Piano 1', '00 00 00'],
    ['Grand Piano 2', '00 00 01'],
    ['Grand Piano 3', '00 00 02'],
    ['Grand Piano 4', '00 00 03'],
    ['E. Piano 1', '01 00 00'],
    ['E. Piano 2', '01 00 01'],
    ['Harpsichord 1', '00 00 05'],
    ['Harpsichord 2', '00 00 06'],
    ['Vibraphone', '01 00 04'],
    ['Jazz Organ 1', '02 00 03'],
    ['Church Organ 1', '02 00 05'],
    ['Strings 1', '02 00 00'],
    ['Strings 2', '02 00 01'],
    ['Synth Pad', '02 00 0C'],
    ['Jazz Scat', '02 00 09'],
    ['Ragtime Piano', '00 00 04'],
    ['E. Piano 3', '01 00 02'],
    ['Clav', '01 00 03'],
    ['Celesta', '01 00 05'],
    ['Synth Bell', '01 00 06'],
    ['Harp', '02 00 02'],
    ['Jazz Organ 2', '02 00 04'],
    ['Church Organ 2', '02 00 06'],
    ['Accordion', '02 00 07'],
    ['Choir 1', '02 00 08'],
    ['Choir 2', '02 00 0A'],
    ['Choir 3', '02 00 0B'],
    ['Nylon String Guitar', '02 00 0D'],
    ['Steel String Guitar', '02 00 0E'],
    ['Decay Strings', '02 00 0F'],
    ['Decay Choir', '02 00 10'],
    ['Decay Choir Pad', '02 00 11'],
    ['Acoustic Bass', '02 00 12'],
    ['Acoustic Bass + Cymbal', '02 00 13'],
    ['Fingered Bass', '02 00 14'],
    ['Thum Voice', '02 00 15'],
  ];
  const toneFrames = catalog.map(([, raw]) => dt('01 00 02 07', raw));
  assert.equal(new Set(toneFrames).size, 36);
  assert.equal(toneFrames[3], 'F0 41 10 00 00 00 28 12 01 00 02 07 00 00 03 73 F7');
  assert.equal(toneFrames[15], 'F0 41 10 00 00 00 28 12 01 00 02 07 00 00 04 72 F7');
  assert.equal(toneFrames[35], 'F0 41 10 00 00 00 28 12 01 00 02 07 02 00 15 5F F7');
  const steps = [
    singleMode,
    [readTone, piano2],
    ...toneFrames.flatMap((wire) => [singleMode, [wire], [readTone, wire], singleMode]),
  ];
  const { session, sent } = emulate([...probe, [enable], ...steps]);
  await pollWritePrerequisites(session);
  await session.enableWrites();
  await session.poll('mode');
  await session.poll('tone');
  const options = catalog.map(([label], value) => ({ value, label }));
  for (const key of ['tone', 'secondTone', 'splitLowerTone']) assert.deepEqual(settings[key].options, options);
  for (const [index, [name, raw]] of catalog.entries()) {
    assert.equal(await session.apply('tone', index), `${name} verified.`);
    assert.deepEqual(session.reading('tone'), { value: index, raw });
  }
  assert.deepEqual(sent.slice(3), framesOf(steps));
});

test('Split writes use the named register only, with current-epoch read and mode checks on both sides', async () => {
  const cases = [
    ['tone', '01 00 02 07', '00 00 07', 0, '00 00 00', 15, '00 00 04', [36], '03'],
    ['splitLowerTone', '01 00 02 0A', '00 00 07', 20, '02 00 02', 35, '02 00 15', [-1], '03'],
    ['splitPoint', '01 00 02 01', '22', 35, '23', 95, '5F', [34, 96, 60.5]],
    ['splitLeftOctave', '01 00 02 02', '43', -2, '3E', 2, '42', [-3, 3]],
    ['splitBalance', '01 00 02 03', '37', -8, '38', 8, '48', [-9, 9]],
  ];
  const steps = [
    ...probe,
    [enable],
    ...setup,
    splitMode,
    ...cases.flatMap(([, address, unknown, , low, , high, , size]) => [
      pair(address, unknown, size),
      pair(address, low, size),
      splitMode,
      pair(address, low, size),
      [dt(address, high)],
      pair(address, high, size),
      splitMode,
      splitMode,
      pair(address, high, size),
      [dt(address, low)],
      pair(address, low, size),
      splitMode,
    ]),
  ];
  const { session, sent } = emulate(steps);
  await armAdvanced(session);
  await session.poll('mode');
  for (const [key, , raw, low, lowRaw, high, highRaw, invalid] of cases) {
    await assert.rejects(session.apply(key, high), /recognized value/);
    await session.poll(key);
    assert.deepEqual(session.reading(key), { raw, value: undefined });
    await assert.rejects(session.apply(key, high), /recognized value/);
    await session.poll(key);
    for (const value of invalid) await assert.rejects(session.apply(key, value), /from|listed value/);
    assert.match(await session.apply(key, high), /verified/);
    assert.deepEqual(session.reading(key), { raw: highRaw, value: high });
    assert.match(await session.apply(key, low), /verified/);
    assert.deepEqual(session.reading(key), { raw: lowRaw, value: low });
  }
  assert.deepEqual(sent, framesOf(steps));
  assert.equal(formatValue('splitPoint', 60), 'C4 (60)');
  assert.equal(formatValue('splitBalance', 0), 'Center (0)');
  assert.equal(formatValue('splitBalance', -1), '-1 (toward left)');
  assert.equal(formatValue('splitBalance', 1), '+1 (toward right)');
});

test('the removed Split right octave accepts no read or write requests', async () => {
  const steps = [...probe, [enable], ...setup, splitMode];
  const { session, sent } = emulate(steps);
  await armAdvanced(session);
  await session.poll('mode');
  await assert.rejects(session.poll('splitRightOctave'), /Unknown setting/);
  await assert.rejects(() => session.poll('splitRightOctave'), /Unknown setting/);
  await assert.rejects(session.apply('splitRightOctave', 1), /read-only/);
  assert.deepEqual(sent, framesOf(steps));
});

test('Split mode alone does not let cached field values authorize a write', async () => {
  for (const [key, cached, current, edit, raw] of [
    ['splitPoint', pair('01 00 02 01', '3C'), pair('01 00 02 01', '22'), 61, '22'],
    ['tone', [readTone, piano2], pair('01 00 02 07', '00 00 07', '03'), 15, '00 00 07'],
  ]) {
    // The device left and re-entered Split between reads, so both modes look the same.
    const steps = [...probe, [enable], ...setup, splitMode, cached, splitMode, current];
    const { session, sent } = emulate(steps);
    await armAdvanced(session);
    await session.poll('mode');
    await session.poll(key);
    await assert.rejects(session.apply(key, edit), /recognized value/);
    assert.deepEqual(session.reading(key), { value: undefined, raw });
    assert.equal(session.writesEnabled, true);
    assert.deepEqual(sent, framesOf(steps));
  }
});

test('Split tones require remote unlock, compatible setup, and experimental permission', async () => {
  const keys = ['tone', 'splitLowerTone'];
  const reads = [splitMode, [readTone, piano2], pair('01 00 02 0A', '00 00 00', '03')];
  const steps = [...reads, ...probe, [enable], setup[0], pair('01 00 08 00', '02'), ...setup];
  const { session, sent } = emulate(steps);
  for (const key of ['mode', ...keys]) await session.poll(key);
  const rejectWrites = async (reason) => {
    for (const key of keys) await assert.rejects(session.apply(key, 1), reason);
  };
  await rejectWrites(/locked/);
  await pollWritePrerequisites(session);
  await session.enableWrites();
  await pollCompatibility(session);
  await rejectWrites(/Requires setup family CF15C and map 01/);
  await pollCompatibility(session);
  await rejectWrites(/Experimental writes are off/);
  session.setExperimental(true);
  assert.equal(session.experimentalEnabled, true);
  assert.deepEqual(sent, framesOf(steps));
});

test('mode changes clear every Split reading and do not send a stale main or Split edit', async () => {
  const fields = [
    ['tone', [readTone, piano2]],
    ['splitLowerTone', pair('01 00 02 0A', '00 00 00', '03')],
    ['splitPoint', pair('01 00 02 01', '3C')],
    ['splitLeftOctave', pair('01 00 02 02', '40')],
    ['splitBalance', pair('01 00 02 03', '40')],
  ];
  const steps = [
    ...probe,
    [enable],
    ...setup,
    singleMode,
    [readTone, piano2],
    splitMode,
    ...fields.map(([, reading]) => reading),
    singleMode,
    splitMode,
  ];
  const { session, sent } = emulate(steps);
  await armAdvanced(session);
  await session.poll('mode');
  await session.poll('tone');
  await assert.rejects(session.apply('tone', 1), /mode changed/i);
  for (const [key] of fields) await session.poll(key);
  await assert.rejects(session.apply('splitPoint', 61), /confirm Split/);
  await session.poll('mode');
  for (const [key] of fields) assert.equal(session.reading(key), undefined);
  await assert.rejects(session.apply('tone', 1), /recognized value/);
  await assert.rejects(session.apply('splitPoint', 61), /recognized value/);
  assert.deepEqual(sent, framesOf(steps));
});

test('a delayed main tone match is not verified if the piano entered Split', async () => {
  const piano1 = dt('01 00 02 07', '00 00 00');
  const steps = [
    ...probe,
    [enable],
    singleMode,
    [readTone, piano1],
    singleMode,
    [piano2],
    [readTone, piano1],
    [readTone, piano2],
    splitMode,
  ];
  const { session, sent } = emulate(steps);
  await pollWritePrerequisites(session);
  await session.enableWrites();
  await session.poll('mode');
  await session.poll('tone');
  await assert.rejects(session.apply('tone', 1), /Main tone write sent.*Single mode was not confirmed.*Split/);
  assert.equal(session.reading('tone'), undefined);
  assert.equal(session.writesEnabled, false);
  assert.deepEqual(sent, framesOf(steps));
});

test('Split edits do not verify on mismatched register or mode, and a late reply cannot reopen a write', async () => {
  for (const [key, address, before, after, value, readback, confirmation, error] of [
    ['splitPoint', '01 00 02 01', '3C', '3D', 61, '3E', [], /Readback mismatch/],
    [
      'splitPoint',
      '01 00 02 01',
      '3C',
      '3D',
      61,
      '3D',
      [singleMode],
      /write sent.*Split mode was not confirmed.*Single/,
    ],
    [
      'splitPoint',
      '01 00 02 01',
      '3C',
      '3D',
      61,
      '3D',
      [pair('01 00 02 00', '7F')],
      /write sent.*Split mode was not confirmed.*unknown value 7F/,
    ],
  ]) {
    const steps = [
      ...probe,
      [enable],
      ...setup,
      splitMode,
      pair(address, before),
      splitMode,
      pair(address, before),
      [dt(address, after)],
      pair(address, readback),
      ...confirmation,
    ];
    const { session, sent } = emulate(steps);
    await armAdvanced(session);
    await session.poll('mode');
    await session.poll(key);
    await assert.rejects(session.apply(key, value), error);
    assert.equal(session.writesEnabled, false);
    assert.deepEqual(sent, framesOf(steps));
  }
  const steps = [...probe, [enable], ...setup, splitMode, [readTone], singleMode];
  const { session, input, sent } = emulate(steps, { pollTimeout: 15 });
  await armAdvanced(session);
  await session.poll('mode');
  await assert.rejects(session.poll('tone'), /Read timeout/);
  await session.poll('mode');
  await assert.rejects(session.apply('tone', 1), /earlier reply outstanding/);
  receive(input, piano2);
  await assert.rejects(session.apply('tone', 1), /Read the main tone/);
  assert.deepEqual(sent, framesOf(steps));
});

test('unknown metronome state is visible and cannot cause a toggle', async () => {
  const { session, sent } = emulate([...probe, [enable], [readState, dt('01 00 01 0F', '02')]]);
  await pollWritePrerequisites(session);
  await session.enableWrites();
  await assert.rejects(session.apply('metronome', 1), /No toggle sent/);
  assert.deepEqual(session.reading('metronome'), { value: undefined, raw: '02' });
  assert.deepEqual(sent, [readState, readTempo, enable, readState]);
});

test('experimental gates require captured setup, separate permission and plausible per-setting reads', async () => {
  const amb = '01 00 02 1A';
  const noMap = [setup[0], [setup[1][0]]];
  const wrongFamily = [pair('01 00 00 00', ascii('OTHER_0001_GL'.padEnd(32)), '20'), setup[1]];
  const wrongMap = [setup[0], pair('01 00 08 00', '02')];
  const steps = [
    ...probe,
    [enable],
    ...noMap,
    ...wrongFamily,
    ...wrongMap,
    ...setup,
    pair('01 00 02 21', '00'),
    pair(amb, '02'),
    [dt(amb, '03')],
    pair(amb, '03'),
  ];
  const { session, input, sent } = emulate(steps);
  await pollWritePrerequisites(session);
  await session.enableWrites();
  for (let i = 0; i < 3; i++) {
    await session.poll('setup');
    if (i === 0) await assert.rejects(session.poll('map'), /Read timeout: Address-map version/);
    else await session.poll('map');
    assert.equal(session.compatibleSetup, false);
    assert.equal(session.writesEnabled, true);
    assert.throws(() => session.setExperimental(true), /check the FP-10 setup/);
    if (i === 0) receive(input, setup[1][1]);
  }
  await pollCompatibility(session);
  assert.equal(session.reading('setup').value, 'CF15C_0001_GL');
  assert.equal(session.compatibleSetup, true);
  await assert.rejects(session.apply('ambience', 3), /Experimental writes are off/);
  session.setExperimental(true);
  await assert.rejects(session.apply('ambience', 3), /Read a recognized value/);
  await session.poll('metVolume');
  assert.deepEqual(session.reading('metVolume'), { raw: '00', value: undefined });
  await assert.rejects(session.apply('metVolume', 5), /Read a recognized value/);
  await session.poll('ambience');
  await session.apply('ambience', 3);
  assert.deepEqual(sent, framesOf(steps));
  session.invalidate();
  assert.equal(session.experimentalEnabled, false);
  assert.equal(session.reading('setup'), undefined);
});

test('a failed optional poll revokes only that setting’s write eligibility', async () => {
  const amb = '01 00 02 1A',
    touch = '01 00 02 1D';
  const steps = [pair(amb, '02'), pair(touch, '03'), [rq(amb)], [dt(touch, '04')], pair(touch, '04')];
  const { session, sent } = emulate([...probe, [enable], ...setup, ...steps]);
  await armAdvanced(session);
  await session.poll('ambience');
  await session.poll('touch');
  await assert.rejects(session.poll('ambience'), /Read timeout: Ambience/);
  await assert.rejects(session.apply('ambience', 3), /earlier reply outstanding/);
  assert.equal(session.experimentalEnabled, true);
  await session.apply('touch', 4);
  assert.deepEqual(sent.slice(5), framesOf(steps));
});

test('experimental codecs enforce bounds and exact low and high packets', async () => {
  const cases = [
    ['metVolume', '01 00 02 21', '01 00 02 21', 1, '01', 10, '0A', [0, 11]],
    ['ambience', '01 00 02 1A', '01 00 02 1A', 0, '00', 10, '0A', [-1, 11]],
    ['brilliance', '01 00 02 1C', '01 00 02 1C', -10, '36', 10, '4A', [-11, 11]],
    ['touch', '01 00 02 1D', '01 00 02 1D', 0, '00', 5, '05', [-1, 6]],
    ['transpose', '01 00 01 01', '01 00 03 07', -6, '3A', 5, '45', [-7, 6]],
    ['tuning', '01 00 02 18', '01 00 02 18', 415.3, '00 09', 466.2, '04 06', [415.2, 466.3, 440.05], '02'],
  ];
  const steps = cases.flatMap(([, read, write, , lo, , hi, , size]) => [
    pair(read, lo, size),
    [dt(write, hi)],
    pair(read, hi, size),
    [dt(write, lo)],
    pair(read, lo, size),
  ]);
  const { session, sent } = emulate([...probe, [enable], ...setup, ...steps]);
  await armAdvanced(session);
  for (const [key, , , low, , high, , invalid] of cases) {
    await session.poll(key);
    assert.equal(session.reading(key).value, low);
    for (const value of invalid) await assert.rejects(session.apply(key, value), /from|listed value/);
    await session.apply(key, high);
    assert.equal(session.reading(key).value, high);
    await session.apply(key, low);
    assert.equal(session.reading(key).value, low);
  }
  assert.deepEqual(sent.slice(5), framesOf(steps));
});

test('only the mode register is written when entering Split and returning to Single', async () => {
  const read = 'F0 41 10 00 00 00 28 11 01 00 02 00 00 00 00 01 7C F7';
  const single = 'F0 41 10 00 00 00 28 12 01 00 02 00 00 7D F7';
  const split = 'F0 41 10 00 00 00 28 12 01 00 02 00 01 7C F7';
  const steps = [
    ...probe,
    [enable],
    ...setup,
    [read, single],
    [read, single],
    [split],
    [read, split],
    [read, split],
    [single],
    [read, single],
  ];
  const { session, sent } = emulate(steps);
  await armAdvanced(session);
  await session.poll('mode');
  assert.equal(await session.apply('mode', 1), 'Keyboard mode Split verified.');
  assert.deepEqual(session.reading('mode'), { raw: '01', value: 1 });
  assert.equal(await session.apply('mode', 0), 'Keyboard mode Single verified.');
  assert.deepEqual(session.reading('mode'), { raw: '00', value: 0 });
  assert.deepEqual(sent, framesOf(steps));
});

test('leaving recognized Split still obeys the remote write lock, setup, map, and experimental gates', async () => {
  const mode = pair('01 00 02 00', '01');
  const wrongFamily = pair('01 00 00 00', ascii('OTHER_0001_GL'.padEnd(32)), '20');
  const wrongMap = pair('01 00 08 00', '02');
  const steps = [mode, ...probe, [enable], wrongFamily, setup[1], setup[0], wrongMap, ...setup];
  const { session, sent } = emulate(steps);
  await session.poll('mode');
  await assert.rejects(session.apply('mode', 0), /locked/);
  await pollWritePrerequisites(session);
  await session.enableWrites();
  for (let i = 0; i < 2; i++) {
    await pollCompatibility(session);
    await assert.rejects(session.apply('mode', 0), /Requires setup family CF15C and map 01/);
  }
  await pollCompatibility(session);
  await assert.rejects(session.apply('mode', 0), /Experimental writes are off/);
  session.setExperimental(true);
  assert.equal(session.writeBlock('mode'), undefined);
  assert.deepEqual(sent, framesOf(steps));
});

test('a Split write that keeps reading Single locks after six reads without resending', async () => {
  const mode = '01 00 02 00';
  const single = pair(mode, '00');
  const steps = [...probe, [enable], ...setup, single, single, [dt(mode, '01')], ...Array(6).fill(single)];
  const { session, sent } = emulate(steps);
  await armAdvanced(session);
  await session.poll('mode');
  await assert.rejects(session.apply('mode', 1), /Readback mismatch: Keyboard mode expected Split, received Single/);
  assert.equal(session.writesEnabled, false);
  assert.deepEqual(sent, framesOf(steps));
});

test('Dual and Twin layer writes are separate and only use their active mode', async () => {
  const mode = '01 00 02 00',
    second = '01 00 02 0D',
    twin = '01 00 02 06';
  const dual = pair(mode, '02'),
    split = pair(mode, '01');
  const secondary = pair(second, '00 00 03', '03');
  const steps = [
    pair(mode, '00'),
    secondary,
    pair(mode, '00'),
    [dual[1]],
    dual,
    secondary,
    dual,
    [dt(second, '02 00 0C')],
    pair(second, '02 00 0C', '03'),
    dual,
    split,
  ];
  const { session, sent } = emulate([...probe, [enable], ...setup, ...steps]);
  await armAdvanced(session);
  await session.poll('mode');
  await session.poll('secondTone');
  await assert.rejects(session.apply('secondTone', 13), /confirm Dual/);
  await session.apply('mode', 2);
  assert.equal(session.reading('secondTone'), undefined);
  await session.poll('secondTone');
  assert.equal(session.reading('secondTone').raw, '00 00 03');
  await session.apply('secondTone', 13);
  assert.equal(session.reading('secondTone').raw, '02 00 0C');
  await assert.rejects(session.apply('secondTone', 0), /confirm Dual/);
  assert.equal(formatValue('mode', session.reading('mode').value), 'Split');
  await assert.rejects(session.apply('twin', 0), /confirm Twin/);
  assert.equal(session.writesEnabled, true);
  assert.deepEqual(sent.slice(5), framesOf(steps));

  const twinned = pair(mode, '03');
  const twinSteps = [
    pair(mode, '00'),
    pair(mode, '00'),
    [twinned[1]],
    twinned,
    pair(twin, '00'),
    twinned,
    [dt(twin, '01')],
    pair(twin, '01'),
    twinned,
  ];
  const another = emulate([...probe, [enable], ...setup, ...twinSteps]);
  await armAdvanced(another.session);
  await another.session.poll('mode');
  await another.session.apply('mode', 3);
  assert.equal(another.session.reading('twin'), undefined);
  await another.session.poll('twin');
  assert.equal(another.session.reading('twin').value, 0);
  await another.session.apply('twin', 1);
  assert.equal(another.session.reading('twin').value, 1);
  assert.deepEqual(another.sent.slice(5), framesOf(twinSteps));
});

test('leaving Split requires a fresh valid mode reply, even with a recognized cached value', async () => {
  const address = '01 00 02 00';
  const split = pair(address, '01');
  for (const [current, error] of [
    [pair(address, '7F'), /Read a recognized value/],
    [[rq(address), split[1].replace('7C F7', '00 F7')], /Read timeout: Keyboard mode/],
    [[rq(address)], /Read timeout: Keyboard mode/],
  ]) {
    const steps = [split, current];
    const { session, sent } = emulate([...probe, [enable], ...setup, ...steps]);
    await armAdvanced(session);
    await session.poll('mode');
    await assert.rejects(session.apply('mode', 0), error);
    assert.deepEqual(sent.slice(5), framesOf(steps));
    assert.equal(session.writesEnabled, true);
  }
});

test('layer writes with matching DT1 readback require post-write mode confirmation', async () => {
  const mode = '01 00 02 00';
  for (const [key, active, register, before, after, value, expected] of [
    ['secondTone', '02', '01 00 02 0D', '00 00 00', '00 00 01', 1, 'Dual'],
    ['twin', '03', '01 00 02 06', '00', '01', 1, 'Twin'],
  ]) {
    for (const [confirmation, observed] of [
      [pair(mode, '00'), 'Single'],
      [pair(mode, '7F'), 'unknown value 7F'],
      [[rq(mode)], 'Read timeout'],
    ]) {
      const size = key === 'twin' ? '01' : '03';
      const steps = [
        pair(mode, active),
        pair(register, before, size),
        pair(mode, active),
        [dt(register, after)],
        pair(register, after, size),
        confirmation,
      ];
      const { session, sent } = emulate([...probe, [enable], ...setup, ...steps, [readTone, piano2]]);
      await armAdvanced(session);
      await session.poll('mode');
      await session.poll(key);
      await assert.rejects(session.apply(key, value), (error) => {
        assert.match(error.message, /write sent.*register matched/i);
        assert.ok(error.message.includes(expected));
        assert.ok(error.message.includes(observed));
        return true;
      });
      assert.deepEqual(sent.slice(5), framesOf(steps));
      assert.equal(session.writesEnabled, false);
    }
  }
});

test('losing a port during layer-mode confirmation leaves a sent-but-unconfirmed diagnostic', async () => {
  const mode = '01 00 02 00',
    twin = '01 00 02 06';
  const steps = [
    ...probe,
    [enable],
    ...setup,
    pair(mode, '03'),
    pair(twin, '00'),
    pair(mode, '03'),
    [dt(twin, '01')],
    pair(twin, '01'),
    [rq(mode)],
  ];
  const { session, input, output, sent, log } = emulate(steps);
  const send = output.send.bind(output);
  output.send = (bytes) => {
    send(bytes);
    if (sent.length === steps.length) {
      input.state = 'disconnected';
      input.dispatchEvent(new Event('statechange'));
    }
  };
  await armAdvanced(session);
  await session.poll('mode');
  await session.poll('twin');
  await assert.rejects(session.apply('twin', 1), /Twin submode write sent.*mode was not confirmed/);
  assert.ok(log.some((line) => /Twin submode write sent.*mode was not confirmed/.test(line)));
  assert.deepEqual(sent, framesOf(steps));
  assert.equal(session.writesEnabled, false);
});

test('a poll that cannot reopen ports revokes only the relevant eligibility', async () => {
  const amb = pair('01 00 02 1A', '02');
  for (const key of ['ambience', 'setup', 'map']) {
    const { session, input, sent } = emulate([...probe, [enable], ...setup, amb]);
    await armAdvanced(session);
    await session.poll('ambience');
    const open = input.open;
    input.connection = 'closed';
    input.open = async () => {
      throw new Error('test port unavailable');
    };
    await assert.rejects(session.poll(key), /Could not open MIDI input/);
    input.open = open;
    assert.deepEqual(session.reading(key), { error: 'Could not open MIDI input: test port unavailable' });
    assert.equal(session.writesEnabled, true);
    assert.equal(session.compatibleSetup, key === 'ambience');
    assert.equal(session.experimentalEnabled, key === 'ambience');
    await assert.rejects(session.apply('ambience', 3), /Read a recognized value|Requires setup/);
    assert.deepEqual(sent.slice(5), [amb[0]]);
  }
});

test('downbeat polls decode Off and On and retain unknown bytes without writing', async () => {
  const address = '01 00 02 23';
  const reads = [pair(address, '00'), pair(address, '01'), pair(address, '02')];
  const { session, sent } = emulate([...probe, ...reads]);
  await pollWritePrerequisites(session);
  for (const [raw, value] of [
    ['00', 0],
    ['01', 1],
    ['02', undefined],
  ]) {
    await session.poll('downbeat');
    assert.deepEqual(session.reading('downbeat'), { raw, value });
  }
  assert.deepEqual(sent, framesOf([...probe, ...reads]));
});

test('experimental downbeat writes send only the selected accent byte and require a recognized read', async () => {
  const read = 'F0 41 10 00 00 00 28 11 01 00 02 23 00 00 00 01 59 F7';
  const off = 'F0 41 10 00 00 00 28 12 01 00 02 23 00 5A F7';
  const on = 'F0 41 10 00 00 00 28 12 01 00 02 23 01 59 F7';
  const steps = [
    ...probe,
    [enable],
    ...setup,
    [read, dt('01 00 02 23', '02')],
    [read, off],
    [on],
    [read, on],
    [off],
    [read, off],
  ];
  const { session, sent } = emulate(steps);
  await pollWritePrerequisites(session);
  await assert.rejects(session.apply('downbeat', 1), /locked/);
  await session.enableWrites();
  await assert.rejects(session.apply('downbeat', 1), /Requires setup/);
  await pollCompatibility(session);
  await assert.rejects(session.apply('downbeat', 1), /Experimental writes are off/);
  session.setExperimental(true);
  await session.poll('downbeat');
  assert.deepEqual(session.reading('downbeat'), { raw: '02', value: undefined });
  await assert.rejects(session.apply('downbeat', 1), /Read a recognized value/);
  await session.poll('downbeat');
  await assert.rejects(session.apply('downbeat', 2), /listed value/);
  assert.match(await session.apply('downbeat', 1), /Downbeat On verified/);
  assert.match(await session.apply('downbeat', 0), /Downbeat Off verified/);
  assert.deepEqual(sent, framesOf(steps));
});

test('downbeat mismatch locks writes; a fresh poll can still show the piano state', async () => {
  const address = '01 00 02 23';
  const steps = [
    ...probe,
    [enable],
    ...setup,
    pair(address, '00'),
    [dt(address, '01')],
    ...Array(6).fill(pair(address, '00')),
    pair(address, '01'),
  ];
  const { session, sent } = emulate(steps);
  await armAdvanced(session);
  await session.poll('downbeat');
  await assert.rejects(session.apply('downbeat', 1), /expected On, received Off/);
  assert.equal(session.writesEnabled, false);
  assert.deepEqual(session.reading('downbeat'), { raw: '00', value: 0 });
  await session.poll('downbeat');
  assert.deepEqual(session.reading('downbeat'), { raw: '01', value: 1 });
  assert.equal(session.writesEnabled, false);
  assert.deepEqual(sent, framesOf(steps));
});

const beatAddress = '01 00 02 1F';

test('all 13 Beat codes use the hardware-observed range without narrowing the Tempo codec', () => {
  assert.deepEqual(
    settings.beat.options.map(({ value, label }) => {
      const { min, max } = tempoRangeForBeat(value);
      return [label, min, max];
    }),
    [
      ['2/2', 10, 250],
      ['3/2', 10, 250],
      ['2/4', 10, 500],
      ['3/4', 10, 500],
      ['4/4', 10, 500],
      ['5/4', 10, 500],
      ['6/4', 10, 500],
      ['7/4', 10, 500],
      ['3/8', 20, 500],
      ['6/8', 10, 333],
      ['8/8', 20, 500],
      ['9/8', 10, 333],
      ['12/8', 10, 333],
    ],
  );
  assert.equal(tempoRangeForBeat(13), undefined);
  assert.equal(tempoRangeForBeat(undefined), undefined);
  assert.equal(settings.tempo.decode([3, 116]), 500);
  assert.equal(settings.tempo.decode([7, 103]), undefined);
});

for (const [beat, legal, illegal, bytes] of [
  ['00', 250, 251, '01 7A'],
  ['08', 20, 19, '00 14'],
]) {
  test(`preflights Beat ${beat} before allowing ${legal} BPM and rejects ${illegal} without locking`, async () => {
    const steps = [
      ...probe,
      [enable],
      pair(beatAddress, '04'),
      pair(beatAddress, beat),
      pair(beatAddress, beat),
      [dt('01 00 03 09', bytes)],
      [readTempo, dt('01 00 01 08', bytes)],
    ];
    const { session, sent } = emulate(steps);
    await pollWritePrerequisites(session);
    await session.enableWrites();
    await session.poll('beat');
    assert.match(await session.apply('tempo', illegal), /Tempo not sent: Beat requires/);
    assert.equal(session.writesEnabled, true);
    assert.equal(session.reading('tempo'), undefined);
    assert.equal(await session.apply('tempo', legal), `Tempo ${legal} BPM verified.`);
    assert.deepEqual(sent, framesOf(steps));
  });
}

test('an unavailable Beat preflight cannot use the cached Beat or bypass timeout quarantine', async () => {
  const steps = [...probe, [enable], pair(beatAddress, '04'), [rq(beatAddress)]];
  const { session, sent } = emulate(steps);
  await pollWritePrerequisites(session);
  await session.enableWrites();
  await session.poll('beat');
  assert.match(await session.apply('tempo', 144), /Tempo not sent: Read timeout: Beat/);
  assert.match(await session.apply('tempo', 144), /Tempo not sent: Beat: earlier reply outstanding/);
  assert.equal(session.writesEnabled, true);
  assert.deepEqual(sent, framesOf(steps));
});
for (const scenario of ['delayed success', 'persistent 999', 'unexpected raw', 'timeout', 'old epoch']) {
  test(`Tempo recovery from raw 999: ${scenario}`, async () => {
    const beat = pair(beatAddress, '0A');
    const invalid = [readTempo, dt('01 00 01 08', '07 67')];
    const verification = {
      'delayed success': [invalid, [readTempo, tempo144]],
      'persistent 999': Array(6).fill(invalid),
      'unexpected raw': [[readTempo, dt('01 00 01 08', '07 66')]],
      timeout: [invalid, [readTempo]],
      'old epoch': [invalid],
    }[scenario];
    const steps = [...probe, [enable], beat, invalid, beat, [set144], ...verification];
    const { session, sent } = emulate(steps);
    await pollWritePrerequisites(session);
    await session.enableWrites();
    await session.poll('beat');
    await session.poll('tempo');
    assert.equal(session.reading('tempo').value, undefined);
    if (scenario === 'old epoch') session.resetWriteBaselines();
    if (scenario === 'delayed success') {
      assert.equal(await session.apply('tempo', 144), 'Tempo 144 BPM verified.');
      assert.equal(session.writesEnabled, true);
    } else {
      await assert.rejects(session.apply('tempo', 144), scenario === 'timeout' ? /Read timeout/ : /Readback mismatch/);
      assert.equal(session.writesEnabled, false);
    }
    assert.deepEqual(sent, framesOf(steps));
  });
}

const beatObservations = [
  ['00', '2/2'],
  ['01', '3/2'],
  ['02', '2/4'],
  ['03', '3/4'],
  ['04', '4/4'],
  ['05', '5/4'],
  ['06', '6/4'],
  ['07', '7/4'],
  ['08', '3/8'],
  ['09', '6/8'],
  ['0A', '8/8'],
  ['0B', '9/8'],
  ['0C', '12/8'],
];

test('beat polling recognizes only the thirteen observed time signatures without writing', async () => {
  const readings = [...beatObservations, ['0D'], ['7F']];
  const steps = [...probe, ...readings.map(([raw]) => pair(beatAddress, raw))];
  const { session, sent } = emulate(steps);
  await pollWritePrerequisites(session);
  for (const [raw, label] of readings) {
    await session.poll('beat');
    const reading = session.reading('beat');
    assert.equal(reading.raw, raw);
    assert.equal(reading.value, label ? parseInt(raw, 16) : undefined);
    assert.equal(formatValue('beat', reading.value), label);
  }
  assert.deepEqual(sent, framesOf(steps));
});

test('experimental beat writes use the observed bytes only and never write downbeat', async () => {
  const steps = [
    ...probe,
    [enable],
    ...setup,
    pair(beatAddress, '0D'),
    pair(beatAddress, '02'),
    ...beatObservations.flatMap(([raw]) => [[dt(beatAddress, raw)], pair(beatAddress, raw)]),
  ];
  const { session, sent } = emulate(steps);
  await pollWritePrerequisites(session);
  await assert.rejects(session.apply('beat', 4), /locked/);
  await session.enableWrites();
  await assert.rejects(session.apply('beat', 4), /Requires setup/);
  await pollCompatibility(session);
  await assert.rejects(session.apply('beat', 4), /Experimental writes are off/);
  session.setExperimental(true);
  await session.poll('beat');
  await assert.rejects(session.apply('beat', 4), /recognized value/);
  await session.poll('beat');
  for (const value of [13, 127]) await assert.rejects(session.apply('beat', value), /listed value/);
  for (const [raw, label] of beatObservations) {
    assert.equal(await session.apply('beat', parseInt(raw, 16)), `Beat ${label} verified.`);
  }
  assert.deepEqual(sent, framesOf(steps));
  assert.ok(sent.includes('F0 41 10 00 00 00 28 12 01 00 02 1F 00 5E F7'));
  assert.ok(sent.includes('F0 41 10 00 00 00 28 12 01 00 02 1F 01 5D F7'));
  assert.ok(sent.includes('F0 41 10 00 00 00 28 12 01 00 02 1F 04 5A F7'));
});

test('beat mismatch does not retry and a fresh poll updates the display without enabling writes', async () => {
  const steps = [
    ...probe,
    [enable],
    ...setup,
    pair(beatAddress, '02'),
    [dt(beatAddress, '04')],
    pair(beatAddress, '03'),
    pair(beatAddress, '05'),
  ];
  const { session, sent } = emulate(steps);
  await armAdvanced(session);
  await session.poll('beat');
  await assert.rejects(session.apply('beat', 4), /expected 4\/4, received 3\/4/);
  assert.equal(session.writesEnabled, false);
  await session.poll('beat');
  assert.deepEqual(session.reading('beat'), { raw: '05', value: 5 });
  assert.equal(session.writesEnabled, false);
  assert.deepEqual(sent, framesOf(steps));
});

const dualMode = [modeRead, 'F0 41 10 00 00 00 28 12 01 00 02 00 02 7B F7'];
const dualFields = [
  ['octave2', '01 00 02 04', -2, 2, '3E', '42', '43', '+2 octaves'],
  ['balance', '01 00 02 05', -8, 8, '38', '48', '37', '+8 (toward layer 2)'],
];

test('the removed Dual layer 1 octave accepts no read or write requests', async () => {
  const steps = [...probe, [enable], ...setup, dualMode];
  const { session, sent } = emulate(steps);
  await armAdvanced(session);
  await session.poll('mode');
  await assert.rejects(session.poll('octave1'), /Unknown setting/);
  await assert.rejects(() => session.poll('octave1'), /Unknown setting/);
  await assert.rejects(session.apply('octave1', 1), /read-only/);
  assert.deepEqual(sent, framesOf(steps));
});

test('Dual octave 2 and balance write only their own register after fresh mode and target reads', async () => {
  const steps = [
    ...probe,
    [enable],
    ...setup,
    dualMode,
    ...dualFields.flatMap(([, address, , , low, high, unknown]) => [
      pair(address, unknown),
      pair(address, '40'),
      dualMode,
      pair(address, '40'),
      [dt(address, high)],
      pair(address, high),
      dualMode,
      dualMode,
      pair(address, high),
      [dt(address, low)],
      pair(address, low),
      dualMode,
    ]),
  ];
  const { session, sent } = emulate(steps);
  await armAdvanced(session);
  await session.poll('mode');
  for (const [key, , min, max, low, high, unknown, label] of dualFields) {
    await session.poll(key);
    assert.deepEqual(session.reading(key), { raw: unknown, value: undefined });
    await assert.rejects(session.apply(key, 0), /recognized value/);
    await session.poll(key);
    assert.deepEqual(session.reading(key), { raw: '40', value: 0 });
    for (const value of [min - 1, max + 1, 0.5]) await assert.rejects(session.apply(key, value), /whole number/);
    assert.equal(await session.apply(key, max), `${settings[key].label} ${label} verified.`);
    assert.deepEqual(session.reading(key), { raw: high, value: max });
    assert.match(await session.apply(key, min), /verified/);
    assert.deepEqual(session.reading(key), { raw: low, value: min });
  }
  assert.equal(formatValue('balance', 0), 'Center (0)');
  assert.equal(formatValue('balance', -1), '-1 (toward layer 1)');
  assert.deepEqual(sent, framesOf(steps));
});

test('Dual adjustment edits require the write gates, fresh Dual mode, and a fresh recognized value', async () => {
  for (const [key, address, , , , , unknown] of dualFields) {
    const center = pair(address, '40');
    const steps = [
      dualMode,
      center,
      ...probe,
      [enable],
      setup[0],
      pair('01 00 08 00', '02'),
      ...setup,
      dualMode,
      pair(address, unknown),
      center,
      splitMode,
    ];
    const { session, sent } = emulate(steps);
    await session.poll('mode');
    await session.poll(key);
    await assert.rejects(session.apply(key, 1), /locked/);
    await pollWritePrerequisites(session);
    await session.enableWrites();
    await pollCompatibility(session);
    await assert.rejects(session.apply(key, 1), /Requires setup family CF15C and map 01/);
    await pollCompatibility(session);
    await assert.rejects(session.apply(key, 1), /Experimental writes are off/);
    session.setExperimental(true);
    await assert.rejects(session.apply(key, 1), /recognized value/);
    assert.deepEqual(session.reading(key), { raw: unknown, value: undefined });
    await session.poll(key);
    await assert.rejects(session.apply(key, 1), /confirm Dual/);
    assert.equal(session.reading(key), undefined);
    assert.deepEqual(sent, framesOf(steps));
  }
});

test('a Dual edit cancelled during target preflight sends no write', async () => {
  const [key, address] = dualFields[0];
  const center = pair(address, '40');
  const steps = [...probe, [enable], ...setup, dualMode, center, dualMode, center];
  const { session, output, sent } = emulate(steps);
  await armAdvanced(session);
  await session.poll('mode');
  await session.poll(key);
  let eligible = true;
  const send = output.send.bind(output);
  output.send = (bytes) => {
    send(bytes);
    if (sent.length === steps.length) eligible = false;
  };
  assert.equal(await session.apply(key, 1, () => eligible), undefined);
  assert.deepEqual(sent, framesOf(steps));
});

test('Dual adjustment writes do not verify on byte mismatch or loss of Dual mode', async () => {
  for (const [key, address] of dualFields) {
    for (const [readback, confirmation, error] of [
      ['42', [], /Readback mismatch/],
      ['41', [singleMode], /write sent.*Dual mode was not confirmed.*Single/],
    ]) {
      const center = pair(address, '40');
      const steps = [
        ...probe,
        [enable],
        ...setup,
        dualMode,
        center,
        dualMode,
        center,
        [dt(address, '41')],
        pair(address, readback),
        ...confirmation,
      ];
      const { session, sent } = emulate(steps);
      await armAdvanced(session);
      await session.poll('mode');
      await session.poll(key);
      await assert.rejects(session.apply(key, 1), error);
      assert.equal(session.writesEnabled, false);
      assert.deepEqual(sent, framesOf(steps));
    }
  }
});
