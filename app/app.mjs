import { PianoSession } from './piano.mjs';
import { settings } from './settings.mjs';
import { LiveLane } from './live.mjs';
import { matchDevices } from './devices.mjs';

const el = (id) => document.getElementById(id);
const accessButton = el('access');
const deviceSelect = el('midi-device');
const live = el('live');
const controls = new Map();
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
const pollKeys = [
  ...new Set(['volume', 'metronome', 'tempo', 'mode', 'tone', 'setup', 'map', ...Object.keys(settings)]),
];
let midi, selected, session, lane, arming;
let devices = [];
let matchedIds = new Set();
let requesting = false;
let autoSelect = true;
let liveEnabled = true;
const safetyTarget = '#live, label[for="live"], #midi-device';
let safetyPress = false;
let rangePress;
document.addEventListener(
  'pointerdown',
  (event) => {
    safetyPress = Boolean(event.target.closest?.(safetyTarget));
    rangePress = event.target.closest?.('input[type="range"]')?.closest('.numeric-editor');
  },
  true,
);
for (const event of ['pointerup', 'pointercancel']) {
  document.addEventListener(
    event,
    () => {
      safetyPress = false;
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

function edit(key, spec, input, delay = 0) {
  if (input.disabled || !lane || lane.paused) return;
  const value = spec.switchControl
    ? Number(input.checked)
    : spec.options && input.value !== ''
      ? Number(input.value)
      : input.valueAsNumber;
  if (!spec.encode(value)) {
    record(`${spec.label}: invalid value. Nothing sent.`, 'warn');
    render();
    return;
  }
  // Recommitting the displayed value should not send another MIDI write.
  if (
    (input.type === 'number' || input.type === 'range') &&
    value === (lane.pendingValue(key) ?? session.reading(key)?.value)
  ) {
    render();
    return;
  }
  lane.edit(key, value, delay);
}

function numericEditor(key, spec, row, label) {
  const { draft } = row;
  const { min, max, step } = spec;
  Object.assign(draft, { type: 'number', min, max, step });
  const slider = make('input', { id: key === 'volume' ? key : `${key}-range`, type: 'range', min, max, step });
  if (key === 'volume') {
    draft.id = `${key}-exact`;
    label.htmlFor = slider.id;
    draft.setAttribute('aria-label', `${label.textContent} exact value`);
  } else {
    slider.setAttribute('aria-label', `${label.textContent} range`);
  }
  const limits = make('div', { className: 'range-limits' });
  limits.setAttribute('aria-hidden', 'true');
  limits.append(make('span', { textContent: String(min) }), make('span', { textContent: String(max) }));
  const track = make('div', { className: 'range-track' });
  track.append(slider);
  const range = make('div', { className: 'range-editor' });
  range.append(track, limits);
  const editor = make('div', { className: 'numeric-editor' });
  editor.append(range, draft);
  Object.assign(row, { slider, track });

  const commit = (keepInvalid = false) => {
    if (!row.dirty) return;
    row.dirty = keepInvalid && !spec.encode(draft.valueAsNumber);
    edit(key, spec, draft);
  };
  slider.addEventListener('input', () => {
    row.dirty = false;
    edit(key, spec, slider, 120);
  });
  slider.addEventListener('change', () => lane?.flush(key));
  draft.addEventListener('focus', () => {
    safetyPress = false;
  });
  draft.addEventListener('input', () => {
    row.dirty = true;
  });
  editor.addEventListener('focusout', (event) => {
    const target = event.relatedTarget;
    // Switching to the paired slider must not send the old exact draft first.
    if (rangePress === editor || (target instanceof Node && editor.contains(target))) return;
    const choosingMode = spec.needsMode !== undefined && target?.closest?.('.mode-buttons');
    if (safetyPress || target?.closest?.(safetyTarget) || choosingMode) row.dirty = false;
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
      if (draft.disabled || !spec.encode(before)) return;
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
  } else {
    const field = make('div', { className: 'field' });
    const label = make('label', { htmlFor: key });
    label.append(heading);
    if (spec.unit) label.append(` (${spec.unit})`);
    title.append(label);
    const draft = make(spec.options && !spec.switchControl ? 'select' : 'input', { id: key });
    row.draft = draft;
    let editor = draft;
    if (spec.switchControl) {
      draft.type = 'checkbox';
      // Metronome uses the native mixed state until a value is known.
      if (key !== 'metronome') draft.setAttribute('switch', '');
      label.className = 'check';
      label.prepend(draft);
      editor = undefined;
      draft.addEventListener('change', () => edit(key, spec, draft));
    } else if (spec.options) {
      const appendOptions = (parent, options) => {
        parent.append(...options.map(({ label, value }) => new Option(label, value)));
      };
      if (spec.optionGroups) {
        for (const { label, options } of spec.optionGroups) {
          const group = make('optgroup', { label });
          appendOptions(group, options);
          draft.append(group);
        }
      } else {
        appendOptions(draft, spec.options);
      }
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

function record(message, level = 'debug') {
  console[level](`[FP-10] ${message}`);
}

function labelMainTone(inSplit) {
  const heading = controls.get('tone').heading;
  const label = inSplit ? 'Upper Tone' : keyboardLabels.tone;
  if (heading.textContent === label) return false;
  heading.textContent = label;
  return true;
}

function normalWriteBlock() {
  if (session.writesEnabled) return;
  const cycle = 'Turn Live reads and writes off, then on';
  if (arming.attempted && !arming.manualRequest) {
    return `The previous arm attempt failed or verification was lost. ${cycle} to retry for this device.`;
  }
  if (!session.canEnable) return 'Waiting for valid metronome and tempo reads.';
  if (arming.manualRequest || trustedDevice(session)) return;
  if (!session.reading('setup')) return 'Waiting for the piano setup to check automatic arming.';
  const needs = session.fp10Setup ? 'a uniquely matched MIDI pair' : 'a confirmed FP-10 setup';
  return `automatic arming requires ${needs}. ${cycle} to arm this device.`;
}

function reportWriteBlocks(settingBlocks) {
  const normalBlock = normalWriteBlock();
  if (normalBlock !== arming.normalBlock) {
    arming.normalBlock = normalBlock;
    if (normalBlock) record(`Remote writes locked: ${normalBlock}`, 'info');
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

function render() {
  const paused = !lane || lane.paused;
  const settingBlocks = new Map();

  const mode = settledMode();
  const focused = document.activeElement;
  const focusedCard = focused?.closest('.control');
  const requestedMode = lane?.pendingValue('mode');
  const displayMode = requestedMode ?? session?.reading('mode')?.value;
  const hideTone = displayMode === undefined;
  for (const [key, row] of controls) {
    const spec = settings[key];
    const block = paused || session.writeBlock(key);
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
    const actual = inactive ? undefined : session?.reading(key);
    const pending = !inactive && lane?.pending(key);
    row.showApplying(pending ? `Applying ${row.heading.textContent}` : '');
    if (paused || inactive) row.dirty = false;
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
      row.slider.disabled = row.draft.disabled || !known;
      row.track.toggleAttribute('data-unknown', !known);
      if (known && row.slider.valueAsNumber !== value) row.slider.value = value;
      const description = known ? `${value}${spec.unit ? ` ${spec.unit}` : ''}` : 'Not read';
      if (row.slider.getAttribute('aria-valuetext') !== description)
        row.slider.setAttribute('aria-valuetext', description);
      const exact = known ? String(value) : '';
      if (!row.dirty && row.draft.value !== exact) row.draft.value = exact;
    } else if (key === 'metronome') {
      const value = lane?.pendingValue(key) ?? actual?.value;
      row.draft.indeterminate = value === undefined;
      row.draft.checked = value === 1;
    } else if (!pending) {
      if (spec.switchControl) row.draft.checked = recognized && actual.value === 1;
      else if (spec.options && !recognized) row.draft.selectedIndex = -1;
      else row.draft.value = recognized ? actual.value : '';
    }
    // Discard drafts and disable inactive editors before hiding a focused card.
    const hidden = !modeApplies(key, displayMode) || (key === 'tone' && hideTone);
    if (row.card.hidden !== hidden) row.card.hidden = hidden;
  }
  const relabeledTone = !hideTone && labelMainTone(displayMode === 1);
  if (!paused) reportWriteBlocks(settingBlocks);
  if (
    focusedCard?.hidden ||
    (relabeledTone && focusedCard === controls.get('tone').card) ||
    (focusedCard === controls.get('mode').card && focused.disabled)
  ) {
    const { choices } = controls.get('mode');
    const target = choices.find(({ value }) => value === displayMode)?.button;
    (target && !target.disabled ? target : el('keyboard-group')).focus();
  }
}

function resetEdits() {
  for (const row of controls.values()) {
    row.dirty = false;
    if (row.draft === document.activeElement || row.slider === document.activeElement) document.activeElement.blur();
  }
}

function updatePause() {
  if (!lane) return;
  const paused = !liveEnabled || document.hidden;
  if (paused !== lane.paused) {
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
    const slots = pollKeys.map((key) => ({
      key,
      period: 1_000,
      static: key === 'setup' || key === 'map',
    }));
    lane = new LiveLane(slots, {
      read: async (key, maySend) => {
        const previousMode = piano.reading('mode')?.value;
        try {
          await piano.poll(key, maySend);
        } finally {
          if ((key === 'setup' || key === 'map') && piano.reading('setup') && piano.reading('map')) {
            if (piano.compatibleSetup) record('FP-10 setup family CF15C, map 01 confirmed.', 'info');
            else record('Advanced write compatibility not confirmed.', 'warn');
          }
        }
        if (key === 'mode' && piano === session && piano.reading('mode')?.value !== previousMode) lane.readSoon('tone');
      },
      write: async (key, value, maySend) => {
        let result;
        let reported = false;
        try {
          result = await piano.apply(key, value, maySend, (error) => {
            reported = true;
            const device =
              piano === session ? '' : `Previous device (${next.label}), ${settings[key].label} write unconfirmed: `;
            record(`${device}${error.message}`, 'error');
          });
        } catch (error) {
          // Sent failures are already logged, independent of the lane epoch.
          if (reported) return;
          throw error;
        }
        if (result && piano === session) {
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
        (key !== 'tone' || settledMode() !== undefined) && modeApplies(key, settledMode()) && !piano.writeBlock(key),
      applicable: (key) => modeApplies(key, piano.reading('mode')?.value),
      changed: () => {
        if (piano !== session) return;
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
}

async function connectMidi() {
  if (requesting || midi) return;
  requesting = accessButton.disabled = true;
  record('Requesting MIDI SysEx permission.', 'info');
  try {
    const granted = await navigator.requestMIDIAccess({ sysex: true });
    if (!granted.sysexEnabled) {
      record('MIDI access did not include SysEx.', 'warn');
      return;
    }
    midi = granted;
    midi.addEventListener('statechange', refreshPorts);
    record('MIDI SysEx access granted.', 'info');
    refreshPorts();
  } catch (error) {
    record(`MIDI SysEx access failed (${error.name}): ${error.message}`, 'error');
  } finally {
    requesting = false;
    accessButton.disabled = Boolean(midi);
    accessButton.hidden = Boolean(midi);
  }
}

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

render();
if (!window.isSecureContext) {
  record('Web MIDI requires a secure context (localhost or HTTPS).', 'error');
} else if (typeof navigator.requestMIDIAccess !== 'function') {
  record('Web MIDI is unavailable in this browser.', 'error');
} else {
  void connectMidi();
}
