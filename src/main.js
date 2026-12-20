import { onPasswordRecovery, refreshMe, session, startSession } from './api.js';
import { avatar } from './avatars.js';
import { newPasswordDialog, settingsDialog } from './dialogs.js';
import { h, icon } from './dom.js';
import { closeDialogs, loading, message, toast } from './ui.js';
import { historyView, homeView, leaderboardView, profileView } from './views/pages.js';
import { roomView } from './views/room.js';

const view = document.getElementById('view'), nav = document.getElementById('nav');
let current, navigation = 0;

function drawNav(path) {
  const link = (href, name, label) => h('a', { href: `#${href}`, 'aria-current': path === href && 'page' }, typeof name === 'string' ? icon(name) : name, h('span', label));
  nav.replaceChildren(link('/', 'home', 'Play'), link('/leaderboard', 'trophy', 'Leaderboard'), link('/history', 'history', 'History'),
    link('/profile', session.profile ? avatar(session.profile.avatar) : 'smile', 'Profile'),
    h('button', { type: 'button', onclick: settingsDialog }, icon('settings'), h('span', 'Settings')));
}
const reload = () => h('button.button.primary', { type: 'button', onclick: start }, 'Try again');
const home = () => h('a.button.quiet', { href: '#/' }, 'Back to home');

async function navigate() {
  const id = ++navigation;
  const path = location.hash.replace(/^#/, '') || '/';
  current?.destroy?.(); current = null;
  closeDialogs();
  const code = /^\/room\/([A-Za-z0-9]{6})$/.exec(path)?.[1];
  document.body.classList.toggle('in-room', Boolean(code));
  drawNav(path);
  const slow = setTimeout(() => { if (id === navigation) view.replaceChildren(loading(code ? 'Opening the room' : 'Loading')); }, 180);
  let next;
  try {
    if (path === '/') { await refreshMe(); next = homeView(); }
    else if (path === '/leaderboard') next = await leaderboardView();
    else if (path === '/history') next = await historyView();
    else if (path === '/profile') next = profileView();
    else if (code) next = await roomView(code.toUpperCase());
    else next = { el: message('This page does not exist', 'The link may be incomplete.', home()) };
  } catch (error) {
    if (!error.kind) console.error(error);
    const text = error.kind ? error.message : 'Something went wrong while opening this page.';
    next = { el: message(code ? 'This room cannot be opened' : 'This page could not load', text, error.kind === 'game' ? null : reload(), home()) };
  } finally { clearTimeout(slow); }
  if (id !== navigation) { next.destroy?.(); return; }
  current = next;
  document.body.classList.toggle('in-room', Boolean(next.playing));
  view.replaceChildren(next.el);
  drawNav(path);
  scrollTo(0, 0);
}

let started = false;
async function start() {
  view.replaceChildren(loading('Setting up the board'));
  // Supabase reports failed email links in the hash, where routes live too.
  const problem = new URLSearchParams(location.hash.slice(1)).get('error_description');
  try { await startSession(); } catch (error) {
    if (!error.kind) console.error(error);
    view.replaceChildren(message('Cannot start the game', error.kind ? error.message : 'Something unexpected happened while starting.', reload()));
    return;
  }
  if (problem) { history.replaceState(null, '', '#/'); toast(problem, 'error'); }
  if (!started) { started = true; addEventListener('hashchange', navigate); }
  await navigate();
}

addEventListener('session', () => { if (started) drawNav(location.hash.replace(/^#/, '') || '/'); });
addEventListener('unhandledrejection', (event) => { console.error(event.reason); toast(event.reason?.kind ? event.reason.message : 'Something went wrong. Reload if the game looks stuck.', 'error'); });
onPasswordRecovery(newPasswordDialog);
start();
