import { h, wait } from '../dom.js';
import { calm } from '../settings.js';

const PIPS = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
// Rotation of the cube that turns each face to the viewer.
const FACING = { 1: [0, 0], 2: [0, -90], 3: [-90, 0], 4: [90, 0], 5: [0, 90], 6: [0, 180] };

export class Die {
  /** @param {{ onRoll?: () => void }} [options] A die without onRoll is only a display. */
  constructor({ onRoll } = {}) {
    this.cube = h('span.cube', [1, 2, 3, 4, 5, 6].map((n) => h(`span.face.f${n}`, PIPS[n].map((p) => h(`i.p${p}`)))));
    this.el = onRoll
      ? h('button.die', { type: 'button', disabled: true, 'aria-label': 'Roll the die', onclick: onRoll }, this.cube)
      : h('span.die', { 'aria-hidden': 'true' }, this.cube);
    this.turn = [0, 0];
    this.set(6);
  }
  set(value) {
    const [x, y] = FACING[value];
    this.turn = [x, y];
    this.cube.style.transform = `rotateX(${x}deg) rotateY(${y}deg)`;
  }
  /** Starts spinning while the server decides. */
  spin() {
    if (calm() || this.spinning) return;
    const [x, y] = this.turn;
    this.spinning = this.cube.animate([{ transform: `rotateX(${x}deg) rotateY(${y}deg)` }, { transform: `rotateX(${x + 720}deg) rotateY(${y + 360}deg)` }], { duration: 700, iterations: Infinity });
    this.startedAt = performance.now();
  }
  stop() { this.spinning?.cancel(); this.spinning = null; }
  async land(value) {
    if (calm()) { this.set(value); return; }
    this.spin();
    await wait(Math.max(0, 450 - (performance.now() - this.startedAt)));
    const from = getComputedStyle(this.cube).transform;
    this.stop();
    const [x, y] = FACING[value];
    const to = `rotateX(${x}deg) rotateY(${y}deg)`;
    await this.cube.animate([{ transform: from }, { transform: `${to} scale3d(1.14,1.14,1.14)`, offset: 0.7 }, { transform: to }], { duration: 320, easing: 'ease-out' }).finished;
    this.set(value);
  }
}
