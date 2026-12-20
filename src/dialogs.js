import { createAccount, requestPasswordReset, rpc, saveProfile, session, setPassword, signIn } from './api.js';
import { AVATARS, avatar } from './avatars.js';
import { h } from './dom.js';
import { setSetting, settings } from './settings.js';
import { choice, field, form, openDialog, toast, toggle } from './ui.js';

const go = (code) => { location.hash = `#/room/${code}`; };

export function profileForm({ submit, onDone }) {
  let picked = session.profile?.avatar ?? AVATARS[Math.floor(Math.random() * AVATARS.length)];
  return form([
    field('Name', { name: 'name', maxlength: '18', autocomplete: 'nickname', value: session.profile?.display_name ?? '', placeholder: 'What should others call you?' }),
    h('fieldset.avatars', h('legend', 'Avatar'), AVATARS.map((id) => h('label', { title: id },
      h('input', { type: 'radio', name: 'avatar', value: id, checked: id === picked, 'aria-label': id, onchange: () => { picked = id; } }), avatar(id)))),
  ], { submit, onSubmit: async (el) => { await saveProfile(el.elements.name.value, picked); onDone(); } });
}
/** Resolves to true once the player has a name. */
export function ensureProfile() {
  if (session.profile) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    openDialog({ title: 'Who is playing?', body: (close) => profileForm({ submit: 'Continue', onDone: () => { done = true; close(); } }), onClose: () => resolve(done) });
  });
}

const DEFAULT_RULES = { turn_seconds: 30, blocks: true, capture_bonus: true, home_bonus: true };
function rulesFields(rules) {
  return [choice('Time per turn', [[15, '15 s'], [30, '30 s'], [60, '60 s']], rules.turn_seconds, (v) => { rules.turn_seconds = v; }),
    h('details.more', h('summary', 'House rules'),
      toggle('Blocks', rules.blocks, (v) => { rules.blocks = v; }, 'Two tokens of one player stop everyone else.'),
      toggle('Roll again after a capture', rules.capture_bonus, (v) => { rules.capture_bonus = v; }),
      toggle('Roll again after reaching home', rules.home_bonus, (v) => { rules.home_bonus = v; }))];
}
const create = async (count, bots, rules) => go((await rpc('create_room', { p_player_count: count, p_bot_count: bots, p_rules: rules })).code);

export const PLAY = {
  async online() {
    if (!await ensureProfile()) return;
    let count = 2;
    openDialog({ title: 'Play online', body: (close) => form([
      h('p', 'Sit down with whoever else is looking for a table.'),
      choice('Players', [[2, '2'], [3, '3'], [4, '4']], count, (v) => { count = v; }),
    ], { submit: 'Find players', onSubmit: async () => { const room = await rpc('quick_match', { p_player_count: count }); close(); go(room.code); } }) });
  },
  async friends() {
    if (!await ensureProfile()) return;
    const rules = { ...DEFAULT_RULES };
    let count = 2, bots = 0;
    const botsSlot = h('div');
    const drawBots = () => {
      bots = Math.min(bots, count - 2);
      botsSlot.replaceChildren(...(count > 2 ? [choice('Seats for bots', Array.from({ length: count - 1 }, (_, i) => [i, i ? String(i) : 'None']), bots, (v) => { bots = v; })] : []));
    };
    drawBots();
    openDialog({ title: 'Play with friends', body: (close) => form([
      choice('Players', [[2, '2'], [3, '3'], [4, '4']], count, (v) => { count = v; drawBots(); }), botsSlot, rulesFields(rules),
    ], { submit: 'Create room', onSubmit: async () => { await create(count, bots, rules); close(); } }) });
  },
  async bots() {
    if (!await ensureProfile()) return;
    const rules = { ...DEFAULT_RULES };
    let bots = 1;
    openDialog({ title: 'Play against bots', body: (close) => form([
      choice('Opponents', [[1, '1'], [2, '2'], [3, '3']], bots, (v) => { bots = v; }), rulesFields(rules),
    ], { submit: 'Start match', onSubmit: async () => { await create(bots + 1, bots, rules); close(); } }) });
  },
  async code() {
    if (!await ensureProfile()) return;
    openDialog({ title: 'Join a room', body: (close) => {
      const el = form([field('Room code', { name: 'code', class: 'code-input', maxlength: '6', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'ABC234',
        oninput: (event) => { event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); } }, 'Six letters and numbers from the person who invited you.')],
      { submit: 'Join room', onSubmit: async (f) => {
        const code = f.elements.code.value;
        if (code.length !== 6) throw Object.assign(new Error('A room code has six characters.'), { kind: 'game' });
        await rpc('join_room', { p_room_code: code });
        close(); go(code);
      } });
      return el;
    } });
  },
};

export function settingsDialog() {
  openDialog({ title: 'Settings', body: [
    toggle('Sound', !settings.muted, (v) => setSetting('muted', !v)),
    h('label.toggle', h('span', 'Volume'), h('input', { type: 'range', min: '0', max: '1', step: '0.05', value: String(settings.volume), oninput: (e) => setSetting('volume', Number(e.target.value)) })),
    toggle('Move for me when there is only one choice', settings.autoMove, (v) => setSetting('autoMove', v)),
    toggle('Reduce motion', settings.calm, (v) => setSetting('calm', v)),
  ] });
}

export function rulesDialog(rules = DEFAULT_RULES) {
  openDialog({ title: 'How to play', body: h('ul.rules',
    h('li', 'Roll a six to bring a token out of your yard.'),
    h('li', 'Move clockwise around the board, then up your own coloured lane. You need the exact number to reach home.'),
    h('li', 'Land on an opponent to send that token back to its yard. Star and start squares are safe.'),
    rules.blocks && h('li', 'Two tokens of one player on a square form a block. Nobody else can land on it or pass it.'),
    h('li', `You roll again after a six${rules.capture_bonus ? ', a capture' : ''}${rules.home_bonus ? ', or bringing a token home' : ''}. A third six in a row ends your turn.`),
    h('li', `If your ${rules.turn_seconds} seconds run out, the turn is played for you. Miss two turns and your seat plays by itself until you return.`),
    h('li', 'The first to bring all four tokens home wins.')) });
}

// ------------------------------------------------------------- account --

const email = (value = '') => field('Email', { name: 'email', type: 'email', autocomplete: 'email', value });
const password = (autocomplete, hint) => field('Password', { name: 'password', type: 'password', autocomplete, minlength: '8' }, hint);
function checkPassword(value) { if (value.length < 8) throw Object.assign(new Error('Use at least 8 characters.'), { kind: 'game' }); }

export function createAccountDialog() {
  openDialog({ title: 'Create an account', body: (close) => [form([
    h('p', 'Keep your name, level and match history, and use them on any device.'),
    email(), password('new-password', 'At least 8 characters.'),
  ], { submit: 'Create account', onSubmit: async (f) => {
    checkPassword(f.elements.password.value);
    await createAccount(f.elements.email.value.trim(), f.elements.password.value);
    close();
    toast(session.user.is_anonymous ? 'Open the link we emailed you to finish.' : 'Account created.');
  } }), h('button.link', { type: 'button', onclick: () => { close(); signInDialog(); } }, 'I already have an account')] });
}
export function signInDialog() {
  const hasProgress = session.user?.is_anonymous && session.profile && (session.profile.games || session.profile.bot_games);
  openDialog({ title: 'Sign in', body: (close) => [form([
    hasProgress && h('p.warning', 'Signing in replaces the guest progress in this browser.'),
    email(), password('current-password'),
  ], { submit: 'Sign in', onSubmit: async (f) => {
    await signIn(f.elements.email.value.trim(), f.elements.password.value);
    close(); toast('Signed in.');
  } }), h('button.link', { type: 'button', onclick: () => { close(); resetDialog(); } }, 'Forgot your password?')] });
}
function resetDialog() {
  openDialog({ title: 'Reset your password', body: (close) => form([email()], { submit: 'Email me a link', onSubmit: async (f) => {
    await requestPasswordReset(f.elements.email.value.trim());
    close(); toast('If that account exists, a reset link is on its way.');
  } }) });
}
export function newPasswordDialog() {
  openDialog({ title: 'Choose a new password', body: (close) => form([password('new-password', 'At least 8 characters.')], { submit: 'Save password', onSubmit: async (f) => {
    checkPassword(f.elements.password.value);
    await setPassword(f.elements.password.value);
    close(); toast('Password saved.');
  } }) });
}
