const normalize = (value) =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
const roland = /^roland(?: corporation| corp\.?)?$/;
const fp10 = /\bfp[ -]?10\b/;
const genericWords = new Set(
  'usb bluetooth ble digital midi port device interface keyboard piano synth in out input output'.split(' '),
);
const generic = (name) => name.split(/[ -]+/).every((word) => genericWords.has(word) || /^\d+$/.test(word));

function endpoint(port, direction) {
  let name = normalize(port.name);
  let maker = normalize(port.manufacturer);
  if (roland.test(maker)) maker = 'roland';
  const wrapped = /^midi\s*(in|out)\s*(\d*)\s*\((.+)\)$/.exec(name);
  const ordinal = wrapped?.[2] ?? '';
  if (wrapped) name = wrapped[3];
  const transport = /\s*\((bluetooth|ble|usb)\)$/.exec(name);
  if (transport) name = name.slice(0, transport.index).trim();
  const suffix = /(?:[\s:_-]+(?:midi\s+)?(input|output|in|out)|\s*\((?:midi\s+)?(input|output|in|out)\))$/.exec(name);
  const opposite = direction === 'in' ? /^(out|output)$/ : /^(in|input)$/;
  const usable = !opposite.test(wrapped?.[1] ?? '') && !opposite.test(suffix?.[1] ?? suffix?.[2] ?? '');
  if (suffix) name = name.slice(0, suffix.index);
  const hasRolandName = /^roland(?: |$)/.test(name);
  if (!maker && hasRolandName) maker = 'roland';
  name = name.replace(/^roland\s+/, '').replace(fp10, 'fp-10');
  if (fp10.test(name)) name = name.replace(/ midi$/, '');
  const route = transport?.[1] === 'ble' ? 'bluetooth' : (transport?.[1] ?? '');
  return {
    port,
    name,
    maker,
    ordinal,
    route,
    usable,
    fp10: fp10.test(name),
    roland: maker === 'roland' || hasRolandName,
  };
}

function compatible(a, b) {
  return (
    a.usable &&
    b.usable &&
    a.name &&
    a.name === b.name &&
    a.ordinal === b.ordinal &&
    a.route === b.route &&
    !(a.maker && b.maker && a.maker !== b.maker) &&
    (!generic(a.name) || (a.maker && a.maker === b.maker))
  );
}

function label(port) {
  const name = port.name?.trim() || 'Unnamed port';
  const maker = port.manufacturer?.trim();
  return maker && !normalize(name).startsWith(normalize(maker)) ? `${maker} — ${name}` : name;
}

// Port IDs identify dropdown choices, not matching evidence. Require mutual
// uniqueness so duplicate names cannot pair by array order or a coincident ID.
export function matchDevices(inputs, outputs) {
  const connected = (ports, direction) =>
    Array.from(ports)
      .filter((port) => port.state === 'connected')
      .map((port) => endpoint(port, direction));
  const incoming = connected(inputs, 'in');
  const outgoing = connected(outputs, 'out');
  const matches = new Map(incoming.map((a) => [a, outgoing.filter((b) => compatible(a, b))]));
  const counts = new Map(outgoing.map((b) => [b, 0]));
  for (const choices of matches.values()) {
    for (const b of choices) counts.set(b, counts.get(b) + 1);
  }
  const pairs = [];
  for (const [a, choices] of matches) {
    if (choices.length !== 1 || counts.get(choices[0]) !== 1) continue;
    const [b] = choices;
    const inputLabel = label(a.port),
      outputLabel = label(b.port);
    pairs.push({
      id: JSON.stringify([a.port.id, b.port.id]),
      input: a.port,
      output: b.port,
      label: inputLabel === outputLabel ? inputLabel : `${inputLabel} ↔ ${outputLabel}`,
      fp10: a.fp10 && b.fp10,
      roland: a.roland || b.roland,
    });
  }
  pairs.sort((a, b) => a.label.localeCompare(b.label));
  const endpoints = [...incoming, ...outgoing];
  const modelClaims = endpoints.filter((port) => port.fp10);
  const rolandClaims = endpoints.filter((port) => port.roland);
  const explicit = pairs.filter((pair) => pair.fp10);
  const fallback = pairs.filter((pair) => pair.roland);
  let automatic;
  if (explicit.length === 1 && modelClaims.length === 2) automatic = explicit[0];
  else if (
    !modelClaims.length &&
    fallback.length === 1 &&
    rolandClaims.every(({ port }) => port === fallback[0].input || port === fallback[0].output)
  )
    automatic = fallback[0];
  const ambiguous =
    Array.from(matches.values()).some((choices) => choices.length > 1) ||
    Array.from(counts.values()).some((count) => count > 1);
  return { pairs, automatic, ambiguous, unmatched: endpoints.length - 2 * pairs.length };
}
