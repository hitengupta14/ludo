import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './supabase-config.js';

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
const COLORS = [{id:'red',name:'Red',hex:'#e34b4b',start:0},{id:'green',name:'Green',hex:'#37a866',start:13},{id:'yellow',name:'Yellow',hex:'#e9b93e',start:26},{id:'blue',name:'Blue',hex:'#4389d8',start:39}];
const TRACK = [[6,1],[6,2],[6,3],[6,4],[6,5],[5,6],[4,6],[3,6],[2,6],[1,6],[0,6],[0,7],[0,8],[1,8],[2,8],[3,8],[4,8],[5,8],[6,9],[6,10],[6,11],[6,12],[6,13],[6,14],[7,14],[8,14],[8,13],[8,12],[8,11],[8,10],[8,9],[9,8],[10,8],[11,8],[12,8],[13,8],[14,8],[14,7],[14,6],[13,6],[12,6],[11,6],[10,6],[9,6],[8,5],[8,4],[8,3],[8,2],[8,1],[8,0],[7,0],[6,0]];
const HOME_LANES = {red:[[7,1],[7,2],[7,3],[7,4],[7,5]],green:[[1,7],[2,7],[3,7],[4,7],[5,7]],yellow:[[7,13],[7,12],[7,11],[7,10],[7,9]],blue:[[13,7],[12,7],[11,7],[10,7],[9,7]]};
const SAFE = new Set([0,8,13,21,26,34,39,47]);
const FINISH_POSITION = 56, FIRST_HOME_POSITION = 51, LAST_TRACK_POSITION = 50;
const $ = s => document.querySelector(s);
let game, user, roomChannel, toastTimer, botTimer, playerCount = 2, botCount = 0, gameMode = 'online';

function createBoard() {
  const board = $('#board'); board.innerHTML = '';
  for (let row = 0; row < 15; row++) for (let col = 0; col < 15; col++) {
    const cell = document.createElement('div'); cell.className = 'cell'; cell.style.setProperty('--r', row + 1); cell.style.setProperty('--c', col + 1);
    const tile = TRACK.findIndex(([r,c]) => r === row && c === col);
    if (tile >= 0) { cell.classList.add('path'); if (SAFE.has(tile)) cell.classList.add('safe'); }
    COLORS.forEach(color => { if (HOME_LANES[color.id].some(([r,c]) => r === row && c === col)) cell.classList.add('home-lane', color.id); });
    board.append(cell);
  }
  COLORS.forEach(color => { const yard = document.createElement('div'); yard.className = `yard ${color.id}`; for (let i = 0; i < 4; i++) { const slot = document.createElement('span'); slot.className = 'base-slot'; yard.append(slot); } board.append(yard); });
  const center = document.createElement('div'); center.className = 'center'; board.append(center);
  const tokens = document.createElement('div'); tokens.className = 'tokens'; tokens.id = 'tokens'; board.append(tokens);
}
function currentPlayer() { return game.players.find(p => p.seat === game.turn); }
function myTurn() { return game?.status === 'active' && game.me?.seat === game.turn; }
function gridPosition(player, token) {
  if (token.pos === -1) { const slots = [[2,2],[2,4],[4,2],[4,4]], bases = {red:[0,0],green:[0,9],yellow:[9,9],blue:[9,0]}, slot = slots[token.id], base = bases[player.id]; return [base[0] + slot[0], base[1] + slot[1]]; }
  if (token.pos === FINISH_POSITION) return [7,7];
  if (token.pos >= FIRST_HOME_POSITION) return HOME_LANES[player.id][token.pos - FIRST_HOME_POSITION];
  return TRACK[(player.start + token.pos) % 52];
}
function trackIndex(player, token) { return token.pos >= 0 && token.pos <= LAST_TRACK_POSITION ? (player.start + token.pos) % 52 : null; }
function allTokens() { return game.players.flatMap(player => player.tokens.map(token => ({player,token}))); }
function validMove(player, token, roll) {
  if (!roll || token.pos === FINISH_POSITION) return false;
  if (token.pos === -1) return roll === 6;
  if (token.pos + roll > FINISH_POSITION) return false;
  for (let step = 1; step <= roll; step++) { const pos = token.pos + step; if (pos <= LAST_TRACK_POSITION) { const index = (player.start + pos) % 52; if (allTokens().filter(x => x.player.id !== player.id && trackIndex(x.player,x.token) === index).length >= 2) return false; } }
  return true;
}
function legalTokens() { const player = currentPlayer(); return player ? player.tokens.filter(token => validMove(player,token,game.roll)) : []; }
function render() {
  if (!game) return; const player = currentPlayer(); if (!player) return;
  $('#turn-name').textContent = game.status === 'waiting' ? 'Waiting room' : player.name;
  $('#turn-card').className = `turn-card ${player.id}`; $('#room-label').textContent = `ROOM CODE  ${game.roomCode}`;
  const missing = game.playerCount - game.players.length;
  $('#turn-help').textContent = game.status === 'waiting' ? `Waiting for ${missing} more player${missing === 1 ? '' : 's'} to join.` : game.status === 'finished' ? 'Game complete.' : myTurn() ? (game.awaitingMove ? 'Choose a glowing token to move.' : (game.notice || 'Roll the dice.')) : `${player.name} is taking their turn.`;
  $('#roll-result').textContent = game.roll ? `${player.name} rolled ${game.roll}` : (game.notice || `Waiting for ${player.name}`);
  const dice = $('#dice'); dice.dataset.value = game.roll || ''; dice.disabled = game.locked || !myTurn() || game.awaitingMove || game.status !== 'active'; dice.classList.remove('rolling');
  $('#roll-button').disabled = dice.disabled; $('#roll-button').textContent = game.status === 'finished' ? 'Game over' : game.awaitingMove && myTurn() ? 'Move a token' : 'Roll dice';
  $('#scores').innerHTML = game.players.map(p => `<div class="score-row" style="--player:${p.hex}"><span>${p.name}${p.finished ? ' ✓' : ''}</span><em>${p.tokens.filter(t => t.pos === FINISH_POSITION).length} / 4 home</em></div>`).join('');
  renderTokens();
}
function renderTokens() {
  const layer = $('#tokens'); if (!layer) return; layer.innerHTML = '';
  const movable = myTurn() && game.awaitingMove ? new Set(legalTokens().map(t => `${currentPlayer().id}-${t.id}`)) : new Set(), groups = new Map();
  allTokens().forEach(({player,token}) => { const [r,c] = gridPosition(player,token), key = `${r},${c}`; if (!groups.has(key)) groups.set(key,[]); groups.get(key).push({player,token,r,c}); });
  const offsets = [[0,0],[-22,-22],[22,22],[22,-22],[-22,22]];
  groups.forEach(items => items.forEach(({player,token,r,c},index) => {
    const el = document.createElement('button'), key = `${player.id}-${token.id}`; el.type = 'button'; el.className = 'token';
    if (token.pos === FINISH_POSITION) el.classList.add('finished'); if (movable.has(key)) el.classList.add('movable');
    el.setAttribute('aria-label', `${movable.has(key) ? 'Move ' : ''}${player.name} token ${token.id + 1}`); el.style.setProperty('--token',player.hex); el.style.gridArea = `${r + 1} / ${c + 1}`;
    if (items.length > 1) { const [x,y] = offsets[Math.min(index + 1,4)]; el.style.setProperty('--offset-x',`${x}%`); el.style.setProperty('--offset-y',`${y}%`); }
    el.addEventListener('click',() => { if (movable.has(key)) moveToken(token.id); }); layer.append(el);
  }));
}
function notify(text) { const toast = $('#toast'); toast.textContent = text; toast.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove('show'),2600); }
function setupMessage(text = '') { $('#setup-message').textContent = text; }
function nameValue() { return $('#player-name').value.trim().replace(/[^\p{L}\p{N} _-]/gu,'').slice(0,18); }
async function ensureSession() {
  if (user) return user; const {data:existing} = await supabase.auth.getUser();
  if (existing.user) { user = existing.user; return user; }
  const {data,error} = await supabase.auth.signInAnonymously(); if (error) throw new Error('Enable Anonymous Sign-Ins in Supabase Authentication, then try again.'); user = data.user; return user;
}
function mapGame(row, playerRows) {
  const players = playerRows.sort((a,b) => a.seat - b.seat).map(row => ({...COLORS.find(c => c.id === row.color),seat:row.seat,name:row.display_name,finished:row.finished,isBot:row.is_bot,tokens:row.tokens.map((pos,id) => ({id,pos}))}));
  const mine = playerRows.find(row => row.user_id === user.id);
  return {id:row.id,roomCode:row.room_code,playerCount:row.player_count,status:row.status,turn:row.current_seat,roll:row.roll,awaitingMove:row.awaiting_move,notice:row.notice,locked:false,players,me:mine ? players.find(p => p.seat === mine.seat) : null};
}
async function sync() {
  if (!game?.id) return; const id = game.id;
  const [{data:room,error:roomError},{data:players,error:playerError}] = await Promise.all([supabase.from('ludo_games').select('*').eq('id',id).single(),supabase.from('ludo_players').select('*').eq('game_id',id).order('seat')]);
  if (roomError || playerError || !room) { notify('Unable to synchronize this room.'); return; } game = mapGame(room,players); render(); scheduleBot();
}
function subscribe(id) {
  roomChannel?.unsubscribe(); roomChannel = supabase.channel(`ludo-room-${id}`).on('postgres_changes',{event:'*',schema:'public',table:'ludo_games',filter:`id=eq.${id}`},sync).on('postgres_changes',{event:'*',schema:'public',table:'ludo_players',filter:`game_id=eq.${id}`},sync).subscribe();
}
async function enterRoom(id) { game = {id}; createBoard(); $('#setup').classList.add('hidden'); $('#game').classList.remove('hidden'); subscribe(id); await sync(); }
async function createRoom() {
  const name = nameValue(); if (!name) return setupMessage('Enter a name before creating a room.');
  try { setupMessage(gameMode === 'bot' ? 'Starting your bot game…' : 'Creating your room…'); await ensureSession(); const {data,error} = await supabase.rpc('ludo_create_room',{p_player_count:playerCount,p_bot_count:botCount,p_display_name:name}); if (error) throw error; await enterRoom(data.game_id); } catch (error) { setupMessage(error.message || 'Could not create the room.'); }
}
async function joinRoom() {
  const name = nameValue(), code = $('#room-code').value.trim().toUpperCase(); if (!name || code.length !== 6) return setupMessage('Enter your name and a six-character room code.');
  try { setupMessage('Joining room…'); await ensureSession(); const {data,error} = await supabase.rpc('ludo_join_room',{p_room_code:code,p_display_name:name}); if (error) throw error; await enterRoom(data.game_id); } catch (error) { setupMessage(error.message || 'Could not join that room.'); }
}
async function rollDice() {
  if (!myTurn() || game.awaitingMove || game.locked) return; game.locked = true; render(); const dice = $('#dice'); dice.classList.add('rolling'); dice.dataset.value = ''; await new Promise(resolve => setTimeout(resolve,480));
  const {error} = await supabase.rpc('ludo_roll',{p_game_id:game.id}); if (error) { game.locked = false; render(); notify(error.message || 'That roll could not be accepted.'); return; } await sync();
}
async function moveToken(tokenIndex) {
  if (!myTurn() || !game.awaitingMove || game.locked) return; game.locked = true; render();
  const {error} = await supabase.rpc('ludo_move_token',{p_game_id:game.id,p_token_index:tokenIndex}); if (error) { game.locked = false; render(); notify(error.message || 'That move could not be accepted.'); return; } await sync();
}
function scheduleBot() {
  clearTimeout(botTimer); const player = game && currentPlayer();
  if (game?.status === 'active' && player?.isBot && !game.locked) botTimer = setTimeout(runBotTurn, 650);
}
function chooseBotToken() {
  return legalTokens().sort((a, b) => {
    const aScore = a.pos === -1 ? 0 : a.pos, bScore = b.pos === -1 ? 0 : b.pos;
    return bScore - aScore;
  })[0];
}
async function runBotTurn() {
  const player = game && currentPlayer(); if (!player?.isBot || game.status !== 'active') return;
  const {error} = await supabase.rpc('ludo_roll',{p_game_id:game.id,p_bot:true});
  if (error) return; await sync();
  if (!game?.awaitingMove || !currentPlayer()?.isBot) return;
  const token = chooseBotToken(); if (!token) return;
  await new Promise(resolve => setTimeout(resolve, 500));
  const moved = await supabase.rpc('ludo_move_token',{p_game_id:game.id,p_token_index:token.id,p_bot:true});
  if (!moved.error) await sync();
}
document.querySelectorAll('[data-count]').forEach(button => button.addEventListener('click',() => { playerCount = Number(button.dataset.count); document.querySelectorAll('[data-count]').forEach(item => item.classList.toggle('selected',item === button)); updateBotOptions(); }));
function updateBotOptions() {
  botCount = Math.min(botCount, playerCount - 1); $('#bot-count').value = String(botCount);
  [...$('#bot-count').options].forEach(option => { option.disabled = Number(option.value) > playerCount - 1; });
}
document.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => {
  gameMode = button.dataset.mode; document.querySelectorAll('[data-mode]').forEach(item => item.classList.toggle('selected', item === button));
  if (gameMode === 'bot') { playerCount = 2; botCount = 1; document.querySelectorAll('[data-count]').forEach(item => item.classList.toggle('selected', Number(item.dataset.count) === 2)); }
  $('#start-game').textContent = gameMode === 'bot' ? 'Play now' : 'Create room'; updateBotOptions();
}));
$('#bot-count').addEventListener('change', event => { botCount = Number(event.target.value); });
$('#start-game').addEventListener('click',createRoom); $('#join-game').addEventListener('click',joinRoom); $('#room-code').addEventListener('input',event => { event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g,''); });
$('#new-game').addEventListener('click',() => { roomChannel?.unsubscribe(); roomChannel = null; game = null; $('#game').classList.add('hidden'); $('#setup').classList.remove('hidden'); setupMessage(); });
$('#dice').addEventListener('click',rollDice); $('#roll-button').addEventListener('click',rollDice);
updateBotOptions();
