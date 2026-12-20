// Where a server position is drawn. Cells are [row, column] on a 15 x 15 grid.
// Colours go clockwise from the top left, as do the squares of the track.

export const COLORS = ['red', 'green', 'yellow', 'blue'];
export const HOME = 56;

// One quarter of the track, starting on red's start square. The rest is this, rotated.
const QUARTER = [[6, 1], [6, 2], [6, 3], [6, 4], [6, 5], [5, 6], [4, 6], [3, 6], [2, 6], [1, 6], [0, 6], [0, 7], [0, 8]];

/**
 * Rotates a cell clockwise by quarter turns. `span` is 14 for cells and 15 for corner points.
 * @param {number[]} cell @param {number} turns @returns {number[]}
 */
export function rotate([r, c], turns, span = 14) {
  for (let i = 0; i < ((turns % 4) + 4) % 4; i++) [r, c] = [c, span - r];
  return [r, c];
}
export const TRACK = [0, 1, 2, 3].flatMap((turns) => QUARTER.map((cell) => rotate(cell, turns)));
export const LANES = Object.fromEntries(COLORS.map((color, i) => [color, [1, 2, 3, 4, 5].map((c) => rotate([7, c], i))]));
export const STARS = [8, 21, 34, 47];
const YARD_SLOTS = [[1.5, 1.5], [1.5, 3.5], [3.5, 1.5], [3.5, 3.5]];

/** The cell of a token, as a fraction where it sits between cells. */
export function cellOf(color, token, position) {
  const side = COLORS.indexOf(color);
  if (position < 0) return rotate(YARD_SLOTS[token], side);
  if (position >= HOME) return rotate([7 + (token - 1.5) * 0.52, 5.95], side);
  if (position > 50) return LANES[color][position - 51];
  return TRACK[(side * 13 + position) % 52];
}
/** Quarter turns that bring a colour's yard to the bottom left, nearest to its player. */
export const turnsFor = (color) => 3 - COLORS.indexOf(color);

/** The positions a token passes through, ending on `to`. */
export function pathBetween(from, to) {
  if (from < 0) return [to];
  return Array.from({ length: Math.max(to - from, 0) }, (_, i) => from + i + 1);
}

const SPREAD = { 1: [[0, 0]], 2: [[-0.2, -0.16], [0.2, 0.16]], 3: [[-0.22, -0.18], [0.22, -0.18], [0, 0.22]] };
/** Offset and scale of token `index` out of `count` sharing a cell. */
export function stack(index, count) {
  if (count === 1) return { dx: 0, dy: 0, scale: 1 };
  const [dx, dy] = SPREAD[count]?.[index] ?? [((index % 2) - 0.5) * 0.44, ((Math.floor(index / 2) % 2) - 0.5) * 0.44];
  return { dx, dy, scale: count === 2 ? 0.74 : 0.6 };
}
