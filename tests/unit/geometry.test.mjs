import test from 'node:test';
import assert from 'node:assert/strict';
import { COLORS, HOME, LANES, TRACK, cellOf, pathBetween, rotate, stack, turnsFor } from '../../src/game/geometry.js';

const near = (/** @type {number[]} */ [a, b], /** @type {number[]} */ [c, d]) => Math.abs(a - c) <= 1 && Math.abs(b - d) <= 1;

test('the track is one closed loop of 52 different squares', () => {
  assert.equal(new Set(TRACK.map(String)).size, 52);
  TRACK.forEach((cell, i) => assert.ok(near(cell, TRACK[(i + 1) % 52]), `gap after ${i}`));
});
test('every colour walks an unbroken path from its start to home', () => {
  const lanes = new Set(Object.values(LANES).flat().map(String));
  assert.equal(lanes.size, 20);
  for (const color of COLORS) {
    for (let p = 0; p < HOME - 1; p++) assert.ok(near(cellOf(color, 0, p), cellOf(color, 0, p + 1)), `${color} ${p}`);
    assert.ok(!lanes.has(String(cellOf(color, 0, 50))) && lanes.has(String(cellOf(color, 0, 51))));
    for (let t = 0; t < 4; t++) for (const x of cellOf(color, t, -1)) assert.ok(x >= 0 && x <= 14);
  }
});
test('each player sees their own yard at the bottom left', () => {
  for (const color of COLORS) {
    const [r, c] = rotate(cellOf(color, 0, -1), turnsFor(color));
    assert.ok(r > 8 && c < 6, color);
  }
});
test('paths and stacks', () => {
  assert.deepEqual(pathBetween(-1, 0), [0]);
  assert.deepEqual(pathBetween(49, 52), [50, 51, 52]);
  for (const n of [1, 2, 3, 4, 6]) for (let i = 0; i < n; i++) assert.ok(Math.abs(stack(i, n).dx) + stack(i, n).scale / 2 <= 0.62);
});
