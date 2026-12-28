import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchDevices } from '../../app/devices.mjs';

const port = (id, name, manufacturer = '', state = 'connected') => ({ id, name, manufacturer, state });
const ids = (result) => result.pairs.map(({ input, output }) => [input.id, output.id]);

test('matches Bluetooth with no manufacturer and prefers explicit FP-10 over other complete pairs', () => {
  const result = matchDevices(
    [
      port('ble-rx', 'Roland FP‑10 MIDI IN'),
      port('keys-rx', 'Other Keys'),
      port('rol-rx', 'Digital Piano', 'Roland Corporation'),
    ],
    [
      port('ble-tx', 'FP-10 MIDI OUT'),
      port('keys-tx', 'Other Keys'),
      port('rol-tx', 'Digital Piano', 'Roland'),
      port('incomplete', 'Unrelated mixer'),
    ],
  );
  assert.deepEqual(
    new Set(ids(result).map((x) => x.join('/'))),
    new Set(['rol-rx/rol-tx', 'keys-rx/keys-tx', 'ble-rx/ble-tx']),
  );
  assert.equal(result.automatic.input.id, 'ble-rx');
  assert.equal(result.unmatched, 1);
  assert.match(result.automatic.label, /FP.10.*IN.*OUT/i);
});

test('retains the Windows direction/port number discriminator, independent of order and IDs', () => {
  const result = matchDevices(
    [port('A', 'MIDIIN2 (Roland Digital Piano)'), port('B', 'Roland Digital Piano')],
    [port('C', 'Roland Digital Piano'), port('D', 'MIDIOUT2 (Roland Digital Piano)')],
  );
  assert.deepEqual(new Set(ids(result).map((x) => x.join('/'))), new Set(['A/D', 'B/C']));
  assert.equal(result.automatic, undefined);
});

test('duplicates, incompatible metadata and incomplete ports never form guessed pairs', () => {
  const result = matchDevices(
    [
      port('A', 'FP-10'),
      port('B', 'FP-10'),
      port('Z', 'Aux Keys', 'Acme'),
      port('old', 'Other Keys', '', 'disconnected'),
      port('generic-in', 'MIDI Port'),
    ],
    [
      port('A', 'FP-10'),
      port('B', 'FP-10'),
      port('W', 'Aux Keys', 'Other maker'),
      port('other-out', 'Other Keys'),
      port('generic-out', 'MIDI Port'),
    ],
  );
  assert.deepEqual(ids(result), []);
  assert.equal(result.automatic, undefined);
  assert.equal(result.ambiguous, true);
  assert.equal(result.unmatched, 9);
});

test('one strongly identified Roland fallback can auto-select; an incomplete explicit FP-10 prevents fallback', () => {
  const inputs = [port('r-i', 'Roland Digital Piano'), port('a-i', 'Other Keys')];
  const outputs = [port('r-o', 'Roland Digital Piano'), port('a-o', 'Other Keys')];
  assert.equal(matchDevices(inputs, outputs).automatic.input.id, 'r-i');
  const blocked = matchDevices([...inputs, port('fp-i', 'FP-10')], outputs);
  assert.equal(blocked.automatic, undefined);
  assert.equal(blocked.pairs.length, 2);
});

test('transport qualifiers distinguish two FP-10 pairs; neither is selected blindly', () => {
  const result = matchDevices(
    [port('usb-in', 'FP-10 MIDI In (USB)'), port('ble-in', 'FP-10 MIDI In (BLE)')],
    [port('ble-out', 'FP-10 MIDI Out (Bluetooth)'), port('usb-out', 'FP-10 MIDI Out (USB)')],
  );
  assert.deepEqual(new Set(ids(result).map((x) => x.join('/'))), new Set(['usb-in/usb-out', 'ble-in/ble-out']));
  assert.equal(result.automatic, undefined);
  assert.equal(new Set(result.pairs.map((pair) => pair.label)).size, 2);
});
