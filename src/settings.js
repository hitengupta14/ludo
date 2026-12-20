const KEY = 'ludo.settings';
const DEFAULTS = { muted: false, volume: 0.7, autoMove: true, calm: false };

function read() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch (error) {
    console.warn('Saved settings could not be read; using defaults.', error);
    return { ...DEFAULTS };
  }
}
/** Preferences for this browser. They never affect game rules. */
export const settings = read();
export function setSetting(key, value) {
  settings[key] = value;
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch (error) { console.warn('Settings could not be saved.', error); }
  document.documentElement.classList.toggle('calm', settings.calm);
  window.dispatchEvent(new CustomEvent('settings'));
}
document.documentElement.classList.toggle('calm', settings.calm);
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
export const calm = () => settings.calm || reduced.matches;
