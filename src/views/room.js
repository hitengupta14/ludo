import { refreshMe, rpc } from '../api.js';
import { play } from '../audio.js';
import { avatar } from '../avatars.js';
import { ensureProfile, rulesDialog, settingsDialog } from '../dialogs.js';
import { h, icon, svg, wait } from '../dom.js';
import { Board, shape } from '../game/board.js';
import { Die } from '../game/die.js';
import { COLORS, turnsFor } from '../game/geometry.js';
import { Room } from '../game/room.js';
import { calm, settings } from '../settings.js';
import { actionButton, closeDialogs, confirmDialog, message, openDialog, toast } from '../ui.js';

const REACTIONS = { laugh: ['😂', 'Laugh'], wow: ['😮', 'Surprised'], cry: ['😭', 'Cry'], angry: ['😤', 'Annoyed'], clap: ['👏', 'Applaud'], luck: ['🍀', 'Good luck'] };
const homeLink = () => h('a.button.primary', { href: '#/' }, 'Back to home');
const inviteUrl = (code) => `${location.origin}${location.pathname}#/room/${code}`;

async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); } catch (error) {
    console.warn('Clipboard unavailable.', error);
    openDialog({ title: 'Copy this', body: h('p.copy-text', text) });
  }
}

export async function roomView(code) {
  if (!await ensureProfile()) return { el: message('Choose a name to join', 'Other players need something to call you.', h('button.button.primary', { type: 'button', onclick: () => dispatchEvent(new Event('hashchange')) }, 'Choose a name'), homeLink()) };
  const first = await rpc('join_room', { p_room_code: code });
  const el = h('div.room');
  let screen, closed = false;
  const show = (state, events) => {
    if (closed) return;
    const Type = state.status === 'waiting' ? Waiting : Table;
    if (!(screen instanceof Type)) { screen?.destroy(); screen = new Type(room, state); el.replaceChildren(screen.el); }
    screen.update(state, events);
  };
  const room = new Room(first, {
    onState: show,
    onLink: (online) => el.classList.toggle('offline', !online),
    onGone: (text) => { screen?.destroy(); screen = null; if (!closed) el.replaceChildren(message('You are no longer in this room', text, homeLink())); },
  });
  show(first, []);
  return { el, playing: true, destroy: () => { closed = true; room.close(); screen?.destroy(); } };
}

const leaveRoom = async (room) => { await rpc('leave', { p_game_id: room.state.id }); await refreshMe(); location.hash = '#/'; };

// -------------------------------------------------------- waiting room --

class Waiting {
  constructor(room, state) {
    this.room = room;
    const share = async () => {
      try { await navigator.share({ title: 'Ludo', text: `Play Ludo with me. Room code: ${state.code}`, url: inviteUrl(state.code) }); } catch (error) {
        if (error.name !== 'AbortError') await copy(inviteUrl(state.code), 'Invitation link copied.');
      }
    };
    this.seats = h('ul.seats');
    this.note = h('p.waiting-note', { role: 'status' });
    this.start = actionButton('', 'primary', () => room.act('start'));
    this.el = h('div.waiting.panel',
      h('h1', state.is_public ? 'Looking for players' : 'Invite your friends'),
      !state.is_public && h('div.invite',
        h('p', 'Room code'),
        h('output.code', { 'aria-label': state.code.split('').join(' ') }, state.code.split('').map((c) => h('span', c))),
        h('div.actions', h('button.button.quiet', { type: 'button', onclick: () => copy(state.code, 'Room code copied.') }, icon('copy'), 'Copy code'),
          h('button.button.quiet', { type: 'button', onclick: share }, icon('share'), 'Share link'))),
      this.seats, this.note,
      h('p.form-error', { role: 'alert' }),
      h('div.actions', this.start, actionButton('Leave room', 'quiet', () => leaveRoom(room))));
  }
  update(state, events) {
    for (const e of events) {
      if (e.t === 'join' && e.seat !== state.me) { play('turn'); toast(`${state.players.find((p) => p.seat === e.seat)?.name ?? 'Someone'} joined.`); }
      if (e.t === 'leave') toast(`${e.name} left.`);
    }
    const colors = state.player_count === 2 ? ['red', 'yellow'] : COLORS.slice(0, state.player_count);
    this.seats.replaceChildren(...colors.map((color, seat) => {
      const p = state.players.find((x) => x.seat === seat);
      return h(`li.seat.${color}`, { class: p ? '' : 'empty' }, p ? avatar(p.avatar) : h('span.avatar.blank', shape(color)),
        h('span', h('strong', p ? p.name : 'Empty'), h('small', !p ? 'Waiting' : p.is_bot ? 'Bot' : seat === state.me ? 'You' : p.online ? (seat === state.host ? 'Host' : 'Here') : 'Away')));
    }));
    const missing = state.player_count - state.players.length, host = state.me === state.host;
    this.note.textContent = `The match starts when ${missing === 1 ? 'one more player joins' : `${missing} more players join`}.${host ? '' : ' The host can also start early with bots.'}`;
    this.start.textContent = missing === 1 ? 'Start now with a bot' : 'Start now with bots';
    this.start.hidden = !host;
  }
  destroy() {}
}

// --------------------------------------------------------------- table --

const CORNERS = ['tl', 'tr', 'br', 'bl'];

class Table {
  constructor(room, state) {
    this.room = room; this.state = state; this.queue = []; this.running = false; this.closed = false; this.busy = false;
    const me = state.players.find((p) => p.seat === state.me);
    this.turns = turnsFor(me?.color ?? 'blue');
    this.board = new Board({ turns: this.turns, onPick: (token) => this.move(token) });
    this.cards = new Map(state.players.map((p) => [p.seat, this.card(p)]));
    this.status = h('p.status', { role: 'status' });
    this.resume = actionButton('Take over again', 'primary', () => room.act('resume'));
    this.resume.hidden = true;
    const reactions = h('div.reactions', { role: 'group', 'aria-label': 'Reactions' }, Object.entries(REACTIONS).map(([id, [emoji, label]]) =>
      h('button', { type: 'button', 'aria-label': label, title: label, onclick: () => rpc('react', { p_game_id: state.id, p_reaction: id }).then(() => room.poll(), (e) => toast(e.message, 'error')) }, emoji)));
    this.el = h('div.table-view',
      h('header.table-bar',
        h('a.icon-button', { href: '#/', 'aria-label': 'Home', title: 'Home. Your seat stays yours.' }, icon('home')),
        h('button.code-chip', { type: 'button', title: 'Copy room code', onclick: () => copy(state.code, 'Room code copied.') }, state.code),
        h('span.link-state', { role: 'status' }, 'Reconnecting'),
        h('button.icon-button', { type: 'button', 'aria-label': 'How to play', onclick: () => rulesDialog(this.state.rules) }, icon('help')),
        h('button.icon-button', { type: 'button', 'aria-label': 'Settings', onclick: settingsDialog }, icon('settings')),
        h('button.icon-button', { type: 'button', 'aria-label': 'Leave match', onclick: () => this.leave() }, icon('leave'))),
      h('div.table-grid', [...this.cards.values()].map((c) => c.el), h('div.board-slot', this.board.el), h('div.table-foot', this.status, this.resume, reactions)));
    this.onKey = (event) => {
      if (event.repeat || event.ctrlKey || event.metaKey || document.querySelector('dialog[open]') || /INPUT|BUTTON|A/.test(event.target.tagName)) return;
      if (event.code === 'Space') { event.preventDefault(); this.roll(); }
      const n = Number(event.key) - 1;
      if (this.canMove() && this.state.legal.includes(n)) this.move(n);
    };
    addEventListener('keydown', this.onKey);
    this.settle();
  }
  card(p) {
    const mine = p.seat === this.state.me;
    const die = new Die(mine ? { onRoll: () => this.roll() } : {});
    const ring = svg('<svg class="ring" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" pathLength="1"/></svg>');
    const note = h('small'), homes = h('span.homes', [0, 1, 2, 3].map(() => h('i'))), face = h('span.face-wrap', avatar(p.avatar), ring);
    const el = h(`section.player.${p.color}.${CORNERS[(COLORS.indexOf(p.color) + this.turns) % 4]}`, { class: mine ? 'mine' : '', 'aria-label': p.name },
      face, h('span.player-text', h('strong', p.name), homes, note), die.el);
    return { el, die, ring: ring.firstElementChild, note, homes, face };
  }
  name(seat) { return this.state.players.find((p) => p.seat === seat)?.name ?? 'Player'; }
  canRoll() { const s = this.state; return !this.busy && !this.running && s.status === 'active' && s.turn === s.me && !s.awaiting; }
  canMove() { const s = this.state; return !this.busy && !this.running && s.status === 'active' && s.turn === s.me && s.awaiting; }

  async act(action, undo) {
    this.busy = true;
    this.lock();
    try { await action(); } catch (error) { undo?.(); toast(error.message, 'error'); } finally {
      this.busy = false;
      if (!this.running) this.settle();
    }
  }
  roll() {
    if (!this.canRoll()) return;
    const { die } = this.cards.get(this.state.me);
    play('dice'); die.spin();
    this.act(() => this.room.roll(), () => die.stop());
  }
  move(token) {
    if (!this.canMove() || !this.state.legal.includes(token)) return;
    clearTimeout(this.autoTimer);
    this.act(() => this.room.move(token));
  }
  leave() {
    const over = this.state.status === 'finished';
    const others = this.state.players.filter((p) => !p.is_bot && !p.left && p.seat !== this.state.me).length;
    if (over) { location.hash = '#/'; return; }
    confirmDialog('Leave this match?', `You cannot come back, and it counts as a loss.${others ? ' To pause, use the home button instead: your seat stays yours.' : ''}`, 'Leave match', () => leaveRoom(this.room));
  }
  lock() {
    clearTimeout(this.autoTimer);
    this.board.setMovable(-1, []);
    const mine = this.cards.get(this.state.me);
    if (mine) { mine.die.el.disabled = true; mine.el.classList.remove('ready'); }
  }

  update(state, events) {
    this.state = state;
    for (const e of events) {
      if (e.t === 'react') this.bubble(e);
      else this.queue.push(e);
    }
    this.drain();
  }
  async drain() {
    if (this.running || this.closed) return;
    this.running = true;
    this.lock();
    try {
      while (this.queue.length && !this.closed) {
        // After a pause, show the present instead of replaying the past.
        if (this.queue.length > 8 || document.hidden) { this.queue.length = 0; break; }
        await this.show(this.queue.shift());
      }
    } catch (error) { console.error(error); } finally { this.running = false; }
    if (!this.closed) this.settle();
  }
  async show(e) {
    const name = this.name(e.seat), mine = e.seat === this.state.me, who = mine ? 'You' : name;
    if (e.t === 'roll') {
      this.activate(e.seat);
      const { die } = this.cards.get(e.seat);
      if (!mine) play('dice');
      await die.land(e.value);
      if (e.outcome === 'move') { this.say(`${who} rolled ${e.value}.`); return; }
      this.say(e.outcome === 'void' ? `A third six. ${mine ? 'Your' : `${name}'s`} turn ends.` : `${who} rolled ${e.value} and cannot move.`);
      await wait(850);
    } else if (e.t === 'move') {
      this.activate(e.seat);
      await this.board.move(e.seat, e.token, e.to);
      if (e.captured.length) { this.say(`${who} sent ${e.captured[0].seat === this.state.me ? 'you' : this.name(e.captured[0].seat)} back to the yard!`); await this.board.capture(e.captured); await wait(350); }
      if (e.to === 56) { play('home'); this.celebrate(e.seat); this.say(e.rank ? `${who} finished with all four tokens home!` : `${who} brought a token home.`); await wait(500); }
    } else if (e.t === 'timeout') this.say(mine ? 'Time is up. Playing this turn for you.' : `${name} ran out of time.`);
    else if (e.t === 'autoplay') this.say(`${mine ? 'Your' : `${name}'s`} seat is playing by itself.`);
    else if (e.t === 'resume' && !mine) this.say(`${name} is back.`);
    else if (e.t === 'leave') toast(`${e.name} left the match.`);
    else if (e.t === 'rematch' && !mine) { toast(`${name} wants a rematch.`); }
  }

  /** Shows exactly what the server says and opens the controls. */
  settle() {
    const s = this.state, mine = s.turn === s.me && s.status === 'active';
    this.board.sync(s.players);
    for (const p of s.players) {
      const card = this.cards.get(p.seat);
      const count = p.tokens.filter((t) => t === 56).length;
      [...card.homes.children].forEach((dot, i) => dot.classList.toggle('on', i < count));
      card.homes.setAttribute('role', 'img'); card.homes.setAttribute('aria-label', `${count} of 4 home`);
      card.note.textContent = p.left ? 'Left' : p.finished ? ['', 'Winner', 'Second', 'Third'][p.rank] : !p.online ? 'Away' : p.autoplay ? 'Auto-play' : '';
      card.el.classList.toggle('away', p.left || !p.online);
    }
    this.activate(s.status === 'active' ? s.turn : -1);
    if (s.status === 'active' && s.awaiting && s.roll) this.cards.get(s.turn).die.set(s.roll);
    const self = s.players.find((p) => p.seat === s.me);
    this.resume.hidden = !(self?.autoplay && s.status === 'active');
    const auto = self?.autoplay;
    document.title = mine && !auto ? 'Your turn | Ludo' : 'Ludo';
    if (s.status === 'finished') { this.lock(); this.say('The match is over.'); this.finish(); return; }
    this.timer(s);
    const card = this.cards.get(s.me);
    const ready = mine && !auto && !this.busy;
    if (card) { card.die.el.disabled = !(ready && !s.awaiting); card.el.classList.toggle('ready', ready && !s.awaiting); }
    this.board.setMovable(ready && s.awaiting ? s.me : -1, s.legal);
    if (auto) this.say('Your seat is playing by itself.');
    else if (mine) this.say(s.awaiting ? `You rolled ${s.roll}. Choose a token.` : 'Your turn. Roll the die.');
    else this.say(`${this.name(s.turn)} is playing.`);
    if (ready && this.announced !== s.seq && !s.awaiting) { this.announced = s.seq; play('turn'); if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(40); }
    clearTimeout(this.autoTimer);
    if (ready && s.awaiting && settings.autoMove) {
      const positions = new Set(s.legal.map((i) => self.tokens[i]));
      if (positions.size === 1) this.autoTimer = setTimeout(() => this.move(s.legal[0]), 350);
    }
  }
  say(text) { if (this.status.textContent !== text) this.status.textContent = text; }
  activate(seat) { for (const [s, c] of this.cards) { c.el.classList.toggle('active', s === seat); if (s !== seat) c.ring.getAnimations().forEach((a) => a.cancel()); } }
  timer(s) {
    const p = s.players.find((x) => x.seat === s.turn), { ring, el } = this.cards.get(s.turn), left = this.room.remaining();
    ring.getAnimations().forEach((a) => a.cancel());
    clearTimeout(this.hurryTimer);
    for (const c of this.cards.values()) c.el.classList.remove('hurry');
    if (p.is_bot || p.autoplay || left === null || left <= 0) return;
    ring.animate([{ strokeDashoffset: 1 - Math.min(1, left / (s.rules.turn_seconds * 1000)) }, { strokeDashoffset: 1 }], { duration: left, fill: 'forwards' });
    this.hurryTimer = setTimeout(() => el.classList.add('hurry'), Math.max(0, left - 6000));
  }
  bubble(e) {
    const card = this.cards.get(e.seat);
    if (!card || !REACTIONS[e.r]) return;
    card.face.querySelector('.bubble')?.remove();
    const el = h('span.bubble', { role: 'img', 'aria-label': REACTIONS[e.r][1] }, REACTIONS[e.r][0]);
    card.face.append(el);
    setTimeout(() => el.remove(), 2600);
  }
  celebrate(seat, amount = 14) {
    if (calm()) return;
    const color = this.state.players.find((p) => p.seat === seat)?.color ?? 'yellow';
    const host = h('div.confetti', { 'aria-hidden': 'true' });
    for (let i = 0; i < amount; i++) host.append(h(`i.${amount > 20 ? COLORS[i % 4] : color}`));
    this.board.el.append(host);
    for (const bit of /** @type {any} */ (host.children)) {
      const angle = Math.random() * Math.PI * 2, reach = 60 + Math.random() * (amount > 20 ? 260 : 90);
      bit.animate([{ transform: 'translate(0,0)', opacity: 1 }, { transform: `translate(${Math.cos(angle) * reach}px, ${Math.sin(angle) * reach + 60}px) rotate(${Math.random() * 720}deg)`, opacity: 0 }],
        { duration: 900 + Math.random() * 700, easing: 'cubic-bezier(.1,.7,.4,1)', fill: 'forwards' });
    }
    setTimeout(() => host.remove(), 1700);
  }
  finish() {
    if (this.result) { this.rematchNote(); return; }
    const s = this.state, me = s.players.find((p) => p.seat === s.me), won = me?.rank === 1;
    play(won ? 'win' : 'lose');
    if (won) this.celebrate(s.me, 48);
    refreshMe().catch((error) => console.warn('Profile not refreshed yet.', error));
    this.note = h('p.hint', { role: 'status' });
    const open = () => {
      if (this.closed) return;
      closeDialogs();
      this.result = openDialog({ title: won ? 'You won!' : me ? `You finished ${['', 'first', 'second', 'third', 'fourth'][me.rank]}` : 'Match over', className: 'result', body: (close) => [
        h('ol.podium', [...s.players].sort((a, b) => a.rank - b.rank).map((p) => h(`li.${p.color}`, { class: p.seat === s.me ? 'is-me' : '' },
          h('span.place', p.rank === 1 ? icon('crown') : String(p.rank)), avatar(p.avatar), h('span', h('strong', p.name), h('small', p.left ? 'Left the match' : `${p.captures} captured, ${p.tokens.filter((t) => t === 56).length} home`))))),
        s.xp != null && h('p.xp-gain', `+${s.xp} XP`), this.note, h('p.form-error', { role: 'alert' }),
        h('div.actions', h('a.button.quiet', { href: '#/', onclick: close }, 'Home'), actionButton('Play again', 'primary', async () => {
          const next = await rpc('rematch', { p_game_id: s.id }); close(); location.hash = `#/room/${next.code}`;
        }))] });
      this.rematchNote();
    };
    this.result = true;
    setTimeout(open, won && !calm() ? 1100 : 300);
  }
  rematchNote() { if (this.note && this.state.rematch) this.note.textContent = 'Someone is already waiting for a rematch.'; }
  destroy() {
    this.closed = true; this.queue.length = 0;
    clearTimeout(this.autoTimer); clearTimeout(this.hurryTimer);
    removeEventListener('keydown', this.onKey);
    document.title = 'Ludo';
  }
}
