import { ApiError, rpc, watchRoom } from '../api.js';

const HEARTBEAT = 8000;         // while realtime announces changes
const FALLBACK = 1500;          // while it does not

/**
 * Keeps one room in step with the server. The server state is only ever replaced
 * as a whole by a newer version, so late or repeated answers cannot undo anything.
 */
export class Room {
  /** @param {any} state @param {{ onState: (state: any, events: any[]) => void, onLink: (online: boolean) => void, onGone: (message: string) => void }} handlers */
  constructor(state, handlers) {
    this.state = state; this.handlers = handlers; this.failures = 0; this.live = false; this.closed = false; this.receivedAt = performance.now();
    this.wake = () => { if (!document.hidden) this.poll(); };
    document.addEventListener('visibilitychange', this.wake);
    addEventListener('online', this.wake);
    this.unwatch = watchRoom(state.id, {
      onChange: (version) => { if (!(version <= this.state.version)) this.poll(); },
      onStatus: (live) => { const gained = live && !this.live; this.live = live; if (gained) this.poll(); else this.schedule(); },
    });
    this.schedule();
  }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
    document.removeEventListener('visibilitychange', this.wake);
    removeEventListener('online', this.wake);
    this.unwatch();
  }
  /** Milliseconds until the server may act for the current seat. */
  remaining() { return this.state.act_in_ms == null ? null : this.state.act_in_ms - (performance.now() - this.receivedAt); }

  apply(next) {
    if (this.closed || !next || next.id !== this.state.id || next.version < this.state.version) return;
    const events = next.events.filter((e) => e.v > this.state.version);
    this.state = next; this.receivedAt = performance.now();
    this.handlers.onState(next, events);
    this.schedule();
  }
  schedule() {
    if (this.closed) return;
    clearTimeout(this.timer);
    let delay = this.live ? HEARTBEAT : FALLBACK;
    const due = this.state.status === 'active' ? this.remaining() : null;
    // A small spread per seat keeps clients from all asking at the same instant.
    if (due !== null) delay = Math.min(delay, Math.max(due, 250) + 60 + (this.state.me ?? 0) * 90);
    if (this.failures) delay = Math.min(1000 * 2 ** (this.failures - 1), HEARTBEAT);
    this.timer = setTimeout(() => this.poll(), delay);
  }
  async poll() {
    if (this.closed) return;
    if (this.polling) { this.again = true; return; }
    this.polling = true; clearTimeout(this.timer);
    try {
      const next = await rpc('poll', { p_game_id: this.state.id });
      if (this.failures) { this.failures = 0; this.handlers.onLink(true); }
      this.apply(next);
    } catch (error) {
      if (this.closed) return;
      if (error instanceof ApiError && (error.kind === 'game' || error.kind === 'setup')) { this.close(); this.handlers.onGone(error.message); return; }
      this.failures++;
      if (this.failures === 2) this.handlers.onLink(false);
    } finally {
      this.polling = false;
      if (this.again) { this.again = false; this.poll(); } else this.schedule();
    }
  }
  /** Sends an action. The sequence number makes one safe to repeat after a lost answer. */
  async act(name, args = {}) {
    const body = { p_game_id: this.state.id, ...args };
    try { this.apply(await rpc(name, body)); } catch (error) {
      if (!(error instanceof ApiError) || error.kind !== 'network') { this.poll(); throw error; }
      await this.poll();
      if (args.p_seq !== undefined && args.p_seq !== this.state.seq) return;   // it did arrive
      throw error;
    }
  }
  roll() { return this.act('roll', { p_seq: this.state.seq }); }
  move(token) { return this.act('move_token', { p_seq: this.state.seq, p_token: token }); }
}
