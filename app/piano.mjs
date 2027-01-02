import { settings, formatValue, tempoInRange, tempoRangeForBeat } from './settings.mjs';

const header = [0xf0, 0x41, 0x10, 0x00, 0x00, 0x00, 0x28];
class UnavailableReading extends Error {}

export const tempoBeatChangedMessage = 'Tempo not sent: Beat changed. Try again.';
const tempoRecoveryRaw = '07 67'; // FP-10 hardware-observed unavailable Tempo (999), not a BPM.

const rq1 = 0x11;
const dt1 = 0x12;

const remoteEnable = [1, 0, 3, 6];
// Give early echoes 5 ms to pass before listening. A later same-address echo can still match.
const firstVerificationDelay = 5;
// Back off between reads to give slow operations like Transpose time to apply.
const verificationBackoff = [25, 50, 100, 200, 400];
const modeReadings = new Set(['tone', ...Object.keys(settings).filter((key) => settings[key].needsMode !== undefined)]);
// Replies follow the input stream, even if a different output is selected later.
const streams = new WeakMap();

const advancedWriteBlock = {
  incompatible: 'Requires setup family CF15C and map 01.',
  experimentalOff: 'Experimental writes are off.',
  unrecognized: 'Read a recognized value for this setting first.',
};

function lateReplyBlock(key, possibleEcho) {
  const hint = possibleEcho
    ? 'Reconnect the piano to clear possible write echoes.'
    : 'Waiting for the late reply. Reconnect the piano if it does not arrive.';
  return `${settings[key].label}: earlier reply outstanding. ${hint}`;
}

export const modeWriteBlocksWhenArmed = [
  ...Object.values(advancedWriteBlock),
  lateReplyBlock('mode', true),
  lateReplyBlock('mode', false),
];

export function hex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}

const checksum = (bytes) => -bytes.reduce((sum, byte) => sum + byte, 0) & 0x7f;
const startsWith = (bytes, prefix) => prefix.every((byte, i) => byte === bytes[i]);
const sevenBit = (bytes) => bytes.every((byte) => byte < 0x80);

function packet(command, address, data) {
  const body = [...address, ...data];
  return [...header, command, ...body, checksum(body), 0xf7];
}

function vendorReply(bytes, { address, size }) {
  const prefix = [...header, dt1, ...address];
  if (
    bytes.length !== prefix.length + size + 2 ||
    !startsWith(bytes, prefix) ||
    bytes.at(-1) !== 0xf7 ||
    !sevenBit(bytes.slice(1, -1)) ||
    bytes.at(-2) !== checksum(bytes.slice(8, -2))
  )
    return null;
  return bytes.slice(prefix.length, -2);
}

export class PianoSession {
  #input;
  #output;
  #log;
  #onDrain;
  #timeout;
  #pollTimeout;
  #openTimeout;
  #settle;
  #lifetime = new AbortController();
  #opening = new Map();
  #busy = false;
  #verified = false;
  #probeReads = new Set();
  #armed = false;
  #experimental = false;
  #readings = new Map();
  #writeBaselines = new WeakSet();
  #stream;
  #listeningForLate = false;

  constructor(
    input,
    output,
    log,
    { timeout = 1500, pollTimeout = 350, openTimeout = 3000, settle = firstVerificationDelay, onDrain } = {},
  ) {
    this.#input = input;
    this.#output = output;
    this.#log = log;
    this.#onDrain = onDrain;
    if (!streams.has(input)) streams.set(input, { late: new Map(), echoes: new Set() });
    this.#stream = streams.get(input);
    this.#timeout = timeout;
    this.#pollTimeout = pollTimeout;
    this.#openTimeout = openTimeout;
    this.#settle = settle;
    for (const port of [input, output]) {
      port.addEventListener?.(
        'statechange',
        () => {
          if (port.state !== 'connected') {
            if (port === input) {
              this.#stream.late.clear();
              this.#stream.echoes.clear();
            }
            this.invalidate();
          }
        },
        { signal: this.#lifetime.signal },
      );
    }
  }

  get canEnable() {
    return this.#connected && this.#verified && !this.#armed;
  }
  get writesEnabled() {
    return this.#connected && this.#armed;
  }

  get #connected() {
    return !this.#lifetime.signal.aborted && this.#input.state === 'connected' && this.#output.state === 'connected';
  }

  resetWriteBaselines() {
    // Cached readings can still be displayed after a pause, but cannot justify a recheck.
    this.#writeBaselines = new WeakSet();
  }

  #revokeVerification() {
    this.#verified = this.#armed = this.#experimental = false;
    this.#probeReads.clear();
    this.resetWriteBaselines();
  }

  invalidate() {
    this.#revokeVerification();
    this.#readings.clear();
    this.#lifetime.abort(new Error('MIDI ports changed or disconnected. Select both ports and probe again.'));
  }

  reading(key) {
    return this.#readings.get(key);
  }

  get fp10Setup() {
    return this.#connected && /^CF15C(?:_[A-Z0-9]+)*$/.test(this.reading('setup')?.value);
  }

  get compatibleSetup() {
    return this.fp10Setup && this.reading('map')?.value === 1;
  }

  get experimentalEnabled() {
    return this.writesEnabled && this.compatibleSetup && this.#experimental;
  }

  setExperimental(enabled) {
    if (enabled && (!this.writesEnabled || !this.compatibleSetup)) {
      throw new Error('Enable normal writes and check the FP-10 setup and map first.');
    }
    this.#experimental = Boolean(enabled);
  }

  #requiredMode(key) {
    if (key === 'tone' && this.reading('mode')?.value === 1) return 1;
    return settings[key].needsMode;
  }

  writeBlock(key) {
    if (!Object.hasOwn(settings, key) || !settings[key].write) return 'Read-only';
    const spec = settings[key];
    if (!this.writesEnabled) return 'Remote writes are locked. Enable them first.';
    const needsMode = this.#requiredMode(key);
    const late =
      this.#lateBlock(key) ?? (key === 'tone' || needsMode !== undefined ? this.#lateBlock('mode') : undefined);
    if (late) return late;
    if (key === 'tone' && this.reading('mode')?.value === undefined) return 'Read and confirm Keyboard mode first.';
    if (spec.group === 'standard' && needsMode === undefined) {
      if (key === 'tone' && !this.reading('tone')?.raw) return 'Read the main tone in the current mode first.';
      return;
    }
    if (!this.compatibleSetup) return advancedWriteBlock.incompatible;
    if (!this.experimentalEnabled) return advancedWriteBlock.experimentalOff;
    if (needsMode !== undefined && this.reading('mode')?.value !== needsMode) {
      return `Read and confirm ${formatValue('mode', needsMode)} mode first.`;
    }
    const current = this.reading(key)?.value;
    if (!spec.encode(current)) return advancedWriteBlock.unrecognized;
  }

  #assertConnected() {
    if (!this.#connected) this.invalidate();
    this.#lifetime.signal.throwIfAborted();
  }

  #portStatus() {
    return `input ${this.#input.state}/${this.#input.connection}, output ${this.#output.state}/${this.#output.connection}`;
  }

  #assertOpen(action) {
    this.#assertConnected();
    if (this.#input.connection !== 'open' || this.#output.connection !== 'open') {
      throw new Error(`${action}: MIDI ports not open (${this.#portStatus()}).`);
    }
  }

  #openPort(port, direction) {
    let opening = this.#opening.get(port);
    if (!opening) {
      opening = (async () => {
        try {
          await port.open();
        } catch (error) {
          this.#assertConnected();
          throw new Error(`Could not open MIDI ${direction}: ${error.message}`);
        }
      })().finally(() => this.#opening.delete(port));
      this.#opening.set(port, opening);
    }
    return opening;
  }

  async #openPorts(action) {
    const ports = [
      [this.#input, 'input'],
      [this.#output, 'output'],
    ].filter(([port]) => port.connection !== 'open');
    if (!ports.length) return;
    this.#log(`${action}: waiting for MIDI ports (${this.#portStatus()}).`);
    const signal = this.#lifetime.signal;
    let timer;
    let onAbort;
    const interrupted = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(
        () => reject(new Error(`Port open timeout: ${action} (${this.#portStatus()}). No MIDI message sent.`)),
        this.#openTimeout,
      );
    });
    // Web MIDI cannot cancel open(). End this action's wait without starting another native open.
    try {
      const opening = ports.map(([port, direction]) => this.#openPort(port, direction));
      await Promise.race([Promise.all(opening), interrupted]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }

  async #run(action, operation, { writes = false } = {}) {
    if (this.#busy) throw new Error('A MIDI operation is in progress.');
    this.#assertConnected();
    if (writes && !this.writesEnabled) throw new Error('Remote writes are locked.');
    this.#busy = true;
    try {
      await this.#openPorts(action);
      this.#assertOpen(action);
      return await operation();
    } catch (error) {
      if (writes) this.#revokeVerification();
      throw error;
    } finally {
      this.#busy = false;
    }
  }

  #send(bytes, quiet = false) {
    this.#assertOpen('Output send');
    try {
      this.#output.send(bytes);
    } catch (error) {
      this.#assertConnected();
      throw new Error(`Output send failed: ${error.message}`);
    }
    if (!quiet) this.#log(`TX Output sent: ${hex(bytes)}`);
  }

  #lateBlock(key) {
    if (!this.#stream.late.has(key)) return;
    return lateReplyBlock(key, this.#stream.echoes.has(key));
  }

  #listenForLate() {
    if (this.#listeningForLate) return;
    this.#listeningForLate = true;
    this.#input.addEventListener(
      'midimessage',
      ({ data }) => {
        for (const [key, spec] of this.#stream.late) {
          // If this address was written directly, an incoming DT1 could be a write
          // echo instead of the abandoned RQ1 reply. Do not unlock on that evidence.
          if (this.#stream.echoes.has(key) || !vendorReply(data, spec)) continue;
          this.#stream.late.delete(key);
          this.#log(`${spec.label}: late reply discarded. A fresh read can now run.`, 'warn');
          this.#onDrain?.(key);
        }
      },
      { signal: this.#lifetime.signal },
    );
  }

  #request(label, bytes, match, quiet = false, key) {
    this.#assertOpen(label);
    if (key) {
      this.#listenForLate();
      const blocked = this.#lateBlock(key);
      if (blocked) throw new UnavailableReading(blocked);
    }
    const signal = this.#lifetime.signal;
    return new Promise((resolve, reject) => {
      const finish = (error, value) => {
        clearTimeout(timer);
        this.#input.removeEventListener('midimessage', onMessage);
        signal.removeEventListener('abort', onAbort);
        if (error) reject(error);
        else resolve(value);
      };
      let sent = false;
      const abandon = (error) => {
        if (sent && key && this.#input.state === 'connected') {
          this.#stream.late.set(key, settings[key]);
        }
        finish(error);
      };
      const onAbort = () => abandon(signal.reason);
      const onMessage = ({ data }) => {
        if (data[0] !== 0xf0) return;
        const value = match(data);
        if (value == null) {
          if (!quiet)
            this.#log(
              `RX Ignored while waiting for ${label}: ${hex(data.subarray(0, 32))}${data.length > 32 ? ' …' : ''}`,
            );
          return;
        }
        if (!quiet) this.#log(`RX Reply received: ${hex(data)}`);
        finish(null, value);
      };
      const timer = setTimeout(
        () => abandon(new UnavailableReading(`Read timeout: ${label} did not return a matching reply.`)),
        quiet ? this.#pollTimeout : this.#timeout,
      );
      this.#input.addEventListener('midimessage', onMessage);
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        sent = true;
        this.#send(bytes, quiet);
      } catch (error) {
        finish(error);
      }
    });
  }

  #storeReading(key, result, previousMode) {
    if (key === 'mode' && (result.value === undefined || result.value !== previousMode)) {
      for (const setting of modeReadings) this.#readings.delete(setting);
    }
    const previous = this.reading(key);
    if (key === 'beat' && previous && previous.value !== result.value) this.#readings.delete('tempo');
    this.#readings.set(key, Object.freeze(result));
  }

  async #readSetting(
    key,
    previousMode = this.reading('mode')?.value,
    quiet = false,
    { accept = () => true, authoritative = true } = {},
  ) {
    const spec = settings[key];
    const previousRaw = this.reading(key)?.raw;
    const baselines = this.#writeBaselines;
    try {
      const bytes = await this.#request(
        spec.label,
        packet(rq1, spec.address, [0, 0, 0, spec.size]),
        (data) => vendorReply(data, spec),
        quiet,
        key,
      );
      this.#assertConnected();
      if (!accept()) return;
      const result = { raw: hex(bytes), value: spec.decode?.(bytes) };
      this.#storeReading(key, result, previousMode);
      // A fresh addressed 999 can justify waiting, not verification or startup arming.
      const tempoRecovery =
        key === 'tempo' &&
        result.raw === tempoRecoveryRaw &&
        this.writesEnabled &&
        tempoRangeForBeat(this.reading('beat')?.value);
      if (authoritative && (result.value !== undefined || tempoRecovery)) baselines.add(result);
      // Record the initial read and changes without logging every polling round.
      if (result.raw !== previousRaw) {
        const value = formatValue(key, result.value) ?? 'Unknown';
        this.#log(`${spec.label}: ${value} (raw ${result.raw}).`);
      }
      return this.reading(key);
    } catch (error) {
      if (this.#connected && accept()) this.#storeReading(key, { error: error.message }, previousMode);
      throw error;
    }
  }

  // A live probe is two independent serialized reads. Optional reads and pacing
  // never delay eligibility once both standard replies are recognized.
  async poll(key, maySend = () => true) {
    const spec = Object.hasOwn(settings, key) && settings[key];
    if (!spec) throw new Error('Unknown setting.');
    const core = key === 'metronome' || key === 'tempo';
    try {
      const reading = await this.#run(spec.label, () => {
        if (maySend()) return this.#readSetting(key, undefined, true);
      });
      if (!reading) return;
      if (core && reading.value !== undefined) this.#probeReads.add(key);
      else if (core) this.#probeReads.delete(key);
    } catch (error) {
      if (core) this.#probeReads.delete(key);
      // Requests record failures themselves; opening the ports can fail before a request.
      if (this.#connected && !this.#busy) this.#storeReading(key, { error: error.message });
      throw error;
    } finally {
      if (core) this.#verified = this.#connected && this.#probeReads.size === 2;
      if ((key === 'setup' || key === 'map') && !this.compatibleSetup) this.#experimental = false;
    }
  }

  enableWrites(maySend = () => true) {
    return this.#run('Remote enable', () => {
      if (!this.canEnable)
        throw new Error('Wait for the vendor probe (valid metronome and tempo reads) before enabling remote writes.');
      if (!maySend()) return;
      this.#send(packet(dt1, remoteEnable, [1]));
      this.#assertConnected();
      this.#armed = true;
      return 'Remote-enable packet sent. Check each change by readback.';
    });
  }

  #waitForVerification(delay) {
    this.#assertConnected();
    const signal = this.#lifetime.signal;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, delay);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async #verifyWrite(key, bytes, value, { settingLabel, previous, baseline, current }) {
    const spec = settings[key];
    const expected = hex(bytes);
    if (startsWith(spec.write, spec.address)) this.#stream.echoes.add(key);
    if (key === 'mode') {
      for (const setting of modeReadings) this.#readings.delete(setting);
    }
    let actual;
    try {
      await this.#waitForVerification(this.#settle);
      // Drain the first verification of a sent write even after Pause, as before.
      actual = await this.#readSetting(key, undefined, false, { authoritative: false });
      for (const delay of verificationBackoff) {
        if (actual.raw === expected || actual.raw !== baseline || !current()) break;
        this.#log(`${settingLabel} still reads as the previous value. Checking again in ${delay} ms.`);
        await this.#waitForVerification(delay);
        if (!current()) break;
        const reply = await this.#readSetting(key, undefined, false, { accept: current, authoritative: false });
        if (!reply) break;
        actual = reply;
      }
    } catch (error) {
      if (this.#connected && this.reading(key) === previous) this.#storeReading(key, { error: error.message });
      throw error;
    }
    if (actual.raw !== expected) {
      throw new Error(
        `Readback mismatch: ${settingLabel} expected ${formatValue(key, value)}, received ${formatValue(key, actual.value) ?? actual.raw}.`,
      );
    }
    return actual;
  }

  async #confirmActiveMode(needsMode, label, current) {
    if (needsMode !== undefined) {
      const expected = formatValue('mode', needsMode);
      const prefix = `${label} write sent and register matched, but ${expected} mode was not confirmed.`;
      let mode;
      try {
        mode = await this.#readSetting('mode', undefined, false, { authoritative: current() });
      } catch (error) {
        throw new Error(`${prefix} ${error.message}`, { cause: error });
      }
      if (mode.value !== needsMode) {
        throw new Error(`${prefix} Piano reported ${formatValue('mode', mode.value) ?? `unknown value ${mode.raw}`}.`);
      }
    }
  }

  async apply(
    key,
    value,
    maySend = () => true,
    { current = () => true, sentFailure = (error) => this.#log(error.message, 'error') } = {},
  ) {
    const spec = Object.hasOwn(settings, key) && settings[key];
    if (!spec?.write) throw new Error('This setting is read-only.');
    const bytes = spec.encode(value);
    if (!bytes) {
      throw new Error(
        spec.options
          ? `Choose a listed value for ${spec.label}.`
          : `${spec.label} must be ${spec.step === 1 ? 'a whole number' : 'in 0.1 Hz steps'} from ${spec.min} to ${spec.max}.`,
      );
    }
    const needsMode = this.#requiredMode(key);
    const previousMode = this.reading('mode')?.value;
    const settingLabel = key === 'tone' && needsMode === 1 ? spec.splitLabel : spec.label;
    const initialBlock = this.writeBlock(key);
    if (initialBlock) throw new Error(initialBlock);
    return this.#run(
      `Set ${spec.label}`,
      async () => {
        if (!maySend()) return;
        const blocked = this.writeBlock(key);
        if (blocked) throw new Error(blocked);
        if (key === 'mode' || key === 'tone' || needsMode !== undefined) {
          const mode = await this.#readSetting('mode');
          // The shared tone register changes meaning when the piano enters Split.
          if (key === 'tone' && mode.value !== previousMode) {
            throw new Error('Keyboard mode changed or could not be confirmed. No tone write sent.');
          }
          const reason = this.writeBlock(key);
          if (reason) throw new Error(reason);
        }
        if (needsMode === 1 || spec.readBeforeWrite) {
          if (!maySend()) return;
          // The player may have left and re-entered this mode since the last field read.
          await this.#readSetting(key);
          const reason = this.writeBlock(key);
          if (reason) throw new Error(reason);
        }
        if (key === 'tempo') {
          const confirmedBeat = this.reading('beat')?.value;
          let beat;
          try {
            beat = await this.#readSetting('beat', undefined, false, { accept: current });
          } catch (error) {
            if (!(error instanceof UnavailableReading)) throw error;
            return `Tempo not sent: ${error.message}`;
          }
          if (!current()) return;
          const range = tempoRangeForBeat(beat?.value);
          if (!range) return 'Tempo not sent: Beat is unrecognized.';
          if (!tempoInRange(value, range)) return `Tempo not sent: Beat requires ${range.min}–${range.max} BPM.`;
          // A changed Beat invalidates Tempo's previous readback and thus its retry baseline.
          if (confirmedBeat !== undefined && beat.value !== confirmedBeat) return tempoBeatChangedMessage;
        }
        const label = formatValue(key, value);
        if (spec.toggle) {
          const { value: current, raw } = await this.#readSetting(key);
          if (current === undefined) throw new Error(`Unrecognized metronome state (${raw}). No toggle sent.`);
          if (current === value) return `Metronome already ${label.toLowerCase()}. No write sent.`;
        }
        if (!maySend()) return;
        const previous = this.reading(key);
        const baseline = this.#writeBaselines.has(previous) ? previous.raw : undefined;
        let sent = false;
        try {
          this.#send(packet(dt1, spec.write, spec.toggle ? [0] : bytes));
          sent = true;
          if (key === 'beat') this.#readings.delete('tempo');
          const verified = await this.#verifyWrite(key, bytes, value, { settingLabel, previous, baseline, current });
          await this.#confirmActiveMode(key === 'tone' ? previousMode : needsMode, settingLabel, current);
          if (current() && this.reading(key) === verified) this.#writeBaselines.add(verified);
        } catch (error) {
          this.#revokeVerification();
          // Verification continues after Pause, unlike the lane's current edit.
          if (sent) sentFailure(error);
          throw error;
        }
        const verified =
          key === 'tone' && needsMode === undefined
            ? label
            : `${settingLabel} ${spec.toggle ? label.toLowerCase() : label}`;
        return `${verified} verified.`;
      },
      { writes: spec.group === 'standard' && key !== 'tone' },
    );
  }
}
