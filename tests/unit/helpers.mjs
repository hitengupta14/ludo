import { openDatabase } from '../../scripts/local-db.mjs';

export async function setup(options) {
  const db = await openDatabase(options);
  const player = async (name = 'Player', avatar = 'tiger') => {
    const id = await db.newUser();
    const call = (fn, args) => db.rpc(id, `ludo_${fn}`, args);
    await call('save_profile', { p_name: name, p_avatar: avatar });
    return { id, name, call };
  };
  const api = {
    ...db, player,
    /** A started match between humans. */
    async match(count = 2, rules = {}) {
      const players = [];
      for (let i = 0; i < count; i++) players.push(await player(`P${i}`));
      let state = await players[0].call('create_room', { p_player_count: count, p_bot_count: 0, p_rules: rules });
      for (const p of players.slice(1)) state = await p.call('join_room', { p_room_code: state.code });
      return { id: state.id, code: state.code, players, state };
    },
    place: (game, seat, tokens) => db.rows('update ludo_players set tokens = $3 where game_id = $1 and seat = $2', [game, seat, JSON.stringify(tokens)]),
    expire: (game) => db.rows("update ludo_games set act_at = clock_timestamp() - interval '1 second' where id = $1", [game]),
    raw: async (game) => (await db.rows('select * from ludo_games where id = $1', [game]))[0],
    roll: (p, s) => p.call('roll', { p_game_id: s.id, p_seq: s.seq }),
    move: (p, s, token) => p.call('move_token', { p_game_id: s.id, p_seq: s.seq, p_token: token }),
  };
  return api;
}
export const tokens = (state, seat) => state.players.find((p) => p.seat === seat).tokens;
export const lastEvent = (state, type) => state.events.filter((e) => e.t === type).at(-1);
