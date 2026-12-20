import { settings } from './settings.js';

// Every sound is synthesised, so there is nothing to download.
/** @type {AudioContext | undefined} */
let ctx;
const unlock = () => {
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') ctx.resume().catch((error) => console.warn('Audio is unavailable.', error));
};
for (const type of ['pointerdown', 'keydown']) addEventListener(type, unlock, { passive: true });

function tone(freq, at, length, { type = 'sine', gain = 0.3, slide = 1 } = {}) {
  const t = ctx.currentTime + at, osc = ctx.createOscillator(), amp = ctx.createGain();
  osc.type = /** @type {OscillatorType} */ (type);
  osc.frequency.setValueAtTime(freq, t);
  osc.frequency.exponentialRampToValueAtTime(freq * slide, t + length);
  amp.gain.setValueAtTime(gain * settings.volume, t);
  amp.gain.exponentialRampToValueAtTime(0.0001, t + length);
  osc.connect(amp).connect(ctx.destination);
  osc.start(t); osc.stop(t + length);
}
const SOUNDS = {
  dice: () => { for (let i = 0; i < 7; i++) tone(260 + Math.random() * 380, i * 0.075, 0.05, { type: 'triangle', gain: 0.35 }); },
  step: () => tone(620, 0, 0.07, { type: 'triangle', gain: 0.22, slide: 0.7 }),
  release: () => { tone(330, 0, 0.12); tone(495, 0.08, 0.16); },
  capture: () => { tone(420, 0, 0.35, { type: 'sawtooth', gain: 0.16, slide: 0.25 }); tone(90, 0, 0.25, { gain: 0.5, slide: 0.5 }); },
  home: () => [523, 659, 784].forEach((f, i) => tone(f, i * 0.09, 0.28)),
  turn: () => { tone(587, 0, 0.14, { gain: 0.24 }); tone(880, 0.1, 0.2, { gain: 0.24 }); },
  win: () => [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(f, i * 0.13, 0.35, { type: 'triangle' })),
  lose: () => [392, 349, 311].forEach((f, i) => tone(f, i * 0.2, 0.4, { gain: 0.2 })),
  tap: () => tone(480, 0, 0.05, { gain: 0.15 }),
};
/** @param {keyof typeof SOUNDS} name */
export function play(name) {
  if (settings.muted || !settings.volume || ctx?.state !== 'running' || document.hidden) return;
  SOUNDS[name]();
}
