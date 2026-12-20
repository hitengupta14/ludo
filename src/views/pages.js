import { rpc, session, signOut } from '../api.js';
import { avatar } from '../avatars.js';
import { createAccountDialog, PLAY, profileForm, signInDialog } from '../dialogs.js';
import { h, icon } from '../dom.js';
import { Board, ambient } from '../game/board.js';
import { actionButton, confirmDialog, formError, message, toast } from '../ui.js';

/** Level n starts at 50 * n * (n - 1) points. */
export function level(xp) {
  const n = Math.floor((1 + Math.sqrt(1 + (4 * xp) / 50)) / 2);
  const from = 50 * n * (n - 1), to = 50 * n * (n + 1);
  return { n, progress: (xp - from) / (to - from), left: to - xp };
}
const percent = (wins, games) => (games ? `${Math.round((wins / games) * 100)}%` : '0%');
const ordinal = (n) => ['', '1st', '2nd', '3rd', '4th'][n] ?? `${n}th`;
export const xpBar = (xp) => h('span.xp', { role: 'img', 'aria-label': `${level(xp).left} XP to the next level` }, h('i', { style: { width: `${level(xp).progress * 100}%` } }));

export function homeView() {
  let alive = true;
  const board = new Board();
  ambient(board, () => alive);
  const entry = (color, name, title, text, action) => h(`button.gate.${color}`, { type: 'button', onclick: () => action().catch((e) => toast(e.message, 'error')) },
    h('span.gate-face', icon(name), h('strong', title), h('span', text)));
  const el = h('div.home',
    h('div.home-copy',
      h('h1.wordmark', 'Ludo'),
      session.profile && h('a.me-card', { href: '#/profile' }, avatar(session.profile.avatar),
        h('span', h('strong', session.profile.display_name), h('span.me-level', `Level ${level(session.profile.xp).n}`, xpBar(session.profile.xp)))),
      h('p.lead', 'Race four tokens home before anyone else does. Play strangers, friends or bots, right in the browser.'),
      session.game && h('a.resume', { href: `#/room/${session.game.code}` }, h('strong', session.game.status === 'active' ? 'Your match is still going' : 'Your room is open'), h('span.button.primary', 'Return'))),
    h('div.gates', { role: 'group', 'aria-label': 'Ways to play' }, board.el,
      entry('red', 'globe', 'Play online', 'Meet a new table', PLAY.online),
      entry('green', 'friends', 'Friends', 'Open a private room', PLAY.friends),
      entry('blue', 'bot', 'Bots', 'Start right away', PLAY.bots),
      entry('yellow', 'key', 'Join', 'Enter a room code', PLAY.code)));
  return { el, destroy: () => { alive = false; } };
}

export async function leaderboardView() {
  const rows = await rpc('leaderboard');
  const el = rows.length ? h('div.page', h('h1', 'Leaderboard'), h('p.page-intro', 'Ranked by wins against other people. Matches against bots do not count.'),
    h('div.table-wrap', h('table.table', h('thead', h('tr', ['Place', 'Player', 'Wins', 'Played', 'Win rate'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', rows.map((r) => h('tr', { class: `${r.is_me ? 'is-me' : ''} place-${r.place}` },
        h('td', h('span.place', String(r.place))),
        h('td', h('span.who', avatar(r.avatar), h('span', h('strong', r.name, r.is_me && ' (you)'), h('small', `Level ${level(r.xp).n}`)))),
        h('td', String(r.wins)), h('td', String(r.games)), h('td', percent(r.wins, r.games))))))))
    : h('div.page', message('No winners yet', 'Finish a match against another person to open the leaderboard.', h('button.button.primary', { type: 'button', onclick: PLAY.online }, 'Play online')));
  return { el };
}

export async function historyView() {
  const rows = await rpc('history');
  const date = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const el = rows.length ? h('div.page', h('h1', 'Match history'), h('p.page-intro', 'Your last 30 matches.'),
    h('ul.matches', rows.map((m) => h('li', { class: m.rank === 1 ? 'won' : '' },
      h('strong.result', m.left_early ? 'Left' : m.rank === 1 ? 'Won' : ordinal(m.rank)),
      h('span.faces', m.players.map((p) => h(`span.face-chip.${p.color}`, { title: `${ordinal(p.rank)}: ${p.name}` }, avatar(p.avatar)))),
      h('span.match-info', h('span', m.players.map((p) => p.name).join(', ')),
        h('small', `${date.format(new Date(m.finished_at))}, ${Math.max(1, Math.round(m.duration_seconds / 60))} min, ${m.captures} captured${m.online ? '' : ', against bots'}`)),
      h('span.gain', `+${m.xp} XP`)))))
    : h('div.page', message('No matches yet', 'Every match you finish is listed here.', h('button.button.primary', { type: 'button', onclick: PLAY.bots }, 'Play against bots')));
  return { el };
}

export function profileView() {
  const el = h('div.page.profile');
  const draw = () => {
    const p = session.profile, user = session.user;
    const stat = (value, label) => h('div', h('dd', String(value)), h('dt', label));
    el.replaceChildren(
      h('h1', p ? p.display_name : 'Your profile'),
      p && h('section.panel.level', h('div.level-badge', avatar(p.avatar), h('strong', `Level ${level(p.xp).n}`)), h('div', xpBar(p.xp), h('p', `${level(p.xp).left} XP to level ${level(p.xp).n + 1}`))),
      p && h('dl.stats', stat(p.wins, 'Wins online'), stat(p.games, 'Played online'), stat(percent(p.wins, p.games), 'Win rate'),
        stat(`${p.bot_wins} of ${p.bot_games}`, 'Won against bots'), stat(p.captures, 'Tokens captured')),
      h('section.panel', h('h2', 'Name and avatar'), profileForm({ submit: 'Save', onDone: () => { toast('Profile saved.'); draw(); } })),
      h('section.panel', h('h2', 'Account'), formError(), ...(user.is_anonymous
        ? [h('p', user.new_email ? `Open the link we sent to ${user.new_email} to finish creating your account.` : 'You are playing as a guest. Your progress exists only in this browser until you create an account.'),
          h('div.actions', h('button.button.primary', { type: 'button', onclick: createAccountDialog }, 'Create account'), h('button.button.quiet', { type: 'button', onclick: signInDialog }, 'Sign in'))]
        : [h('p', `Signed in as ${user.email}.`), h('div.actions', actionButton('Sign out', 'quiet', async () => {
          if (session.game) confirmDialog('Sign out now?', 'You have an unfinished match. Your seat will play by itself.', 'Sign out', signOut); else await signOut();
        }))])));
  };
  draw();
  addEventListener('session', draw);
  return { el, destroy: () => removeEventListener('session', draw) };
}
