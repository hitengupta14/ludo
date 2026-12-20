import { h, svg, wait } from '../dom.js';
import { play } from '../audio.js';
import { calm } from '../settings.js';
import { COLORS, LANES, STARS, TRACK, cellOf, pathBetween, rotate, stack } from './geometry.js';

// Each colour also has a shape, so the game does not depend on colour vision.
const SHAPES = {
  red: '<circle cx="0" cy="0" r=".82"/>',
  green: '<path d="M0-1L1 .8H-1z"/>',
  yellow: '<path d="M0-1.100L1.100 0 0 1.100-1.100 0z"/>',
  blue: '<rect x="-.8" y="-.8" width="1.600" height="1.600" rx=".15"/>',
};
export const shape = (color) => svg(`<svg class="shape" viewBox="-1.3 -1.3 2.600 2.600" aria-hidden="true">${SHAPES[color]}</svg>`);

const STAR = 'M0-.34L.1-.11.34-.1.15.06.21.3 0 .16-.21.3-.15.06-.34-.1-.1-.11z';

/** The static board. Decorative: tokens are separate buttons above it. */
export function drawBoard(turns = 0) {
  const cell = (/** @type {number[]} */ at, className) => {
    const [y, x] = rotate(at, turns);
    return `<rect class="${className}" x="${x + 0.04}" y="${y + 0.04}" width=".92" height=".92" rx=".16"/>`;
  };
  let out = '<rect class="b-base" width="15" height="15" rx=".7"/>';
  TRACK.forEach((at, i) => { out += cell(at, `b-cell${i % 13 === 0 ? ` start ${COLORS[i / 13]}` : ''}`); });
  COLORS.forEach((color, i) => {
    for (const at of LANES[color]) out += cell(at, `b-cell lane ${color}`);
    // Natural yard of this colour is the top-left one turned i times.
    const corner = [[0, 0], [0, 9], [9, 9], [9, 0]][(i + turns) % 4];
    const [y, x] = corner;
    out += `<g class="b-yard ${color}"><rect class="outer" x="${x + 0.15}" y="${y + 0.15}" width="5.700" height="5.700" rx=".75"/>
      <rect class="inner" x="${x + 0.95}" y="${y + 0.95}" width="4.100" height="4.100" rx=".9"/>`;
    for (const [dy, dx] of [[2, 2], [2, 4], [4, 2], [4, 4]]) out += `<circle class="slot" cx="${x + dx}" cy="${y + dy}" r=".58"/>`;
    out += '</g>';
    const points = [[7.5, 7.5], [6, 6], [9, 6]].map((p) => rotate(p, i + turns, 15)).map(([py, px]) => `${px},${py}`).join(' ');
    out += `<polygon class="b-home ${color}" points="${points}"/>`;
    const [sy, sx] = rotate(TRACK[i * 13], turns);
    out += `<path class="b-arrow" transform="translate(${sx + 0.5} ${sy + 0.5}) rotate(${(i + turns) * 90})" d="M-.22 0H.2M.02-.2L.22 0 .02.2"/>`;
  });
  for (const i of STARS) {
    const [y, x] = rotate(TRACK[i], turns);
    out += `<path class="b-star" transform="translate(${x + 0.5} ${y + 0.5})" d="${STAR}"/>`;
  }
  return svg(`<svg class="board-art" viewBox="0 0 15 15" aria-hidden="true">${out}</svg>`);
}

export class Board {
  /** @param {{ turns?: number, onPick?: (token: number) => void }} [options] */
  constructor({ turns = 0, onPick } = {}) {
    this.turns = turns; this.onPick = onPick;
    /** @type {Map<string, any>} */
    this.pieces = new Map();
    this.layer = h('div.pieces');
    this.el = h('div.board', drawBoard(turns), this.layer);
  }
  /** Draws exactly these positions. */
  sync(players) {
    const wanted = new Set();
    for (const p of players) {
      if (p.left && !p.finished) continue;
      p.tokens.forEach((pos, token) => {
        const key = `${p.seat}-${token}`;
        wanted.add(key);
        let piece = this.pieces.get(key);
        if (!piece) {
          const el = h(`button.piece.${p.color}`, { type: 'button', tabindex: '-1', onclick: () => { if (piece.movable) this.onPick?.(token); } }, h('span.disc', shape(p.color)));
          piece = { el, seat: p.seat, color: p.color, token, name: p.name, movable: false };
          this.pieces.set(key, piece);
          this.layer.append(el);
        }
        piece.pos = pos;
      });
    }
    for (const [key, piece] of this.pieces) if (!wanted.has(key)) { piece.el.remove(); this.pieces.delete(key); }
    this.arrange();
  }
  /** Places every token, sharing cells neatly. */
  arrange() {
    const cells = new Map();
    for (const piece of this.pieces.values()) {
      piece.cell = rotate(cellOf(piece.color, piece.token, piece.pos), this.turns);
      const key = String(piece.cell);
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(piece);
    }
    for (const group of cells.values()) group.forEach((piece, i) => {
      const { dx, dy, scale } = stack(i, group.length);
      piece.el.style.transform = this.at(piece.cell, dx, dy);
      piece.el.style.setProperty('--size', String(piece.pos === 56 ? 0.58 : scale));
      const where = piece.pos < 0 ? 'in the yard' : piece.pos === 56 ? 'home' : `${56 - piece.pos} steps from home`;
      piece.el.setAttribute('aria-label', `${piece.movable ? 'Move ' : ''}${piece.color} token ${piece.token + 1}, ${where}`);
    });
  }
  /** @param {number[]} cell */
  at([r, c], dx = 0, dy = 0) { return `translate(${(c + dx) * 100}%, ${(r + dy) * 100}%)`; }

  setMovable(seat, legal) {
    for (const piece of this.pieces.values()) {
      piece.movable = piece.seat === seat && legal.includes(piece.token);
      piece.el.classList.toggle('movable', piece.movable);
      piece.el.tabIndex = piece.movable ? 0 : -1;
    }
    this.arrange();
  }
  async move(seat, token, to, { sound = true } = {}) {
    const piece = this.pieces.get(`${seat}-${token}`);
    if (!piece) return;
    const path = pathBetween(piece.pos, to);
    if (!calm()) {
      piece.el.classList.add('moving');
      if (sound && piece.pos < 0) play('release');
      for (const pos of path) {
        const next = this.at(rotate(cellOf(piece.color, token, pos), this.turns));
        const ms = piece.pos < 0 ? 260 : 150;
        piece.el.firstElementChild.animate([{ translate: '0 0' }, { translate: '0 -38%', scale: '1.12' }, { translate: '0 0' }], { duration: ms, easing: 'ease-out' });
        await piece.el.animate([{ transform: piece.el.style.transform }, { transform: next }], { duration: ms, easing: 'ease-in-out' }).finished;
        piece.el.style.transform = next;
        if (sound && piece.pos >= 0) play('step');
      }
      piece.el.classList.remove('moving');
    }
    piece.pos = to;
    this.arrange();
  }
  async capture(hits) {
    const pieces = hits.map((hit) => this.pieces.get(`${hit.seat}-${hit.token}`)).filter(Boolean);
    if (!pieces.length) return;
    play('capture');
    if (!calm()) {
      const [first] = pieces;
      const burst = h('span.burst', { style: { transform: this.at(first.cell) } });
      this.layer.append(burst);
      setTimeout(() => burst.remove(), 600);
      await Promise.all(pieces.map((p) => {
        const back = this.at(rotate(cellOf(p.color, p.token, -1), this.turns));
        p.el.classList.add('moving');
        p.el.firstElementChild.animate([{ rotate: '0deg', scale: '1.3' }, { rotate: '-540deg', scale: '1' }], { duration: 520, easing: 'ease-out' });
        return p.el.animate([{ transform: p.el.style.transform }, { transform: back }], { duration: 520, easing: 'cubic-bezier(.5,-.3,.6,1)' }).finished
          .then(() => p.el.classList.remove('moving'));
      }));
    }
    for (const p of pieces) p.pos = -1;
    this.arrange();
  }
}

/** A quiet board that plays by itself, for the home screen. */
export function ambient(board, isAlive) {
  const players = COLORS.map((color, seat) => ({ seat, color, name: color, tokens: [[4], [9], [2], [7]][seat] }));
  board.sync(players);
  (async () => {
    let seat = 0;
    while (isAlive()) {
      await wait(1900);
      if (!isAlive()) return;
      if (document.hidden || calm() || document.querySelector('dialog[open]')) continue;
      const piece = board.pieces.get(`${seat}-0`);
      const to = piece.pos + 1 + Math.floor(Math.random() * 4);
      if (to > 50) { piece.pos = 0; board.arrange(); } else await board.move(seat, 0, to, { sound: false });
      seat = (seat + 1) % 4;
    }
  })().catch((error) => console.error(error));
}
