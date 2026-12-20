/**
 * h('button.primary', { type: 'button', onclick }, 'Text', child)
 * Strings always become text nodes, so player names can never inject markup.
 * @returns {any}
 */
export function h(tag, props, ...children) {
  if (props instanceof Node || typeof props !== 'object' || Array.isArray(props)) { children.unshift(props); props = null; }
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className += ` ${value}`;
    else if (key === 'style') for (const [k, v] of Object.entries(value)) el.style.setProperty(k, v);
    else if (key === 'value' || key === 'checked' || key === 'disabled') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(3).filter((c) => c != null && c !== false));
  return el;
}

/** For constant markup in this repository only. Never pass user data. @returns {any} */
export function svg(markup) {
  const t = document.createElement('template');
  t.innerHTML = markup;
  return t.content.firstElementChild;
}

export const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const ICONS = {
  trophy: '<path d="M7 4h10v5a5 5 0 0 1-10 0zM7 5H4v1a4 4 0 0 0 4 4M17 5h3v1a4 4 0 0 1-4 4M12 14v3M8 20h8M9.5 20c0-2 1-3 2.500-3s2.500 1 2.500 3"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.500-5.800L4 8.500M4 4v4.500h4.500M12 8v4.500l3 2"/>',
  settings: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.500"/><circle cx="8" cy="17" r="2.500"/>',
  sound: '<path d="M4 9.500v5h3.500L12 18V6L7.500 9.500zM15.500 9a4 4 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11"/>',
  mute: '<path d="M4 9.500v5h3.500L12 18V6L7.500 9.500zM16 10l4 4M20 10l-4 4"/>',
  globe: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c5 5 5 11 0 16M12 4c-5 5-5 11 0 16"/>',
  friends: '<circle cx="9" cy="9" r="3.200"/><path d="M3.500 19c.5-3.500 2.500-5 5.500-5s5 1.500 5.500 5M15.500 6.200a3 3 0 0 1 0 5.600M17.500 14.500c2 .6 3 2 3.200 4.500"/>',
  bot: '<rect x="5" y="8" width="14" height="10" rx="3"/><path d="M12 8V4.500M9.500 12v1.500M14.500 12v1.500M3 12v3M21 12v3"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l2.500 2.500"/>',
  copy: '<rect x="8" y="8" width="11" height="12" rx="2"/><path d="M15 8V5a1 1 0 0 0-1-1H6a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h2"/>',
  share: '<path d="M12 15V4M8 7.500L12 4l4 3.500M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  leave: '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9"/>',
  smile: '<circle cx="12" cy="12" r="8.500"/><path d="M8.500 14c1.800 2.600 5.200 2.600 7 0M9 9.500v.5M15 9.500v.5"/>',
  help: '<circle cx="12" cy="12" r="8.500"/><path d="M9.700 9.700a2.400 2.400 0 1 1 3.500 2.100c-.8.500-1.200 1-1.200 1.900M12 16.500v.2"/>',
  home: '<path d="M4 11l8-7 8 7M6 9.500V20h12V9.500M10 20v-5h4v5"/>',
  crown: '<path d="M4 8l4 4 4-7 4 7 4-4-1.500 10h-13z"/>',
};
export const icon = (name) => svg(`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`);
