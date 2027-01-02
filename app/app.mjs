import { modeWriteBlocksWhenArmed, PianoSession, tempoBeatChangedMessage } from './piano.mjs';
import { noteName, settings, tempoInRange, tempoRangeForBeat } from './settings.mjs';
import { LiveLane } from './live.mjs';
import { createTonePicker } from './tone-picker.mjs';
import { matchDevices } from './devices.mjs';

const el = (id) => document.getElementById(id);
const accessButton = el('access');
const deviceSelect = el('midi-device');
const midiStatus = el('midi-status');
const live = el('live');
const controls = new Map();
const tonePicker = createTonePicker(el('tone-picker'), settings.tone.optionGroups);
const modeFor = (key) => settings[key].needsMode;
const modeApplies = (key, mode) => modeFor(key) === undefined || modeFor(key) === mode;
const keyboardLabels = {
  tone: 'Main Tone',
  splitLowerTone: 'Lower Tone',
  splitPoint: 'Point',
  splitLeftOctave: 'Left Octave',
  splitBalance: 'Balance',
  secondTone: 'Second Tone',
  octave2: 'Second Octave',
  balance: 'Balance',
  twin: 'Submode',
};
const numericPresets = {
  tuning: { label: 'A4 tuning presets', values: [440, 442], unit: 'Hz' },
  tempo: { label: 'Tempo presets', values: [60, 80, 100, 120, 140, 160], unit: 'BPM' },
};
const tempoRecoveryText = 'Tempo unavailable. Enter BPM or use a preset.';
// Conventional, approximate display bands. These do not describe the verified playback state.
const tempoBands = [
  [40, 'Grave'],
  [60, 'Largo'],
  [76, 'Adagio'],
  [108, 'Andante'],
  [120, 'Moderato'],
  [168, 'Allegro'],
  [200, 'Presto'],
  [Infinity, 'Prestissimo'],
];
const pollKeys = [
  ...new Set(['volume', 'metronome', 'tempo', 'mode', 'tone', 'setup', 'map', ...Object.keys(settings)]),
];
const midiText = {
  checking: 'Checking MIDI availability…',
  requesting: 'Requesting MIDI SysEx permission…',
  noSysEx: 'MIDI access granted without SysEx. Connect MIDI to try again.',
  denied: 'MIDI SysEx permission denied. Connect MIDI to try again.',
  blocked: 'MIDI SysEx access blocked. Check browser permissions, then try again.',
  failed: 'MIDI SysEx access failed. Connect MIDI to try again.',
  insecure: 'Web MIDI requires a secure context (localhost or HTTPS).',
  unsupported: 'Web MIDI is unavailable in this browser.',
  noDevice: 'No MIDI device with a matched input and output.',
  choose: 'Select a MIDI device.',
  connecting: 'Checking MIDI connection…',
  hidden: 'Writes paused. This page is hidden.',
  paused: 'Writes paused. Live reads and writes is off.',
  checkingWrites: 'Checking MIDI write access…',
  enabled: 'MIDI writes enabled.',
};
const cycleLive = 'Turn Live reads and writes off, then on';
const automaticArming = (needs) => `automatic arming requires ${needs}. ${cycleLive} to arm this device.`;
const armingText = {
  verificationFailed: `Write verification failed or was lost. ${cycleLive} to retry.`,
  waitingForProbe: 'Waiting for valid metronome and tempo reads.',
  waitingForSetup: 'Waiting for the piano setup to check automatic arming.',
  needsMatch: automaticArming('a uniquely matched MIDI pair'),
  needsFP10: automaticArming('a confirmed FP-10 setup'),
};
const writesLocked = (reason) => `Remote writes locked: ${reason}`;
const modeLocked = (reason) => `MIDI writes enabled for other settings. Keyboard mode changes locked: ${reason}`;

let midi, selected, session, lane, arming;
let devices = [];
let matchedIds = new Set();
let requesting = false;
let accessMessage = midiText.checking;
let autoSelect = true;
let liveEnabled = true;
const safetyTarget = '#live, label[for="live"], #midi-device';
let safetyPress = false;
let beatPress = false;
let rangePress;
document.addEventListener(
  'pointerdown',
  (event) => {
    safetyPress = Boolean(event.target.closest?.(safetyTarget));
    beatPress = Boolean(event.target.closest?.('#beat-control'));
    rangePress = event.target
      .closest?.('input[type="range"], #transpose-keys button, .numeric-presets button')
      ?.closest('.numeric-editor');
  },
  true,
);
for (const event of ['pointerup', 'pointercancel']) {
  document.addEventListener(
    event,
    () => {
      safetyPress = false;
      beatPress = false;
      rangePress = undefined;
    },
    true,
  );
}

function modeChangePending() {
  // A mode write already sent can still be awaiting readback after Pause.
  return lane?.pending('mode', { includeDraining: true });
}

function settledMode() {
  return modeChangePending() ? undefined : session?.reading('mode')?.value;
}

function make(tag, attributes = {}) {
  return Object.assign(document.createElement(tag), attributes);
}

function applyingIndicator(owner, labelledBy) {
  const status = make('span', { className: 'visually-hidden' });
  status.setAttribute('role', 'status');
  status.setAttribute('aria-labelledby', labelledBy);
  owner.append(status);
  return (message) => {
    if (status.textContent === message) return;
    status.textContent = message;
    owner.toggleAttribute('data-applying', Boolean(message));
  };
}

function beatChangePending() {
  return lane?.pending('beat', { includeDraining: true });
}

function tempoRange() {
  return beatChangePending() ? undefined : tempoRangeForBeat(session?.reading('beat')?.value);
}

function validEdit(key, spec, value) {
  return Boolean(spec.encode(value)) && (key !== 'tempo' || tempoInRange(value, tempoRange()));
}

function edit(key, spec, input, delay = 0) {
  if (input.disabled) return;
  const value = spec.switchControl
    ? Number(input.checked)
    : spec.options && input.value !== ''
      ? Number(input.value)
      : input.valueAsNumber;
  editValue(key, spec, value, { delay, numeric: input.type === 'number' || input.type === 'range' });
}

function editValue(key, spec, value, { delay = 0, numeric = false } = {}) {
  if (!lane || lane.paused) return;
  if (key === 'tempo') controls.get('tempo').tempoRetry = false;
  if (!validEdit(key, spec, value)) {
    record(`${spec.label}: invalid value. Nothing sent.`, 'warn');
    render();
    return;
  }
  // Recommitting the displayed value should not send another MIDI write.
  if (numeric && value === (lane.pendingValue(key) ?? session.reading(key)?.value)) {
    render();
    return;
  }
  lane.edit(key, value, delay);
}

function metronomeValue() {
  return lane?.pendingValue('metronome') ?? session?.reading('metronome')?.value;
}

function rangeTrack(key, spec, row, id) {
  const { min, max, step } = spec;
  const slider = make('input', { id, type: 'range', min, max, step });
  const track = make('div', { className: 'range-track' });
  track.append(slider);
  Object.assign(row, { slider, track });
  slider.addEventListener('input', () => {
    row.dirty = false;
    edit(key, spec, slider, 120);
  });
  slider.addEventListener('change', () => lane?.flush(key));
  return track;
}

function renderNumericPreview(row, value) {
  let shown = value;
  const range = row.tempoMarking ? tempoRange() : undefined;
  if (row.tempoMarking) {
    const draft = row.draft.valueAsNumber;
    if (row.dirty && tempoInRange(draft, range)) shown = draft;
    updateText(row.tempoMarking, tempoBands.find(([upper]) => shown < upper)?.[1] ?? '');
  }
  for (const { button, value: preset } of row.presets ?? []) {
    button.disabled = row.tempoMarking ? row.draft.disabled || !tempoInRange(preset, range) : row.slider.disabled;
    const pressed = String(shown === preset);
    if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
  }
}

function numericEditor(key, spec, row, label) {
  const { draft } = row;
  const { min, max, step } = spec;
  Object.assign(draft, { type: 'number', min, max, step });
  const track = rangeTrack(key, spec, row, `${key}-range`);
  const { slider } = row;
  slider.setAttribute('aria-label', `${label.textContent} range`);
  const limits = make('div', { className: 'range-limits' });
  limits.setAttribute('aria-hidden', 'true');
  limits.append(make('span', { textContent: String(min) }), make('span', { textContent: String(max) }));
  const range = make('div', { className: 'range-editor' });
  range.append(track, limits);
  const editor = make('div', { className: 'numeric-editor' });
  editor.append(range, draft);
  if (key === 'transpose') editor.append(el('transpose-guide').content.cloneNode(true));
  const presets = numericPresets[key];
  if (presets) {
    const group = make('div', { className: `numeric-presets ${key}-presets` });
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', presets.label);
    row.presets = presets.values
      .filter((value) => spec.encode(value))
      .map((value) => {
        const button = make('button', {
          type: 'button',
          className: 'secondary',
          textContent: key === 'tempo' ? String(value) : `${value} ${presets.unit}`,
        });
        if (key === 'tempo') button.setAttribute('aria-label', `${value} ${presets.unit}`);
        button.setAttribute('aria-pressed', 'false');
        button.addEventListener('click', () => {
          if (button.disabled) return;
          row.dirty = false;
          if (key === 'tempo') editValue(key, spec, value, { numeric: true });
          else {
            slider.value = value;
            edit(key, spec, slider);
          }
        });
        group.append(button);
        return { button, value };
      });
    editor.append(group);
  }
  if (key === 'tempo') {
    row.tempoLimits = limits;
    const statusSlot = make('div', { className: 'tempo-status-slot' });
    statusSlot.dataset.reserve = tempoRecoveryText;
    row.tempoStatus = make('p', { id: 'tempo-readback' });
    row.tempoStatus.setAttribute('role', 'status');
    statusSlot.append(row.tempoStatus);
    editor.append(statusSlot);
    for (const input of [draft, slider]) input.setAttribute('aria-describedby', row.tempoStatus.id);
  }
  const commit = (keepInvalid = false) => {
    if (!row.dirty) return;
    row.dirty = keepInvalid && !validEdit(key, spec, draft.valueAsNumber);
    if (key === 'tempo') row.tempoInvalid = row.dirty;
    edit(key, spec, draft);
  };
  draft.addEventListener('focus', () => {
    safetyPress = false;
  });
  draft.addEventListener('input', () => {
    row.dirty = true;
    if (key === 'transpose') renderTransposeKeys();
    if (key === 'tempo') {
      row.tempoInvalid = false;
      renderTempoStatus(row, tempoRange(), row.tempoValue);
      renderNumericPreview(row, row.tempoValue);
    }
  });
  editor.addEventListener('focusout', (event) => {
    const target = event.relatedTarget;
    // Switching to another control for the same value must not send the old exact draft first.
    if (rangePress === editor || (target instanceof Node && editor.contains(target))) return;
    const choosingMode = spec.needsMode !== undefined && target?.closest?.('.mode-buttons');
    const choosingBeat = key === 'tempo' && (beatPress || target?.closest?.('#beat-control'));
    if (safetyPress || target?.closest?.(safetyTarget) || choosingMode || choosingBeat) row.dirty = false;
    else commit();
    render();
  });
  draft.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      commit(true);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const before = draft.valueAsNumber;
      if (draft.disabled || !validEdit(key, spec, before)) return;
      // Let the browser use the native step lattice for signed and fractional values.
      if (event.key === 'ArrowUp') draft.stepUp();
      else draft.stepDown();
      if (draft.valueAsNumber === before) return;
      row.dirty = false;
      edit(key, spec, draft);
    }
  });
  return editor;
}

for (const [key, spec] of Object.entries(settings)) {
  if (!spec.group) continue;
  const card = make('div', {
    className: 'control',
    id: `${key}-control`,
    hidden: key === 'tone' || modeFor(key) !== undefined,
  });
  const widgetLabel = keyboardLabels[key] ?? spec.label;
  const heading = make('span', { id: `${key}-heading`, textContent: widgetLabel });
  const title = make('div', { className: 'control-title' });
  card.setAttribute('aria-labelledby', heading.id);
  card.append(title);
  const row = { card, heading };
  if (key === 'mode') {
    heading.className = 'mode-label';
    const buttons = make('div', { className: 'mode-buttons' });
    buttons.setAttribute('role', 'group');
    buttons.setAttribute('aria-labelledby', heading.id);
    row.choices = spec.options.map(({ label, value }) => {
      const button = make('button', {
        type: 'button',
        className: 'secondary',
        id: `mode-${value}`,
        textContent: label,
      });
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => {
        if (button.disabled || !lane || lane.paused) return;
        if (!modeChangePending() && session?.reading('mode')?.value === value) return;
        lane.edit('mode', value);
      });
      const choice = make('div', { className: 'mode-choice' });
      choice.append(button);
      const showApplying = applyingIndicator(choice, button.id);
      buttons.append(choice);
      return { value, label, button, showApplying };
    });
    title.append(heading);
    card.append(buttons);
  } else if (key === 'metronome') {
    const button = el('metronome-action').content.firstElementChild.cloneNode(true);
    button.addEventListener('click', () => {
      if (button.disabled || !lane || lane.paused) return;
      const value = metronomeValue();
      if (value === 0 || value === 1) lane.edit(key, 1 - value);
    });
    row.draft = button;
    heading.className = 'visually-hidden';
    title.append(heading);
    card.append(button);
    row.showApplying = applyingIndicator(card, heading.id);
  } else if (key === 'volume' || key === 'metVolume') {
    const label = make('label', { htmlFor: key });
    const track = rangeTrack(key, spec, row, key);
    heading.className = 'visually-hidden';
    label.append(el('volume-icon').content.cloneNode(true), heading);
    title.append(label);
    card.classList.add('volume-control');
    card.append(track);
    row.draft = row.slider;
    row.showApplying = applyingIndicator(card, heading.id);
  } else if (spec.optionGroups) {
    if (key === 'splitLowerTone') heading.classList.add('split-tone-label');
    const trigger = make('button', { type: 'button', id: key, className: 'secondary tone-trigger', disabled: true });
    row.draft = trigger;
    row.tone = tonePicker.bind(trigger, heading, (value) => {
      if (!trigger.disabled && lane && !lane.paused) lane.edit(key, value);
    });
    title.append(heading);
    card.append(trigger);
    row.showApplying = applyingIndicator(card, heading.id);
  } else {
    const field = make('div', { className: 'field' });
    const label = make('label', { htmlFor: key });
    label.append(heading);
    if (spec.unit) label.append(` (${spec.unit})`);
    title.append(label);
    if (key === 'tempo') {
      const marking = make('span', { className: 'tempo-marking', lang: 'it' });
      // Keep the inline slider in place even when the longest marking disappears.
      marking.dataset.reserve = tempoBands.at(-1)[1];
      row.tempoMarking = make('span');
      marking.append(row.tempoMarking);
      title.append(marking);
    }
    const draft = make(spec.options && !spec.switchControl ? 'select' : 'input', { id: key });
    row.draft = draft;
    let editor = draft;
    if (spec.switchControl) {
      draft.type = 'checkbox';
      draft.setAttribute('switch', '');
      label.className = 'check';
      label.prepend(draft, el('downbeat-icon').content.cloneNode(true));
      editor = undefined;
      draft.addEventListener('change', () => edit(key, spec, draft));
    } else if (spec.options) {
      draft.append(...spec.options.map(({ label, value }) => new Option(label, value)));
      draft.addEventListener('change', () => edit(key, spec, draft));
    } else {
      editor = numericEditor(key, spec, row, label);
    }
    if (editor) {
      field.append(editor);
      card.append(field);
    }
    row.showApplying = applyingIndicator(card, heading.id);
  }
  controls.set(key, row);
  const section = ['touch', 'transpose', 'tuning'].includes(key)
    ? 'keyboard-setup'
    : key === 'tempo' || key.startsWith('met') || spec.group === 'beat-fields'
      ? 'metronome'
      : spec.group === 'keyboard' || key === 'tone'
        ? 'keyboard'
        : 'sound';
  const grid = el(`${section}-settings`);
  if (key === 'mode') grid.prepend(card);
  else grid.append(card);
}

el('metronome-actions').append(controls.get('metronome').card, controls.get('metVolume').card);
const metronomeBeat = make('div', { id: 'metronome-beat' });
metronomeBeat.append(controls.get('downbeat').card, controls.get('beat').card);
el('metronome-settings').append(metronomeBeat);

const splitGuide = el('split-guide');
controls.get('splitPoint').card.after(splitGuide);

const pointPicker = controls.get('splitPoint').draft;
const splitKeys = el('split-keys');
const splitCaption = el('split-caption');
const splitKeyInstructions = el('split-key-instructions');
const splitOverlay = el('split-overlay');
const lowerZone = splitOverlay.querySelector('.lower-zone');
const upperZone = splitOverlay.querySelector('.upper-zone');
const noteLabel = (label) => label.replace('#', '♯');

function drawKeyboard(strip, notes) {
  const svg = strip.querySelector('svg');
  const keys = new Map();
  const white = [];
  const black = [];
  const blackWidth = 6;
  // Leave room for the first half of a black key when the range starts on one.
  let nextWhite = notes[0].sharp ? blackWidth / 2 : 0;
  let precedingDecorativeSharp;
  for (const { value, name, sharp, decorative } of notes) {
    const width = sharp ? blackWidth : 10;
    const x = sharp ? nextWhite - width / 2 : nextWhite;
    const y = 8;
    const height = sharp ? 28 : 56;
    const key = document.createElementNS(svg.namespaceURI, 'rect');
    for (const [name, value] of Object.entries({ x, y, width, height })) key.setAttribute(name, value);
    key.classList.add(sharp ? 'black-key' : 'white-key');
    (sharp ? black : white).push(key);
    if (!sharp) nextWhite += width;
    if (decorative) {
      precedingDecorativeSharp = sharp ? { right: x + width, height } : undefined;
      continue;
    }

    const button = make('button', {
      type: 'button',
      className: sharp ? 'piano-key accidental' : 'piano-key',
      value,
      tabIndex: -1,
      disabled: true,
    });
    if (!sharp && precedingDecorativeSharp?.right > x) {
      // Leave the covered corner inert without putting a hit target over the white key.
      const cut = `${((precedingDecorativeSharp.right - x) / width) * 100}%`;
      const depth = `${(precedingDecorativeSharp.height / height) * 100}%`;
      button.style.clipPath = `polygon(${cut} 0, 100% 0, 100% 100%, 0 100%, 0 ${depth}, ${cut} ${depth})`;
    }
    precedingDecorativeSharp = undefined;
    button.setAttribute('aria-label', name);
    button.setAttribute('aria-pressed', 'false');
    keys.set(value, { x, y, width, height, button, shape: key });
  }
  svg.setAttribute('viewBox', `0 0 ${nextWhite} 64`);
  svg.querySelector('.piano-keys').append(...white, ...black);
  for (const { x, y, width, height, button } of keys.values()) {
    Object.assign(button.style, {
      left: `${(x / nextWhite) * 100}%`,
      top: `${(y / 64) * 100}%`,
      width: `${(width / nextWhite) * 100}%`,
      height: `${(height / 64) * 100}%`,
    });
    strip.append(button);
  }
  return { keys, width: nextWhite };
}

function wireKeyboard(strip, keys, { initial, disabled, select, highlight }) {
  const min = Math.min(...keys.keys());
  const max = Math.max(...keys.keys());
  let tabKey = keys.get(initial).button;
  let selectedKey = null;

  function setTabKey(button) {
    if (tabKey !== button) tabKey.tabIndex = -1;
    tabKey = button;
    const tabIndex = disabled() ? -1 : 0;
    if (tabKey.tabIndex !== tabIndex) tabKey.tabIndex = tabIndex;
  }

  strip.addEventListener('focusin', ({ target }) => {
    if (target.matches('.piano-key')) setTabKey(target);
  });
  strip.addEventListener('click', ({ target }) => {
    if (target.matches('.piano-key') && !disabled()) select(target.value);
  });
  strip.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || disabled()) return;
    if (!event.target.matches('.piano-key')) return;
    const note = Number(event.target.value);
    const next = { ArrowRight: note + 1, ArrowLeft: note - 1, Home: min, End: max }[event.key];
    const button = keys.get(next)?.button;
    if (!button) return;
    event.preventDefault();
    button.focus({ preventScroll: true });
  });
  return (value) => {
    const key = keys.get(value);
    const locked = disabled();
    if (tabKey.disabled !== locked) {
      for (const { button } of keys.values()) button.disabled = locked;
    }
    setTabKey(!strip.contains(document.activeElement) && key ? key.button : tabKey);
    if (selectedKey === key) return;
    selectedKey?.button.setAttribute('aria-pressed', 'false');
    selectedKey?.shape.classList.remove('selected-key');
    selectedKey = key;
    key?.button.setAttribute('aria-pressed', 'true');
    key?.shape.classList.add('selected-key');
    highlight?.(key);
  };
}

const split = drawKeyboard(
  splitKeys,
  settings.splitPoint.options.map(({ value, label }) => ({
    value,
    name: noteLabel(label),
    sharp: label.includes('#'),
  })),
);
upperZone.setAttribute('x2', split.width);
const renderSplitKeys = wireKeyboard(splitKeys, split.keys, {
  initial: 60,
  disabled: () => pointPicker.disabled,
  select(value) {
    if (pointPicker.value === value) return;
    pointPicker.value = value;
    pointPicker.dispatchEvent(new Event('change', { bubbles: true }));
  },
  highlight(key) {
    splitOverlay.toggleAttribute('data-unknown', !key);
    if (!key) return;
    // The split point belongs to Lower. Start its dashed stroke at the join.
    const boundary = key.x + key.width;
    lowerZone.setAttribute('x1', boundary);
    upperZone.setAttribute('x1', boundary);
  },
});

const transposeKeys = el('transpose-keys');
const transposeSpec = settings.transpose;
const transposeRow = controls.get('transpose');
const middleC = 60;
const transposeNotes = Array.from({ length: transposeSpec.max - transposeSpec.min + 1 }, (_, index) => {
  // Lay out physical notes low to high; offsets run in the opposite direction.
  const value = middleC - transposeSpec.max + index;
  const name = noteLabel(noteName(value));
  return {
    value,
    name,
    sharp: name.includes('♯'),
  };
});
const frameKey = { decorative: true };
// F♯3 would need +6 to sound as C4, so it only completes the frame.
const frameSharp = { decorative: true, sharp: true };
const transposeKeyboard = drawKeyboard(transposeKeys, [frameKey, frameSharp, ...transposeNotes, frameKey]);
const renderTransposeSelection = wireKeyboard(transposeKeys, transposeKeyboard.keys, {
  initial: middleC,
  disabled: () => transposeRow.slider.disabled,
  select(note) {
    transposeRow.dirty = false;
    transposeRow.slider.value = middleC - Number(note);
    edit('transpose', transposeSpec, transposeRow.slider);
  },
});
const transposeCaptions = [...transposeKeyboard.keys].map(([note, { button }]) => {
  const pitch = make('span', { className: 'piano-key-caption' });
  button.append(pitch);
  return { note, button, pitch };
});
let shownTranspose = null;

function renderTransposeKeys() {
  const draft = transposeRow.draft.valueAsNumber;
  const current = lane?.pendingValue('transpose') ?? session?.reading('transpose')?.value;
  const offset = transposeRow.dirty && !transposeRow.draft.disabled && transposeSpec.encode(draft) ? draft : current;
  renderTransposeSelection(offset === undefined ? undefined : middleC - offset);
  if (shownTranspose === offset) return;
  shownTranspose = offset;
  for (const { note, button, pitch } of transposeCaptions) {
    const name = offset === undefined ? '' : noteLabel(noteName(note + offset));
    pitch.textContent = name ? name.slice(0, -1) : '—';
    button.setAttribute('aria-label', name || `Pitch unavailable for ${noteLabel(noteName(note))}`);
  }
}

function renderSplitGuide() {
  const point = pointPicker.selectedOptions[0];
  renderSplitKeys(Number(point?.value));
  updateText(
    splitKeyInstructions,
    pointPicker.disabled
      ? 'Keys are locked while Point is disabled.'
      : 'Use Left and Right to move and Enter or Space to select. For exact touch selection, use Point.',
  );
  updateText(splitCaption, `Split point: ${point ? noteLabel(point.label) : 'Not read'}`);
}
function updateText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function record(message, level = 'debug') {
  console[level](`[FP-10] ${message}`);
}

function labelMainTone(inSplit) {
  const heading = controls.get('tone').heading;
  const label = inSplit ? 'Upper Tone' : keyboardLabels.tone;
  if (heading.textContent === label) return false;
  heading.textContent = label;
  heading.classList.toggle('split-tone-label', inSplit);
  return true;
}

function normalWriteBlock() {
  if (session.writesEnabled) return;
  if (arming.attempted && !arming.manualRequest) return armingText.verificationFailed;
  if (!session.canEnable) return armingText.waitingForProbe;
  if (arming.manualRequest || trustedDevice(session)) return;
  if (!session.reading('setup')) return armingText.waitingForSetup;
  return session.fp10Setup ? armingText.needsMatch : armingText.needsFP10;
}

function reportWriteBlocks(settingBlocks) {
  const normalBlock = normalWriteBlock();
  if (normalBlock !== arming.normalBlock) {
    arming.normalBlock = normalBlock;
    if (normalBlock) record(writesLocked(normalBlock), 'info');
  }
  const changes = new Map();
  for (const [key, reason] of settingBlocks) {
    if (arming.settingBlocks.get(key) === reason) continue;
    if (!changes.has(reason)) changes.set(reason, []);
    const label =
      key === 'tone' && session.reading('mode')?.value === 1 ? settings.tone.splitLabel : settings[key].label;
    changes.get(reason).push(label);
  }
  arming.settingBlocks = settingBlocks;
  for (const [reason, labels] of changes) record(`Writes blocked for ${labels.join(', ')}: ${reason}`, 'info');
}

function reserveMidiStatusSpace() {
  // Use the real messages to reserve only the height they need at this width and text size.
  const measure = make('div', { className: 'midi-status-measure' });
  measure.setAttribute('aria-hidden', 'true');
  const messages = [
    ...Object.values(midiText),
    ...Object.values(armingText).map(writesLocked),
    ...modeWriteBlocksWhenArmed.map(modeLocked),
  ];
  measure.append(...messages.map((textContent) => make('span', { textContent })));
  midiStatus.after(measure);
}

function renderMidiStatus() {
  let message = accessMessage;
  if (requesting && !midi) message = midiText.requesting;
  else if (midi) {
    if (!selected) message = devices.length ? midiText.choose : midiText.noDevice;
    // Replacing a device can blur an editor and render before the new lane exists.
    else if (!lane) message = midiText.connecting;
    else if (lane.paused) message = liveEnabled ? midiText.hidden : midiText.paused;
    else if (arming.normalBlock) message = writesLocked(arming.normalBlock);
    else if (!session.writesEnabled) message = midiText.checkingWrites;
    else {
      const modeBlock = session.writeBlock('mode');
      message = modeBlock ? modeLocked(modeBlock) : midiText.enabled;
    }
  }
  updateText(midiStatus, message);
}

function renderTempoStatus(row, range, value) {
  const invalid = row.dirty && row.tempoInvalid && range;
  if (invalid) row.draft.setAttribute('aria-invalid', 'true');
  else row.draft.removeAttribute('aria-invalid');
  let message = '';
  if (!range) {
    if (beatChangePending() || session?.reading('beat')) message = 'Waiting for confirmed Beat.';
  } else if (invalid) {
    message = `Enter ${range.min}–${range.max} BPM for this Beat.`;
  } else if (value === undefined) {
    if (!session?.reading('tempo')) message = 'Waiting for Tempo readback.';
    else message = row.draft.disabled ? 'Tempo unavailable.' : tempoRecoveryText;
  } else if (!tempoInRange(value, range)) {
    message = `Reported tempo is out of range for this Beat (${range.min}–${range.max} BPM).`;
  }
  if (row.tempoRetry) message = message ? `${tempoBeatChangedMessage} ${message}` : tempoBeatChangedMessage;
  updateText(row.tempoStatus, message);
}

function render() {
  const paused = !lane || lane.paused;
  const settingBlocks = new Map();

  const mode = settledMode();
  const focused = document.activeElement;
  const focusedCard = focused?.closest('.control');
  const requestedMode = lane?.pendingValue('mode');
  const displayMode = requestedMode ?? session?.reading('mode')?.value;
  const hideTone = displayMode === undefined;
  const beatPending = beatChangePending();
  const bounds = tempoRange();
  for (const [key, row] of controls) {
    const spec = settings[key];
    const tempoBlock =
      key === 'tempo' &&
      (!bounds ? 'Wait for confirmed Beat.' : !session?.reading('tempo') ? 'Wait for a fresh Tempo reading.' : '');
    const block = paused || session.writeBlock(key) || tempoBlock;
    if (row.choices) {
      for (const { value, label, button, showApplying } of row.choices) {
        const pressed = String(displayMode === value);
        if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
        button.disabled = Boolean(block);
        showApplying(requestedMode === value ? `Applying ${label} mode` : '');
      }
      if (!paused && session.writesEnabled && block) settingBlocks.set(key, block);
      continue;
    }
    // A preview can show different fields, but cannot reuse the old mode's readings or permit edits.
    const inactive = !modeApplies(key, mode) || (key === 'tone' && mode === undefined);
    const suppressedTempo = key === 'tempo' && beatPending;
    const actual = inactive || suppressedTempo ? undefined : session?.reading(key);
    const pending = !inactive && !suppressedTempo && lane?.pending(key);
    row.showApplying(pending ? `Applying ${row.heading.textContent}` : '');
    if (paused || inactive || (key === 'tempo' && !bounds)) row.dirty = false;
    const recognized = Boolean(spec.encode(actual?.value));
    const needsVolume = key === 'volume' && !recognized && !pending;
    row.draft.disabled = inactive || Boolean(block) || needsVolume;
    if (!paused && session.writesEnabled && (!inactive || (key === 'tone' && !modeChangePending()))) {
      const reason = block || (needsVolume && 'Waiting for a recognized volume.');
      if (reason) settingBlocks.set(key, reason);
    }
    if (row.slider) {
      const value = pending ? lane.pendingValue(key) : actual?.value;
      const known = Boolean(spec.encode(value));
      if (key === 'tempo') {
        row.tempoValue = known ? value : undefined;
        for (const input of [row.slider, row.draft]) {
          input.min = bounds?.min ?? spec.min;
          input.max = bounds?.max ?? spec.max;
        }
        updateText(row.tempoLimits.firstElementChild, String(bounds?.min ?? '—'));
        updateText(row.tempoLimits.lastElementChild, String(bounds?.max ?? '—'));
        renderTempoStatus(row, bounds, row.tempoValue);
      }
      const showSlider = known && (key !== 'tempo' || tempoInRange(value, bounds));
      row.slider.disabled = row.draft.disabled || !showSlider;
      row.track.toggleAttribute('data-unknown', !showSlider);
      if (showSlider && row.slider.valueAsNumber !== value) row.slider.value = value;
      const description = showSlider ? `${value}${spec.unit ? ` ${spec.unit}` : ''}` : 'Not read';
      if (row.slider.getAttribute('aria-valuetext') !== description)
        row.slider.setAttribute('aria-valuetext', description);
      const exact = known ? String(value) : '';
      if (row.draft !== row.slider && !row.dirty && row.draft.value !== exact) row.draft.value = exact;
      if (key === 'transpose') renderTransposeKeys();
      renderNumericPreview(row, known ? value : undefined);
    } else if (row.tone) {
      row.tone.render(pending ? lane.pendingValue(key) : actual?.value);
    } else if (key === 'metronome') {
      const value = metronomeValue();
      const action = value === 1 ? 'stop' : value === 0 ? 'start' : 'unknown';
      if (action === 'unknown') row.draft.disabled = true;
      if (row.draft.dataset.action !== action) {
        row.draft.dataset.action = action;
        row.draft.setAttribute(
          'aria-label',
          action === 'stop' ? 'Stop metronome' : action === 'start' ? 'Start metronome' : 'Metronome state unavailable',
        );
      }
    } else if (key === 'splitPoint' && pending) {
      row.draft.value = lane.pendingValue(key);
    } else if (!pending) {
      if (spec.switchControl) row.draft.checked = recognized && actual.value === 1;
      else if (spec.options && !recognized) row.draft.selectedIndex = -1;
      else row.draft.value = recognized ? actual.value : '';
    }
    // Discard drafts and disable inactive editors before hiding a focused card.
    const hidden = !modeApplies(key, displayMode) || (key === 'tone' && hideTone);
    if (row.card.hidden !== hidden) row.card.hidden = hidden;
  }
  splitGuide.hidden = displayMode !== 1;
  if (!splitGuide.hidden) renderSplitGuide();
  const relabeledTone = !hideTone && labelMainTone(displayMode === 1);
  const staleToneDialog = tonePicker.closeIfStale();
  if (!paused) reportWriteBlocks(settingBlocks);
  renderMidiStatus();
  const stripLostFocus = splitKeys.contains(focused) && (splitGuide.hidden || pointPicker.disabled);
  if (
    stripLostFocus ||
    staleToneDialog ||
    focusedCard?.hidden ||
    (relabeledTone && focusedCard === controls.get('tone').card) ||
    (focusedCard === controls.get('mode').card && focused.disabled)
  ) {
    const { choices } = controls.get('mode');
    const target = choices.find(({ value }) => value === displayMode)?.button;
    (target && !target.disabled ? target : el('keyboard-group')).focus({ preventScroll: stripLostFocus });
  }
}

function resetEdits() {
  controls.get('tempo').tempoRetry = false;
  for (const row of controls.values()) {
    row.dirty = false;
    if (row.draft === document.activeElement || row.slider === document.activeElement) document.activeElement.blur();
  }
}

function updatePause() {
  if (!lane) return;
  const paused = !liveEnabled || document.hidden;
  if (paused !== lane.paused) {
    if (paused) session.resetWriteBaselines();
    lane.setPaused(paused);
    if (paused) resetEdits();
    record(paused ? 'Live reads paused. Unsent edits discarded.' : 'Live reads active.', 'info');
  }
  render();
}

function trustedDevice(piano) {
  // Names help select a pair, but only its live setup reply proves the model.
  return piano === session && selected && matchedIds.has(selected.id) && piano.fp10Setup;
}

function maybeArm() {
  const piano = session;
  const state = arming;
  if (!piano || lane.paused) return;
  if (piano.writesEnabled && piano.compatibleSetup && !piano.experimentalEnabled) piano.setExperimental(true);
  const eligible = () => state.manualRequest || (!state.attempted && trustedDevice(piano));
  if (!piano.canEnable || lane.actionPending || !eligible()) return;
  lane.action(async (current) => {
    if (!current() || !eligible()) return;
    const request = state.manualRequest;
    const consume = () => {
      state.attempted = true;
      if (state.manualRequest === request) state.manualRequest = undefined;
    };
    try {
      return await piano.enableWrites(() => {
        if (!current() || !eligible()) return false;
        consume();
        return true;
      });
    } catch (error) {
      consume();
      throw error;
    }
  });
}

function selectDevice(next) {
  if (selected?.input === next?.input && selected?.output === next?.output) return;

  const previous = selected;
  selected = next;
  if (next) autoSelect = false;
  lane?.setPaused(true);
  lane = undefined;
  session?.invalidate();
  resetEdits();
  const piano = next
    ? new PianoSession(next.input, next.output, record, {
        onDrain: (key) => {
          if (piano === session) lane?.retry(key);
        },
      })
    : undefined;
  session = piano;
  // Manual intent belongs to these endpoint objects and never survives selection changes.
  arming = piano ? { attempted: false, explicitOff: false, settingBlocks: new Map() } : undefined;
  if (piano) {
    const reconcileBeat = (previousBeat, previousTempo) => {
      if (piano !== session) return;
      const tempo = piano.reading('tempo');
      const beatChanged = previousBeat && previousBeat.value !== piano.reading('beat')?.value;
      if (!beatChanged && !(previousTempo && !tempo)) return;
      const row = controls.get('tempo');
      row.dirty = false;
      row.tempoRetry = false;
      lane.discard('tempo');
      if (!tempo) lane.readSoon('tempo');
    };
    const slots = pollKeys.map((key) => ({
      key,
      period: 1_000,
      static: key === 'setup' || key === 'map',
    }));
    lane = new LiveLane(slots, {
      read: async (key, maySend) => {
        const previousMode = piano.reading('mode')?.value;
        const previousBeat = piano.reading('beat');
        const previousTempo = piano.reading('tempo');
        try {
          await piano.poll(key, maySend);
        } finally {
          if (key === 'beat') reconcileBeat(previousBeat, previousTempo);
          if ((key === 'setup' || key === 'map') && piano.reading('setup') && piano.reading('map')) {
            if (piano.compatibleSetup) record('FP-10 setup family CF15C, map 01 confirmed.', 'info');
            else record('Advanced write compatibility not confirmed.', 'warn');
          }
        }
        if (key === 'mode' && piano === session && piano.reading('mode')?.value !== previousMode) lane.readSoon('tone');
      },
      write: async (key, value, maySend, current) => {
        let result;
        let reported = false;
        const previousBeat = piano.reading('beat');
        const previousTempo = piano.reading('tempo');
        try {
          result = await piano.apply(key, value, maySend, {
            current,
            sentFailure(error) {
              reported = true;
              const device =
                piano === session ? '' : `Previous device (${next.label}), ${settings[key].label} write unconfirmed: `;
              record(`${device}${error.message}`, 'error');
            },
          });
        } catch (error) {
          // Sent failures are already logged, independent of the lane epoch.
          if (reported) return;
          throw error;
        } finally {
          if (key === 'beat' || key === 'tempo') reconcileBeat(previousBeat, previousTempo);
        }
        if (result && piano === session) {
          if (current() && result === tempoBeatChangedMessage) controls.get('tempo').tempoRetry = true;
          const mode = piano.reading('mode')?.value;
          if (key === 'mode')
            lane.readSoon(
              'tone',
              mode === 1 ? 'splitLowerTone' : mode === 2 ? 'secondTone' : mode === 3 ? 'twin' : null,
            );
          if (mode === 1 && (key === 'tone' || key === 'splitLowerTone')) lane.readSoon('tone', 'splitLowerTone');
          if (key === 'secondTone') lane.readSoon('tone');
          if (key === 'tone' && mode === 2) lane.readSoon('mode', 'secondTone');
        }
        return result;
      },
      canWrite: (key) =>
        (key !== 'tone' || settledMode() !== undefined) &&
        (key !== 'tempo' || (Boolean(tempoRange()) && Boolean(piano.reading('tempo')))) &&
        modeApplies(key, settledMode()) &&
        !piano.writeBlock(key),
      applicable: (key) => modeApplies(key, piano.reading('mode')?.value),
      changed: () => {
        if (piano !== session) return;
        if (beatChangePending()) lane.discard('tempo');
        maybeArm();
        render();
      },
      pollError: (key, error) => record(`${settings[key].label}: ${error.message}`, 'warn'),
      result: (_key, message, error) => record(message, error ? 'error' : 'info'),
    });
    updatePause();
  }
  if (previous) record('MIDI device changed or disconnected. Writes locked for the previous pair.', 'info');
  if (next) record(`MIDI device selected: ${next.label}.`, 'info');
  render();
  // Closing can itself emit a state event. Publish the new session first.
  for (const direction of ['input', 'output']) {
    const oldPort = previous?.[direction];
    if (oldPort && oldPort !== next?.[direction])
      oldPort.close().catch((error) => record(`Port close failed: ${error.message}`, 'warn'));
  }
}

function refreshPorts() {
  const { pairs, automatic, unmatched, ambiguous } = matchDevices(midi.inputs.values(), midi.outputs.values());
  matchedIds = new Set(pairs.map((pair) => pair.id));
  let next = selected;
  if (next) {
    const present = (ports, port) => port.state === 'connected' && ports.get(port.id) === port;
    if (!present(midi.inputs, next.input) || !present(midi.outputs, next.output)) {
      next = undefined;
    } else if (!pairs.some((pair) => pair.id === next.id)) {
      // A new duplicate does not change the already selected endpoint objects.
      pairs.push(next);
    }
  } else if (autoSelect) {
    next = automatic;
  }
  devices = pairs;
  const options = devices.map((pair) => new Option(pair.label, pair.id));
  if (
    deviceSelect.options.length !== options.length ||
    options.some(
      ({ value, text }, i) => deviceSelect.options[i].value !== value || deviceSelect.options[i].text !== text,
    )
  ) {
    deviceSelect.replaceChildren(...options);
  }
  deviceSelect.disabled = devices.length === 0;
  const selectedId = next?.id ?? '';
  if (deviceSelect.value !== selectedId) deviceSelect.value = selectedId;
  if (!next) {
    record(
      `No MIDI device selected. Matched pairs: ${devices.length}, unmatched ports: ${unmatched}, ambiguous ports: ${ambiguous}.`,
      'info',
    );
  } else if (ambiguous || unmatched) {
    record(`Unused MIDI ports: ${unmatched}, ambiguous matching: ${ambiguous}.`);
  }
  selectDevice(next);
  renderMidiStatus();
}

async function connectMidi() {
  if (requesting || midi) return;
  requesting = accessButton.disabled = true;
  renderMidiStatus();
  record('Requesting MIDI SysEx permission.', 'info');
  try {
    const granted = await navigator.requestMIDIAccess({ sysex: true });
    if (!granted.sysexEnabled) {
      accessMessage = midiText.noSysEx;
      record('MIDI access did not include SysEx.', 'warn');
      return;
    }
    midi = granted;
    midi.addEventListener('statechange', refreshPorts);
    record('MIDI SysEx access granted.', 'info');
    refreshPorts();
  } catch (error) {
    accessMessage =
      error.name === 'NotAllowedError'
        ? midiText.denied
        : error.name === 'SecurityError'
          ? midiText.blocked
          : midiText.failed;
    record(`MIDI SysEx access failed (${error.name}): ${error.message}`, 'error');
  } finally {
    requesting = false;
    accessButton.disabled = Boolean(midi);
    accessButton.hidden = Boolean(midi);
    renderMidiStatus();
  }
}

const liveTip = el('live-tip');
const liveControl = liveTip.parentElement;
const connection = liveControl.closest('.connection');
function fitLiveTip() {
  const width = liveTip.offsetWidth;
  if (!width) return;
  const { left } = liveControl.getBoundingClientRect();
  const { right } = connection.getBoundingClientRect();
  liveTip.style.insetInlineStart = `${Math.min(0, right - left - width - 8)}px`;
}
function showLiveTip() {
  liveControl.removeAttribute('data-tip-dismissed');
  fitLiveTip();
}
liveControl.addEventListener('pointerenter', showLiveTip);
live.addEventListener('focus', showLiveTip);
window.addEventListener('resize', fitLiveTip);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && liveTip.offsetWidth) liveControl.setAttribute('data-tip-dismissed', '');
});

accessButton.addEventListener('click', connectMidi);
deviceSelect.addEventListener('change', () => {
  if (!midi) return;
  autoSelect = false;
  selectDevice(devices.find((pair) => pair.id === deviceSelect.value));
  refreshPorts();
});
document.addEventListener('visibilitychange', updatePause);
live.addEventListener('click', (event) => {
  // Programmatic activation can dispatch a trusted change event, but not a trusted click.
  if (!event.isTrusted) {
    event.preventDefault();
    return;
  }
  if (liveEnabled === live.checked) return;
  liveEnabled = live.checked;
  if (arming) {
    if (liveEnabled) {
      // An explicit cycle can grant one attempt, even before the probe is ready.
      if (arming.explicitOff && !session.writesEnabled) {
        arming.manualRequest = {};
        record(`Manual arming requested for ${selected.label}. Valid metronome and tempo reads are required.`, 'info');
      }
      arming.explicitOff = false;
    } else {
      arming.explicitOff = true;
      arming.manualRequest = undefined;
      session.setExperimental(false);
    }
  }
  // Restart regular reads and retry any static reads that previously failed.
  if (liveEnabled) lane?.refresh();
  updatePause();
});

reserveMidiStatusSpace();
if (!window.isSecureContext) {
  accessMessage = midiText.insecure;
  record(accessMessage, 'error');
} else if (typeof navigator.requestMIDIAccess !== 'function') {
  accessMessage = midiText.unsupported;
  record(accessMessage, 'error');
} else {
  void connectMidi();
}
render();
