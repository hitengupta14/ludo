const COLORS = [
  { id: 'red', name: 'Red', hex: '#e34b4b', start: 0 },
  { id: 'green', name: 'Green', hex: '#37a866', start: 13 },
  { id: 'yellow', name: 'Yellow', hex: '#e9b93e', start: 26 },
  { id: 'blue', name: 'Blue', hex: '#4389d8', start: 39 },
];

// The 52 shared track squares, indexed clockwise from Red's exit square.
const TRACK = [
  [6,1],[6,2],[6,3],[6,4],[6,5],[5,6],[4,6],[3,6],[2,6],[1,6],[0,6],[0,7],[0,8],
  [1,8],[2,8],[3,8],[4,8],[5,8],[6,9],[6,10],[6,11],[6,12],[6,13],[6,14],[7,14],[8,14],
  [8,13],[8,12],[8,11],[8,10],[8,9],[9,8],[10,8],[11,8],[12,8],[13,8],[14,8],[14,7],[14,6],
  [13,6],[12,6],[11,6],[10,6],[9,6],[8,5],[8,4],[8,3],[8,2],[8,1],[8,0],[7,0],[6,0],
];
const HOME_LANES = {
  // Each entry follows directly from that colour's final shared-track square.
  // This matches the reference board: Red enters from the left, Green from the
  // top, Yellow from the right, and Blue from the bottom.
  red: [[7,1],[7,2],[7,3],[7,4],[7,5]],
  green: [[1,7],[2,7],[3,7],[4,7],[5,7]],
  yellow: [[7,13],[7,12],[7,11],[7,10],[7,9]],
  blue: [[13,7],[12,7],[11,7],[10,7],[9,7]],
};
const FINISH = [7,7];
const LAST_TRACK_POSITION = 50; // 51 colour-specific shared-path squares: 0–50
const FIRST_HOME_POSITION = 51;
const FINISH_POSITION = 56;
const SAFE = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
const $ = (selector) => document.querySelector(selector);
const board = $('#board');
let playerCount = 2;
let game;
let toastTimer;
let gameId = 0;

function makeGame() {
  const players = COLORS.slice(0, playerCount).map(color => ({ ...color, won: false, tokens: Array.from({ length: 4 }, (_, id) => ({ id, pos: -1 })) }));
  return { id: ++gameId, players, turn: 0, roll: null, sixes: 0, awaitingMove: false, locked: false, over: false };
}

function createBoard() {
  board.innerHTML = '';
  for (let row = 0; row < 15; row++) for (let col = 0; col < 15; col++) {
    const cell = document.createElement('div');
    cell.className = 'cell'; cell.style.setProperty('--r', row + 1); cell.style.setProperty('--c', col + 1);
    const trackIndex = TRACK.findIndex(([r,c]) => r === row && c === col);
    if (trackIndex >= 0) { cell.classList.add('path'); if (SAFE.has(trackIndex)) cell.classList.add('safe'); }
    for (const color of COLORS) if (HOME_LANES[color.id].some(([r,c]) => r === row && c === col)) cell.classList.add('home-lane', color.id);
    board.append(cell);
  }
  for (const color of COLORS) {
    const yard = document.createElement('div'); yard.className = `yard ${color.id}`;
    for (let i = 0; i < 4; i++) { const slot = document.createElement('span'); slot.className = 'base-slot'; yard.append(slot); }
    board.append(yard);
  }
  const center = document.createElement('div'); center.className = 'center'; board.append(center);
  const tokens = document.createElement('div'); tokens.className = 'tokens'; tokens.id = 'tokens'; board.append(tokens);
}

function getPlayer() { return game.players[game.turn]; }
function gridPosition(player, token) {
  if (token.pos === -1) {
    const slots = { 0:[2,2], 1:[2,4], 2:[4,2], 3:[4,4] };
    const base = player.id === 'green' ? [0,9] : player.id === 'yellow' ? [9,9] : player.id === 'blue' ? [9,0] : [0,0];
    const s = slots[token.id]; return [base[0] + s[0], base[1] + s[1]];
  }
  if (token.pos === FINISH_POSITION) return FINISH;
  if (token.pos >= FIRST_HOME_POSITION) return HOME_LANES[player.id][token.pos - FIRST_HOME_POSITION];
  return TRACK[(player.start + token.pos) % 52];
}
function trackIndex(player, token) { return token.pos >= 0 && token.pos <= LAST_TRACK_POSITION ? (player.start + token.pos) % 52 : null; }
function allTokens() { return game.players.flatMap(player => player.tokens.map(token => ({ player, token }))); }
function opponentBlockAt(index, player) { return allTokens().filter(x => x.player !== player && trackIndex(x.player, x.token) === index).length >= 2; }
function isValidMove(player, token, roll) {
  if (token.pos === FINISH_POSITION) return false;
  if (token.pos === -1) return roll === 6;
  const target = token.pos + roll;
  if (target > FINISH_POSITION) return false;
  // A two-token opponent block cannot be jumped or landed on while on the shared track.
  for (let step = 1; step <= roll; step++) {
    const probe = token.pos + step;
    if (probe <= LAST_TRACK_POSITION && opponentBlockAt((player.start + probe) % 52, player)) return false;
  }
  return true;
}
function legalTokens() { const player = getPlayer(); return player.tokens.filter(token => isValidMove(player, token, game.roll)); }
function moveTarget(player, token) { return token.pos === -1 ? 0 : token.pos + game.roll; }

function render() {
  if (!game) return;
  const player = getPlayer();
  $('#turn-name').textContent = player.name;
  $('#turn-card').className = `turn-card ${player.id}`;
  $('#turn-help').textContent = game.awaitingMove ? 'Choose a glowing token to move.' : game.locked ? 'Please wait…' : 'Roll the dice.';
  $('#roll-result').textContent = game.roll ? `${player.name} rolled ${game.roll}` : `Waiting for ${player.name}`;
  const dice = $('#dice'); dice.dataset.value = game.roll || ''; dice.disabled = game.locked || game.awaitingMove || game.over; dice.classList.remove('rolling');
  $('#roll-button').disabled = dice.disabled; $('#roll-button').textContent = game.over ? 'Game over' : game.awaitingMove ? 'Move a token' : 'Roll dice';
  $('#scores').innerHTML = game.players.map(p => `<div class="score-row" style="--player:${p.hex}"><span>${p.name}${p.won ? ' ✓' : ''}</span><em>${p.tokens.filter(t => t.pos === FINISH_POSITION).length} / 4 home</em></div>`).join('');
  renderTokens();
}

function renderTokens() {
  const layer = $('#tokens'); layer.innerHTML = '';
  const movable = game.awaitingMove ? new Set(legalTokens().map(t => `${getPlayer().id}-${t.id}`)) : new Set();
  const groups = new Map();
  allTokens().forEach(({player, token}) => {
    const [r,c] = gridPosition(player, token); const key = `${r},${c}`;
    if (!groups.has(key)) groups.set(key, []); groups.get(key).push({ player, token, r, c });
  });
  const offsets = [[0,0],[-22,-22],[22,22],[22,-22],[-22,22]];
  groups.forEach(items => items.forEach(({player, token, r, c}, index) => {
    const el = document.createElement('button'); el.type = 'button'; el.className = 'token';
    if (token.pos === FINISH_POSITION) el.classList.add('finished');
    const key = `${player.id}-${token.id}`; if (movable.has(key)) { el.classList.add('movable'); el.setAttribute('aria-label', `Move ${player.name} token ${token.id + 1}`); }
    else el.setAttribute('aria-label', `${player.name} token ${token.id + 1}`);
    el.style.setProperty('--token', player.hex); el.style.gridArea = `${r + 1} / ${c + 1}`;
    if (items.length > 1) { const [x,y] = offsets[Math.min(index + 1, 4)]; el.style.setProperty('--offset-x', `${x}%`); el.style.setProperty('--offset-y', `${y}%`); }
    el.addEventListener('click', () => { if (movable.has(key)) moveToken(token.id); }); layer.append(el);
  }));
}

function message(text, toast = false) { $('#turn-help').textContent = text; if (toast) { const el = $('#toast'); el.textContent = text; el.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2300); } }
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function nextTurn() {
  game.roll = null; game.sixes = 0; game.awaitingMove = false; game.locked = false;
  if (game.players.every(player => player.won)) { game.over = true; game.locked = true; render(); return; }
  do { game.turn = (game.turn + 1) % game.players.length; } while (game.players[game.turn].won);
  render();
}

async function rollDice() {
  if (game.locked || game.awaitingMove || game.over) return;
  const activeGameId = game.id;
  game.locked = true; const dice = $('#dice'); dice.classList.add('rolling'); dice.dataset.value = '';
  await sleep(520);
  if (!game || game.id !== activeGameId) return;
  const value = Math.floor(Math.random() * 6) + 1;
  game.roll = value; game.locked = false;
  if (value === 6) game.sixes++; else game.sixes = 0;
  if (game.sixes === 3) { game.locked = true; render(); message(`${getPlayer().name} rolled three 6s — turn voided.`, true); await sleep(1500); if (game && game.id === activeGameId) nextTurn(); return; }
  const moves = legalTokens();
  if (!moves.length) { game.locked = true; render(); message(`${getPlayer().name} has no moves available.`, true); await sleep(1500); if (game && game.id === activeGameId) nextTurn(); return; }
  game.awaitingMove = true; render();
  message(value === 6 ? `${getPlayer().name} rolled a 6. Move a token, then roll again.` : `Move one of the glowing ${getPlayer().name} tokens.`);
}

async function moveToken(id) {
  if (!game.awaitingMove) return;
  const activeGameId = game.id;
  const player = getPlayer(); const token = player.tokens[id]; if (!isValidMove(player, token, game.roll)) return;
  game.locked = true; game.awaitingMove = false;
  const destination = moveTarget(player, token); const from = token.pos;
  // Animate a normal move square-by-square. Leaving base enters directly onto the start square.
  if (from === -1) { token.pos = 0; render(); await sleep(180); if (!game || game.id !== activeGameId) return; }
  else for (let pos = from + 1; pos <= destination; pos++) { token.pos = pos; render(); await sleep(115); if (!game || game.id !== activeGameId) return; }
  let captured = false;
  const landing = trackIndex(player, token);
  if (landing !== null && !SAFE.has(landing)) {
    allTokens().filter(x => x.player !== player && trackIndex(x.player, x.token) === landing).forEach(x => { x.token.pos = -1; captured = true; });
  }
  const completed = token.pos === FINISH_POSITION;
  render();
  if (player.tokens.every(t => t.pos === FINISH_POSITION)) {
    player.won = true;
    const everyoneFinished = game.players.every(p => p.won);
    if (everyoneFinished) { game.over = true; game.locked = true; message(`${player.name} is the final finisher — game complete!`, true); render(); return; }
    message(`${player.name} has brought every token home and is skipped from now on.`, true);
    await sleep(1100); if (game && game.id === activeGameId) nextTurn(); return;
  }
  // Bringing a token into the final centre earns one bonus roll while this player
  // still has tokens to bring home. This is separate from (and does not stack with)
  // the usual bonus for rolling a six.
  if (completed) { game.roll = null; game.locked = false; render(); message(`${player.name} brought a token home! Bonus roll.` , true); return; }
  if (captured) { game.roll = null; game.locked = false; message(`${player.name} captured a token! Bonus roll.`, true); render(); return; }
  if (game.roll === 6) { game.roll = null; game.locked = false; message(`${player.name} gets another roll.`); render(); }
  else nextTurn();
}

function startGame() { game = makeGame(); $('#setup').classList.add('hidden'); $('#game').classList.remove('hidden'); createBoard(); render(); }
document.querySelectorAll('[data-count]').forEach(button => button.addEventListener('click', () => { playerCount = Number(button.dataset.count); document.querySelectorAll('[data-count]').forEach(b => b.classList.toggle('selected', b === button)); }));
$('#start-game').addEventListener('click', startGame);
$('#new-game').addEventListener('click', () => { $('#game').classList.add('hidden'); $('#setup').classList.remove('hidden'); game = null; });
$('#dice').addEventListener('click', rollDice); $('#roll-button').addEventListener('click', rollDice);
