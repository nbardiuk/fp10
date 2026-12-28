const scheme = document.querySelector('meta[name="color-scheme"]');
const key = scheme.dataset.storageKey;
const toggle = document.getElementById('dark-mode');
const system = matchMedia('(prefers-color-scheme: dark)');
let storage;
try {
  storage = window.localStorage;
} catch {
  // Storage may be blocked even though the theme can still change.
}

function apply(preference) {
  scheme.content = preference === 'dark' || preference === 'light' ? preference : 'light dark';
  toggle.checked = scheme.content === 'dark' || (scheme.content === 'light dark' && system.matches);
}

apply(scheme.content);
document.getElementById('theme-control').hidden = false;

system.addEventListener('change', () => apply(scheme.content));
toggle.addEventListener('change', () => {
  // Selecting the current system theme removes the override.
  const preference = toggle.checked === system.matches ? null : toggle.checked ? 'dark' : 'light';
  apply(preference);
  try {
    if (preference) storage?.setItem(key, preference);
    else storage?.removeItem(key);
  } catch {
    // The chosen theme still applies for this page when storage is blocked.
  }
});
window.addEventListener('storage', (event) => {
  if ((event.key === key || event.key === null) && event.storageArea === storage) apply(event.newValue);
});
