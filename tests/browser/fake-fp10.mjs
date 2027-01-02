// Playwright serializes this function into the page before the app loads.
export function installFakeFP10({
  denyRequests = 0,
  setup = 'CF15C_0001_GL',
  map = 1,
  holdOpens = false,
  mainTone = [0, 0, 0],
  mode = 0,
  secondPair = false,
  tempo = 127,
  beat = 4,
  tempoAfterBeat = {},
  applyDelayByAddress = {},
} = {}) {
  const header = [0xf0, 0x41, 0x10, 0, 0, 0, 0x28];
  const modeAddress = '01000200';
  const beatAddress = '0100021F';
  const metronomeAddress = '0100010F';
  const hex = (bytes, separator = '') =>
    bytes
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join(separator)
      .toUpperCase();
  const checksum = (bytes) => (128 - (bytes.reduce((sum, byte) => sum + byte, 0) % 128)) % 128;
  const midiByte = (byte) => Number.isInteger(byte) && byte >= 0 && byte < 128;
  const errors = [];
  const traffic = [];
  const requests = [];
  let releaseOpens;
  const opens = holdOpens ? new Promise((resolve) => (releaseOpens = resolve)) : undefined;

  // Model only the registers the page polls and the writes the suite exercises.
  const registers = new Map([
    ['01000000', [[...new TextEncoder().encode(setup.padEnd(32))]]],
    ['01000800', [[map]]],
    [metronomeAddress, [[0]]],
    ['01000108', [[tempo >> 7, tempo & 0x7f]]],
    ['01000101', [[0x40]]],
    [modeAddress, [[mode]]],
    ['01000207', [mainTone]],
    ['01000213', [[33]]],
    ['01000218', [[2, 0]]],
    ['0100021A', [[2]]],
    ['0100021C', [[0x40]]],
    ['0100021D', [[3]]],
    [beatAddress, [[beat]]],
    ['01000221', [[5]]],
    ['01000223', [[1]]],
    ['01000201', [[60], 1]],
    ['01000202', [[0x40], 1]],
    ['01000203', [[0x40], 1]],
    ['0100020A', [[0, 0, 1], 1]],
    ['01000204', [[0x40], 2]],
    ['01000205', [[0x40], 2]],
    ['0100020D', [[1, 0, 0], 2]],
    ['01000206', [[0], 3]],
  ]);
  const armed = new Set();
  const pending = new Set();
  let refusedAddress;
  let nextMode;
  let nextBeatDelay = 0;

  function check(condition, message) {
    if (condition) return;
    errors.push(message);
    throw new Error(`Fake FP-10: ${message}`);
  }

  function setRegister(address, value) {
    const register = registers.get(address);
    check(register && value.length === register[0].length && value.every(midiByte), `invalid data for ${address}`);
    register[0] = [...value];
  }

  const access = Object.assign(new EventTarget(), { inputs: new Map(), outputs: new Map(), sysexEnabled: true });
  class Port extends EventTarget {
    state = 'connected';
    connection = 'closed';

    constructor(id, type, name, manufacturer = 'Roland') {
      super();
      Object.assign(this, { id, type, name, manufacturer });
    }

    announce() {
      this.dispatchEvent(new Event('statechange'));
      access.dispatchEvent(Object.assign(new Event('statechange'), { port: this }));
    }

    async open() {
      await opens;
      check(this.state === 'connected', `opened disconnected port ${this.id}`);
      if (this.connection !== 'open') {
        this.connection = 'open';
        this.announce();
      }
      return this;
    }

    async close() {
      this.connection = 'closed';
      return this;
    }
  }

  const input = new Port('fp10-in', 'input', 'FP-10 MIDI IN');
  const output = new Port('fp10-out', 'output', 'FP-10 MIDI OUT');
  const unmatched = new Port('monitor-in', 'input', 'Unpaired Monitor', 'Other');
  addPair(input, output);
  access.inputs.set(unmatched.id, unmatched);
  if (secondPair)
    addPair(new Port('other-in', 'input', 'Z FP-10 MIDI IN'), new Port('other-out', 'output', 'Z FP-10 MIDI OUT'));

  function addPair(input, output) {
    output.send = (data) => send(input, output, data);
    access.inputs.set(input.id, input);
    access.outputs.set(output.id, output);
  }

  function reply(input, bytes, delay = 0) {
    pending.add(input);
    const deliver = () => {
      pending.delete(input);
      if (input.state === 'connected') {
        input.dispatchEvent(Object.assign(new Event('midimessage'), { data: Uint8Array.from(bytes) }));
      }
    };
    if (delay) setTimeout(deliver, delay);
    else queueMicrotask(deliver);
  }

  function send(input, output, data) {
    const bytes = Array.from(data);
    const wire = hex(bytes, ' ');
    check(input.connection === 'open' && output.connection === 'open', `send on closed ports: ${wire}`);
    check(!pending.has(input), `send before the previous reply: ${wire}`);
    if (wire === 'F0 7E 10 06 01 F7') {
      traffic.push({ kind: 'identity', output: output.id, wire });
      reply(input, [0xf0, 0x7e, 0x10, 0x06, 0x02, 0x41, 0x19, 0x03, 0, 0, 0x10, 1, 0, 0, 0xf7]);
      return;
    }

    check(
      bytes.length >= 15 &&
        header.every((byte, i) => byte === bytes[i]) &&
        bytes.at(-1) === 0xf7 &&
        bytes.slice(1, -1).every(midiByte),
      `malformed SysEx: ${wire}`,
    );
    check(checksum(bytes.slice(8, -2)) === bytes.at(-2), `wrong checksum: ${wire}`);
    const address = hex(bytes.slice(8, 12));
    const payload = bytes.slice(12, -2);
    const activeMode = registers.get(modeAddress)[0][0];
    if (bytes[7] === 0x11) {
      if (address === modeAddress && nextMode !== undefined) {
        setRegister(modeAddress, [nextMode]);
        nextMode = undefined;
      }
      const register = registers.get(address);
      check(register && (register[1] === undefined || register[1] === activeMode), `unexpected read: ${wire}`);
      const value = register[0];
      check(
        payload.length === 4 && payload.slice(0, 3).every((byte) => byte === 0) && payload[3] === value.length,
        `wrong read size: ${wire}`,
      );
      traffic.push({ kind: 'read', output: output.id, address, wire, at: performance.now() });
      const body = [...bytes.slice(8, 12), ...value];
      const delay = address === beatAddress ? nextBeatDelay : 0;
      if (address === beatAddress) nextBeatDelay = 0;
      reply(input, [...header, 0x12, ...body, checksum(body), 0xf7], delay);
      return;
    }

    check(bytes[7] === 0x12, `unexpected command: ${wire}`);
    traffic.push({ kind: 'write', output: output.id, address, wire, at: performance.now() });
    if (address === '01000306') {
      check(payload.length === 1 && payload[0] === 1, `invalid remote enable: ${wire}`);
      armed.add(output);
      return;
    }
    check(armed.has(output), `setting write before remote enable: ${wire}`);
    let target;
    let nextValue = payload;
    if (address === '01000509') {
      check(payload.length === 1 && payload[0] === 0, `invalid metronome toggle: ${wire}`);
      target = metronomeAddress;
      const current = registers.get(target)[0][0];
      check(current === 0 || current === 1, `toggle sent without a valid metronome state: ${wire}`);
      nextValue = [1 - current];
    } else if (address === '01000309') {
      const bpm = payload[0] * 128 + payload[1];
      check(payload.length === 2 && bpm >= 10 && bpm <= 500, `invalid tempo: ${wire}`);
      target = '01000108';
    } else if (address === '01000307') {
      check(payload.length === 1 && payload[0] >= 0x3a && payload[0] <= 0x45, `invalid transpose: ${wire}`);
      target = '01000101';
    } else if (address === '01000213') {
      check(payload.length === 1 && payload[0] <= 100, `invalid volume: ${wire}`);
      target = address;
    } else if (address === '01000221') {
      check(payload.length === 1 && payload[0] >= 1 && payload[0] <= 10, `invalid metronome volume: ${wire}`);
      target = address;
    } else if (address === '01000218') {
      const tuning = payload[0] * 128 + payload[1];
      check(payload.length === 2 && tuning >= 9 && tuning <= 518, `invalid tuning: ${wire}`);
      target = address;
    } else if (address === '0100021F') {
      check(payload.length === 1 && payload[0] <= 0x0c, `invalid beat: ${wire}`);
      target = address;
    } else if (address === '01000223') {
      check(payload.length === 1 && [0, 1].includes(payload[0]), `invalid downbeat: ${wire}`);
      target = address;
    } else if (address === '0100021C') {
      check(payload.length === 1 && payload[0] >= 54 && payload[0] <= 74, `invalid brilliance: ${wire}`);
      target = address;
    } else if (address === '01000207') {
      check(activeMode === 0 && ['000000', '000001'].includes(hex(payload)), `unexpected main tone: ${wire}`);
      target = address;
    } else if (address === '0100020D') {
      check(activeMode === 2 && hex(payload) === '020000', `unexpected second tone: ${wire}`);
      target = address;
    } else if (address === '0100020A') {
      check(activeMode === 1 && hex(payload) === '020003', `unexpected lower tone: ${wire}`);
      target = address;
    } else if (address === modeAddress) {
      check(payload.length === 1 && payload[0] <= 3, `invalid mode: ${wire}`);
      target = address;
    } else if (address === '01000201') {
      check(
        activeMode === 1 && payload.length === 1 && payload[0] >= 35 && payload[0] <= 95,
        `invalid split point: ${wire}`,
      );
      target = address;
    } else {
      check(false, `unexpected write: ${wire}`);
    }
    if (refusedAddress === address) {
      refusedAddress = undefined;
      return;
    }
    const apply = () => {
      setRegister(target, nextValue);
      const resultingTempo = address === beatAddress ? tempoAfterBeat[payload[0]] : undefined;
      if (resultingTempo !== undefined) setRegister('01000108', [resultingTempo >> 7, resultingTempo & 0x7f]);
    };
    const applyDelay = applyDelayByAddress[address];
    if (applyDelay) {
      setTimeout(() => {
        if (output.state === 'connected') apply();
      }, applyDelay);
    } else {
      apply();
    }
  }

  Object.defineProperty(navigator, 'requestMIDIAccess', {
    configurable: true,
    async value(options) {
      requests.push(options?.sysex === true);
      check(options?.sysex === true, 'Web MIDI requested without SysEx');
      if (requests.length <= denyRequests) throw new DOMException('Denied by the test fixture', 'NotAllowedError');
      return access;
    },
  });

  window.fakeFP10 = {
    snapshot: () => structuredClone({ requests, traffic, errors }),
    setVolume: (value) => setRegister('01000213', [value]),
    setMetronomeVolume: (value) => setRegister('01000221', [value]),
    setMetronome: (on) => setRegister(metronomeAddress, [Number(on)]),
    setTempo: (value) => setRegister('01000108', [value >> 7, value & 0x7f]),
    setBeat: (value) => setRegister(beatAddress, [value]),
    delayNextBeatReply: (delay) => {
      nextBeatDelay = delay;
    },
    setSecondTone: (value) => setRegister('0100020D', value),
    setTranspose: (value) => setRegister('01000101', [0x40 + value]),
    setTuning: (hz) => {
      const wire = hz * 10 - 4144;
      check(Number.isInteger(wire) && wire >= 9 && wire <= 518, `invalid tuning readback: ${hz}`);
      setRegister('01000218', [wire >> 7, wire & 0x7f]);
    },
    // Change the piano's mode just as the poll observes it, not between unrelated reads.
    setModeOnNextRead: (value) => {
      nextMode = value;
    },
    refuseNextWrite: (address) => {
      refusedAddress = address;
    },
    releaseOpens: () => releaseOpens(),
    reconnect() {
      for (const [ports, port] of [
        [access.inputs, input],
        [access.outputs, output],
      ]) {
        ports.set(port.id, port);
        port.state = 'connected';
        port.announce();
      }
    },
    disconnect() {
      armed.delete(output);
      for (const [ports, port] of [
        [access.inputs, input],
        [access.outputs, output],
      ]) {
        ports.delete(port.id);
        port.state = 'disconnected';
        port.connection = 'closed';
        port.announce();
      }
    },
  };
}
