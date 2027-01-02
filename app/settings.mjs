// FP-10 vendor SysEx values, not bank/program numbers. See the sources in the README.
export const tones = [
  ['Grand Piano 1', [0, 0, 0]],
  ['Grand Piano 2', [0, 0, 1]],
  ['Grand Piano 3', [0, 0, 2]],
  ['Grand Piano 4', [0, 0, 3]],
  ['E. Piano 1', [1, 0, 0]],
  ['E. Piano 2', [1, 0, 1]],
  ['Harpsichord 1', [0, 0, 5]],
  ['Harpsichord 2', [0, 0, 6]],
  ['Vibraphone', [1, 0, 4]],
  ['Jazz Organ 1', [2, 0, 3]],
  ['Church Organ 1', [2, 0, 5]],
  ['Strings 1', [2, 0, 0]],
  ['Strings 2', [2, 0, 1]],
  ['Synth Pad', [2, 0, 12]],
  ['Jazz Scat', [2, 0, 9]],
  // Append new entries so the existing selector values stay stable.
  ['Ragtime Piano', [0, 0, 4]],
  ['E. Piano 3', [1, 0, 2]],
  ['Clav', [1, 0, 3]],
  ['Celesta', [1, 0, 5]],
  ['Synth Bell', [1, 0, 6]],
  ['Harp', [2, 0, 2]],
  ['Jazz Organ 2', [2, 0, 4]],
  ['Church Organ 2', [2, 0, 6]],
  ['Accordion', [2, 0, 7]],
  ['Choir 1', [2, 0, 8]],
  ['Choir 2', [2, 0, 10]],
  ['Choir 3', [2, 0, 11]],
  ['Nylon String Guitar', [2, 0, 13]],
  ['Steel String Guitar', [2, 0, 14]],
  ['Decay Strings', [2, 0, 15]],
  ['Decay Choir', [2, 0, 16]],
  ['Decay Choir Pad', [2, 0, 17]],
  ['Acoustic Bass', [2, 0, 18]],
  ['Acoustic Bass + Cymbal', [2, 0, 19]],
  ['Fingered Bass', [2, 0, 20]],
  ['Thum Voice', [2, 0, 21]],
];

const addr = (bank, offset) => [1, 0, bank, offset];
const panel = (offset) => addr(2, offset);
const choices = (labels) => labels.map((label, value) => ({ value, label }));
const pair = (value) => [value >> 7, value & 0x7f];
const word = ([high, low]) => 128 * high + low;
const bounded = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

function number(min, max, { shift = 0, size = 1, scale = 1, unit } = {}) {
  const step = 1 / scale;
  return {
    min,
    max,
    step,
    unit,
    size,
    decode(bytes) {
      const value = ((size === 2 ? word(bytes) : bytes[0]) - shift) / scale;
      if (value >= min && value <= max) return value;
    },
    encode(value) {
      const scaled = Math.round(value * scale);
      if (typeof value !== 'number' || scaled / scale !== value || value < min || value > max) return;
      const wire = scaled + shift;
      return size === 2 ? pair(wire) : [wire];
    },
  };
}

function select(options) {
  return {
    options,
    size: 1,
    decode: ([value]) => (options.some((option) => option.value === value) ? value : undefined),
    encode: (value) => (options.some((option) => option.value === value) ? [value] : undefined),
  };
}

const toneOptions = choices(tones.map(([name]) => name));
const toneCode = ({ value }) => word(tones[value][1].slice(1));
const tone = {
  options: toneOptions,
  optionGroups: ['Piano', 'E. Piano', 'Other'].map((label, bank) => ({
    label,
    options: toneOptions.filter(({ value }) => tones[value][1][0] === bank).sort((a, b) => toneCode(a) - toneCode(b)),
  })),
  size: 3,
  decode(bytes) {
    const index = tones.findIndex(([, triple]) => triple.every((byte, i) => byte === bytes[i]));
    if (index >= 0) return index;
  },
  encode: (index) => (bounded(index, 0, tones.length - 1) ? tones[index][1] : undefined),
};

function setting(group, label, address, codec, extra = {}) {
  return { group, label, address, ...codec, write: address, ...extra };
}
const octaveShift = {
  ...number(-2, 2, { shift: 0x40, unit: 'octaves' }),
  format: (value) => `${value > 0 ? '+' : ''}${value} ${Math.abs(value) === 1 ? 'octave' : 'octaves'}`,
};

const splitPoint = number(35, 95);
export const noteName = (note) =>
  `${['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][note % 12]}${Math.floor(note / 12) - 1}`;

// Hardware-observed Tempo bounds in Beat code order.
const beats = [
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
];
const tempoRanges = beats.map(([, min, max]) => Object.freeze({ min, max }));
export const tempoRangeForBeat = (beat) => (Number.isInteger(beat) ? tempoRanges[beat] : undefined);
export const tempoInRange = (value, range) =>
  Boolean(range && Number.isInteger(value) && value >= range.min && value <= range.max);

export const settings = {
  tone: setting('standard', 'Main tone', panel(7), tone, { splitLabel: 'Split upper tone' }),
  volume: setting('standard', 'Master volume', panel(0x13), number(0, 100)),
  metronome: setting('standard', 'Metronome', addr(1, 0x0f), select(choices(['Off', 'On'])), {
    write: addr(5, 9),
    toggle: true,
    switchControl: true,
  }),
  tempo: setting('standard', 'Tempo', addr(1, 8), number(10, 500, { size: 2, unit: 'BPM' }), { write: addr(3, 9) }),
  metVolume: setting('advanced', 'Metronome volume', panel(0x21), number(1, 10)),
  ambience: setting('advanced', 'Ambience', panel(0x1a), number(0, 10)),
  brilliance: setting('advanced', 'Brilliance', panel(0x1c), number(-10, 10, { shift: 0x40 })),
  touch: setting(
    'advanced',
    'Key Touch',
    panel(0x1d),
    select(choices(['Fixed', 'Super Light', 'Light', 'Medium', 'Heavy', 'Super Heavy'])),
  ),
  transpose: setting('advanced', 'Keyboard transpose', addr(1, 1), number(-6, 5, { shift: 0x40, unit: 'semitones' }), {
    write: addr(3, 7),
  }),
  tuning: setting(
    'advanced',
    'Master tuning',
    panel(0x18),
    number(415.3, 466.2, { shift: -4144, scale: 10, size: 2, unit: 'Hz' }),
  ),
  mode: setting(
    'keyboard',
    'Keyboard mode',
    panel(0),
    select([
      { value: 0, label: 'Single' },
      { value: 1, label: 'Split' },
      { value: 2, label: 'Dual' },
      { value: 3, label: 'Twin' },
    ]),
  ),
  splitLowerTone: setting('keyboard', 'Split lower tone', panel(0x0a), tone, { needsMode: 1 }),
  splitPoint: setting('keyboard', 'Split point', panel(1), splitPoint, {
    needsMode: 1,
    options: Array.from({ length: splitPoint.max - splitPoint.min + 1 }, (_, index) => {
      const value = splitPoint.min + index;
      return { label: noteName(value), value };
    }),
    format: (note) => `${noteName(note).replace('#', '♯')} (${note})`,
  }),
  splitLeftOctave: setting('keyboard', 'Split left octave', panel(2), octaveShift, { needsMode: 1 }),
  splitBalance: setting('keyboard', 'Split balance', panel(3), number(-8, 8, { shift: 0x40 }), {
    needsMode: 1,
    format: (value) => (value === 0 ? 'Center (0)' : value < 0 ? `${value} (toward left)` : `+${value} (toward right)`),
  }),
  twin: setting('keyboard', 'Twin submode', panel(6), select(choices(['Pair', 'Individual'])), { needsMode: 3 }),
  secondTone: setting('keyboard', 'Dual second tone', panel(0x0d), tone, { needsMode: 2 }),
  octave2: setting('keyboard', 'Dual second octave', panel(4), octaveShift, { needsMode: 2, readBeforeWrite: true }),
  balance: setting('keyboard', 'Dual balance', panel(5), number(-8, 8, { shift: 0x40 }), {
    needsMode: 2,
    readBeforeWrite: true,
    format: (value) =>
      value === 0 ? 'Center (0)' : value < 0 ? `${value} (toward layer 1)` : `+${value} (toward layer 2)`,
  }),
  // Owner-observed FP-10 values. No code for 0/4 has been confirmed.
  beat: setting('beat-fields', 'Beat', panel(0x1f), select(choices(beats.map(([label]) => label)))),
  downbeat: setting('beat-fields', 'Downbeat', panel(0x23), select(choices(['Off', 'On'])), { switchControl: true }),
  setup: {
    label: 'Setup name',
    address: addr(0, 0),
    size: 32,
    decode(bytes) {
      const text = String.fromCharCode(...bytes).replace(/[\x00 ]+$/, '');
      if (/^[\x20-\x7e]+$/.test(text)) return text;
    },
  },
  map: { label: 'Address-map version', address: addr(8, 0), size: 1, decode: ([byte]) => byte },
};

export function formatValue(key, value) {
  const spec = settings[key];
  if (value === undefined) return;
  if (spec.format) return spec.format(value);
  if (spec.options) return spec.options.find((option) => option.value === value)?.label;
  if (key === 'map') return value.toString(16).padStart(2, '0').toUpperCase();
  if (key === 'tuning') return `${value.toFixed(1)} Hz`;
  return spec.unit ? `${value} ${spec.unit}` : String(value);
}
