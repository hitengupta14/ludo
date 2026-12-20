import { svg } from './dom.js';

const eyes = (y = 25, dx = 7, r = 2.4) => `<circle cx="${24 - dx}" cy="${y}" r="${r}" fill="#1d1a2b"/><circle cx="${24 + dx}" cy="${y}" r="${r}" fill="#1d1a2b"/>`;
const FACES = {
  tiger: ['#ffd9a0', `<circle cx="12" cy="13" r="6" fill="#f08a24"/><circle cx="36" cy="13" r="6" fill="#f08a24"/><circle cx="24" cy="26" r="16" fill="#f79a34"/><path d="M24 10v7M18 11l2 5M30 11l-2 5M8 25l5 1M8 30l5-1M40 25l-5 1M40 30l-5-1" stroke="#3a2030" stroke-width="2.600" stroke-linecap="round"/><ellipse cx="24" cy="33" rx="8" ry="6" fill="#fff3df"/><path d="M21.500 30h5L24 33z" fill="#3a2030"/>${eyes()}`],
  elephant: ['#bfe3ea', `<ellipse cx="9" cy="23" rx="9" ry="11" fill="#7392a8"/><ellipse cx="39" cy="23" rx="9" ry="11" fill="#7392a8"/><circle cx="24" cy="22" r="13" fill="#8fb0c4"/><path d="M24 26v11q0 5 6 4" fill="none" stroke="#8fb0c4" stroke-width="7" stroke-linecap="round"/><path d="M24 9l3.500 5-3.500 5-3.500-5z" fill="#e23b44"/>${eyes(23, 7)}`],
  peacock: ['#c9f2dd', `<g fill="#12867b"><circle cx="24" cy="9" r="6"/><circle cx="10" cy="15" r="6"/><circle cx="38" cy="15" r="6"/><circle cx="7" cy="29" r="6"/><circle cx="41" cy="29" r="6"/></g><g fill="#ffb320"><circle cx="24" cy="9" r="2.500"/><circle cx="10" cy="15" r="2.500"/><circle cx="38" cy="15" r="2.500"/><circle cx="7" cy="29" r="2.500"/><circle cx="41" cy="29" r="2.500"/></g><ellipse cx="24" cy="30" rx="11" ry="13" fill="#2163c9"/><path d="M20 30h8l-4 6z" fill="#ffb320"/><circle cx="19" cy="25" r="3.800" fill="#fff"/><circle cx="29" cy="25" r="3.800" fill="#fff"/>${eyes(25, 5, 2)}`],
  owl: ['#e3d4fb', `<path d="M9 10l9 5h12l9-5v19a15 13 0 0 1-30 0z" fill="#7b5bb5"/><circle cx="17" cy="23" r="7" fill="#fff"/><circle cx="31" cy="23" r="7" fill="#fff"/><path d="M21 29h6l-3 6z" fill="#ffb320"/>${eyes(23, 7, 3.4)}`],
  monkey: ['#ffe3b0', `<circle cx="8" cy="24" r="6" fill="#c98f63"/><circle cx="40" cy="24" r="6" fill="#c98f63"/><circle cx="24" cy="23" r="16" fill="#8a5636"/><path d="M24 17q10-6 11 5 0 5-4 6 3 11-7 11t-7-11q-4-1-4-6 1-11 11-5z" fill="#f0c49b"/><path d="M19 32q5 4 10 0" fill="none" stroke="#5a3322" stroke-width="2" stroke-linecap="round"/>${eyes(23, 5.5)}`],
  parrot: ['#ffd2cf', `<path d="M24 5q16 2 16 20 0 17-16 17T8 25Q8 7 24 5z" fill="#1f9d5b"/><path d="M24 5q10-3 9 5-6-1-9 4-3-5-9-4-1-8 9-5z" fill="#e23b44"/><circle cx="16" cy="23" r="5.500" fill="#fff"/><circle cx="32" cy="23" r="5.500" fill="#fff"/><path d="M18 27q6-5 12 0 0 8-6 11-6-3-6-11z" fill="#ffb320"/>${eyes(23, 8)}`],
  panda: ['#cfe9c8', `<circle cx="11" cy="12" r="6" fill="#26242f"/><circle cx="37" cy="12" r="6" fill="#26242f"/><circle cx="24" cy="26" r="16" fill="#fff"/><ellipse cx="17" cy="25" rx="5" ry="6" fill="#26242f" transform="rotate(20 17 25)"/><ellipse cx="31" cy="25" rx="5" ry="6" fill="#26242f" transform="rotate(-20 31 25)"/><circle cx="17.500" cy="24.500" r="1.800" fill="#fff"/><circle cx="30.500" cy="24.500" r="1.800" fill="#fff"/><ellipse cx="24" cy="32" rx="3" ry="2" fill="#26242f"/>`],
  fox: ['#cfe0ff', `<path d="M7 7l11 6h12l11-6-2 17-15 18L9 24z" fill="#e8622c"/><path d="M9 24l15 5 15-5-15 18z" fill="#fff"/><circle cx="24" cy="39" r="2.800" fill="#26242f"/>${eyes(23, 7)}`],
};
export const AVATARS = Object.keys(FACES);
export function avatar(id) {
  const [bg, face] = FACES[id] ?? FACES.tiger;
  return svg(`<svg class="avatar" viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" fill="${bg}"/>${face}</svg>`);
}
