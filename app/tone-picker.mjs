const svgNamespace = 'http://www.w3.org/2000/svg';

function family(label) {
  if (/piano|harpsichord|clav|celesta/i.test(label)) return 'keys';
  if (/organ|accordion/i.test(label)) return 'organ';
  if (/guitar|bass/i.test(label)) return 'guitar';
  if (/strings|harp/i.test(label)) return 'strings';
  if (/choir|voice|scat/i.test(label)) return 'voice';
  if (/vibraphone|bell/i.test(label)) return 'bars';
  return 'generic';
}

function icon() {
  const svg = document.createElementNS(svgNamespace, 'svg');
  const glyph = document.createElementNS(svgNamespace, 'use');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(glyph);
  return {
    svg,
    setFamily(name) {
      glyph.setAttribute('href', `#tone-icon-${name}`);
    },
  };
}

function adjacentOption(buttons, current, key) {
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
  const forward = key === 'ArrowRight' || key === 'ArrowDown';
  const [start, end, track] = horizontal ? ['left', 'right', 'top'] : ['top', 'bottom', 'left'];
  const origin = current.getBoundingClientRect();
  let nearest;
  let distance = Infinity;
  for (const button of buttons) {
    const rect = button.getBoundingClientRect();
    if (Math.abs(rect[track] - origin[track]) > 0.5) continue;
    const gap = forward ? rect[start] - origin[end] : origin[start] - rect[end];
    if (gap < 0 || gap >= distance) continue;
    nearest = button;
    distance = gap;
  }
  return nearest;
}

function sectionEdgeOption(buttons, current, down) {
  const origin = current.getBoundingClientRect();
  return buttons
    .map((button) => {
      const { top, left } = button.getBoundingClientRect();
      return { button, row: down ? top : -top, distance: Math.abs(left - origin.left) };
    })
    .sort((a, b) => a.row - b.row || a.distance - b.distance)[0]?.button;
}

export function createTonePicker(dialog, catalogGroups) {
  const title = dialog.querySelector('h2');
  const toolbar = dialog.querySelector('.tone-groups');
  const byValue = new Map();
  let active;
  let tabStop;

  function setTabStop(button) {
    if (tabStop) tabStop.tabIndex = -1;
    tabStop = button;
    button.tabIndex = 0;
  }

  function toneOption({ value, label }) {
    const toneFamily = family(label);
    const button = document.createElement('button');
    const glyph = icon();
    const text = document.createElement('span');
    button.type = 'button';
    button.className = 'secondary tone-option';
    button.tabIndex = -1;
    button.setAttribute('aria-pressed', 'false');
    glyph.setFamily(toneFamily);
    text.textContent = label;
    button.append(glyph.svg, text);
    button.addEventListener('focus', () => setTabStop(button));
    button.addEventListener('click', () => {
      if (!active || active.trigger.disabled) return;
      const { selection, select } = active;
      dialog.close();
      if (value !== selection()) select(value);
    });
    byValue.set(value, { label, family: toneFamily, button });
    return button;
  }

  const buttonGroups = catalogGroups.map(({ label, options }, index) => {
    const group = document.createElement('section');
    const heading = document.createElement('h3');
    const grid = document.createElement('div');
    heading.id = `${dialog.id}-group-${index}`;
    heading.textContent = label;
    group.className = 'tone-group';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', heading.id);
    const buttons = options.map(toneOption);
    grid.className = 'tone-options';
    grid.style.setProperty('--tone-count', buttons.length);
    grid.append(...buttons);
    group.append(heading, grid);
    toolbar.append(group);
    return buttons;
  });
  const buttons = buttonGroups.flat();

  function markSelected(value) {
    const selected = byValue.get(value)?.button;
    for (const button of buttons) {
      const pressed = String(button === selected);
      if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
    }
    return selected ?? buttons[0];
  }

  toolbar.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const group = buttonGroups.findIndex((options) => options.includes(event.target));
    if (group < 0) return;
    let next;
    if (event.key === 'Home') next = buttons[0];
    else if (event.key === 'End') next = buttons.at(-1);
    else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      next = adjacentOption(buttonGroups[group], event.target, event.key);
      if (!next && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        const down = event.key === 'ArrowDown';
        const adjacentGroup = buttonGroups[group + (down ? 1 : -1)];
        if (adjacentGroup) next = sectionEdgeOption(adjacentGroup, event.target, down);
      }
    }
    if (!next) return;
    event.preventDefault();
    next.focus();
  });
  dialog.addEventListener('close', () => {
    if (!dialog.open) active = undefined;
  });

  return {
    bind(trigger, heading, select) {
      const glyph = icon();
      const text = document.createElement('span');
      text.id = `${trigger.id}-selection`;
      trigger.append(glyph.svg, text);
      trigger.setAttribute('aria-haspopup', 'dialog');
      trigger.setAttribute('aria-controls', dialog.id);
      trigger.setAttribute('aria-labelledby', `${heading.id} ${text.id}`);
      let value = null;
      trigger.addEventListener('click', () => {
        if (trigger.disabled || dialog.open) return;
        active = { trigger, select, heading, headingText: heading.textContent, selection: () => value };
        title.textContent = `Choose ${active.headingText}`;
        const initial = markSelected(value);
        setTabStop(initial);
        trigger.focus({ preventScroll: true });
        dialog.showModal();
        initial.focus();
      });
      return {
        render(next) {
          if (value === next) return;
          value = next;
          const choice = byValue.get(value);
          text.textContent = choice?.label ?? 'Choose a tone';
          glyph.setFamily(choice?.family ?? 'generic');
          if (dialog.open && active?.trigger === trigger) markSelected(value);
        },
      };
    },
    closeIfStale() {
      if (!dialog.open || !active) return false;
      if (!active.trigger.disabled && active.heading.textContent === active.headingText) return false;
      dialog.close();
      return true;
    },
  };
}
