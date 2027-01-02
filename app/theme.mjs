const scheme = document.querySelector('meta[name="color-scheme"]');
const key = scheme.dataset.storageKey;
const control = document.getElementById('theme-control');
const choices = control.querySelectorAll('input[type="radio"]');

let storage;
try {
  storage = window.localStorage;
} catch {
  // Storage may be blocked even though the theme can still change.
}

function apply(preference) {
  const explicit = preference === 'dark' || preference === 'light';
  scheme.content = explicit ? preference : 'light dark';
  const selected = explicit ? preference : 'system';
  for (const choice of choices) choice.checked = choice.value === selected;
}

for (const choice of choices) {
  const label = choice.labels[0];
  const resetTip = () => label.removeAttribute('data-tip-dismissed');
  label.addEventListener('pointerenter', resetTip);
  choice.addEventListener('focus', resetTip);
  // Clicking the tooltip itself should not activate its enclosing radio label.
  label.querySelector('.theme-tip').addEventListener('click', (event) => event.preventDefault());
}

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  for (const choice of choices) {
    const label = choice.labels[0];
    if (choice.matches(':focus-visible') || label.matches(':hover')) label.setAttribute('data-tip-dismissed', '');
  }
});

apply(scheme.content);
control.hidden = false;

control.addEventListener('change', ({ target }) => {
  const preference = target.value;
  apply(preference);
  try {
    if (preference === 'system') storage?.removeItem(key);
    else storage?.setItem(key, preference);
  } catch {
    // The chosen theme still applies for this page when storage is blocked.
  }
});
window.addEventListener('storage', (event) => {
  if ((event.key === key || event.key === null) && event.storageArea === storage) apply(event.newValue);
});
