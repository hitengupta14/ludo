import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../../scripts/local-db.mjs';
import { setup, tokens, lastEvent } from './helpers.mjs';

let t;
before(async () => { t = await setup(); });
after(() => t.close());
const room = (p, count = 2, bots = 0, rules = {}) => p.call('create_room', { p_player_count: count, p_bot_count: bots, p_rules: rules });
const poll = (p, id) => p.call('poll', { p_game_id: id });

describe('rooms', () => {
  test('fill up and start', async () => {
    const [a, b, c] = [await t.player('A'), await t.player('B'), await t.player('C')];
    const s = await room(a);
    assert.match(s.code, /^[A-HJ-NP-Z2-9]{6}$/);
    assert.deepEqual([s.status, s.players.length, s.me, s.host], ['waiting', 1, 0, 0]);
    const joined = await b.call('join_room', { p_room_code: ` ${s.code.toLowerCase()} ` });
    assert.deepEqual([joined.status, joined.me], ['active', 1]);
    assert.deepEqual(joined.players.map((p) => p.color), ['red', 'yellow']);
    assert.deepEqual(await c.call('join_room', { p_room_code: s.code }), { error: 'That match has already started.' });
    assert.match((await c.call('join_room', { p_room_code: 'ZZZZZZ' })).error, /No room/);
  });
  test('seat the requested number of bots', async () => {
    for (const [count, bots] of [[2, 1], [3, 1], [3, 2], [4, 1], [4, 2], [4, 3]]) {
      const s = await room(await t.player(), count, bots);
      assert.equal(s.players.filter((p) => p.is_bot).length, bots);
      assert.equal(s.status, bots === count - 1 ? 'active' : 'waiting');
    }
    const p = await t.player();
    for (const [count, bots] of [[1, 0], [5, 0], [2, 2], [2, -1], [null, 0]]) await assert.rejects(room(p, count, bots));
  });
  test('rejoining returns the same seat', async () => {
    const m = await t.match();
    const again = await m.players[1].call('join_room', { p_room_code: m.code });
    assert.deepEqual([again.id, again.me, again.players.length], [m.id, 1, 2]);
    assert.equal((await m.players[1].call('me')).game.id, m.id);
  });
  test('host duties pass on when the host leaves, and empty rooms disappear', async () => {
    const [a, b] = [await t.player('A'), await t.player('B')];
    const s = await room(a, 4);
    await b.call('join_room', { p_room_code: s.code });
    await assert.rejects(b.call('start', { p_game_id: s.id }), /Only the host/);
    await a.call('leave', { p_game_id: s.id });
    const now = await b.call('start', { p_game_id: s.id });
    assert.deepEqual([now.status, now.players.length, now.players.filter((p) => p.is_bot).length], ['active', 4, 3]);
    const empty = await room(a);
    await a.call('leave', { p_game_id: empty.id });
    assert.equal(await t.raw(empty.id), undefined);
  });
  test('quick match pairs two strangers and never seats one person twice', async () => {
    const [a, b] = [await t.player('A'), await t.player('B')];
    const s = await a.call('quick_match', { p_player_count: 2 });
    assert.equal((await a.call('quick_match', { p_player_count: 2 })).id, s.id);
    const paired = await b.call('quick_match', { p_player_count: 2 });
    assert.deepEqual([paired.id, paired.status], [s.id, 'active']);
  });
  test('quick match skips rooms whose players are gone and all private rooms', async () => {
    const [a, b] = [await t.player('A'), await t.player('B')];
    const priv = await room(a, 3);
    const s = await a.call('quick_match', { p_player_count: 3 });
    await t.rows("update ludo_players set last_seen = now() - interval '5 minutes' where game_id = $1", [s.id]);
    const other = await b.call('quick_match', { p_player_count: 3 });
    assert.ok(other.id !== s.id && other.id !== priv.id);
  });
  test('old rooms are cleaned up', async () => {
    const stale = await room(await t.player());
    await t.rows("update ludo_games set updated_at = now() - interval '2 days' where id = $1", [stale.id]);
    await room(await t.player());
    assert.equal(await t.raw(stale.id), undefined);
  });
  test('rematch opens one room with the same table for everyone', async () => {
    const m = await t.match(2, { turn_seconds: 15 });
    await m.players[1].call('leave', { p_game_id: m.id });
    const first = await m.players[0].call('rematch', { p_game_id: m.id });
    assert.deepEqual([first.status, first.rules.turn_seconds], ['waiting', 15]);
    assert.equal((await m.players[0].call('rematch', { p_game_id: m.id })).id, first.id);
  });
});

describe('turns', () => {
  test('both players see the same state', async () => {
    const m = await t.match();
    await t.loadDice([6]);
    await t.roll(m.players[0], m.state);
    const [x, y] = [await poll(m.players[0], m.id), await poll(m.players[1], m.id)];
    for (const key of ['version', 'turn', 'roll', 'awaiting', 'legal', 'players', 'events']) assert.deepEqual(x[key], y[key]);
    assert.deepEqual([x.me, y.me], [0, 1]);
  });
  test('nobody can act out of turn or for someone else', async () => {
    const m = await t.match();
    const stranger = await t.player('X');
    await assert.rejects(t.roll(m.players[1], m.state), /not your turn/);
    await assert.rejects(t.move(m.players[0], m.state, 0), /Roll the dice first/);
    for (const call of [t.roll(stranger, m.state), poll(stranger, m.id), stranger.call('react', { p_game_id: m.id, p_reaction: 'wow' }),
      stranger.call('start', { p_game_id: m.id }), stranger.call('rematch', { p_game_id: m.id })]) await assert.rejects(call, /not in this room/);
  });
  test('polling early never advances the game', async () => {
    const s = await room(await t.player(), 2, 1);
    const [{ user_id: id }] = await t.rows('select user_id from ludo_players where game_id = $1 and user_id is not null', [s.id]);
    assert.equal((await t.rpc(id, 'ludo_poll', { p_game_id: s.id })).seq, s.seq);
  });
  test('a timed-out turn is played by the server; after two, the seat plays itself until resumed', async () => {
    const m = await t.match();
    await t.place(m.id, 0, [10, -1, -1, -1]);
    await t.place(m.id, 1, [30, -1, -1, -1]);
    await t.loadDice([3, 1, 3]);
    const [a, b] = m.players;
    await t.expire(m.id);
    let s = await poll(b, m.id);
    assert.equal(s.roll, 3);
    assert.ok(s.act_in_ms < 2000, 'the move follows promptly');
    await t.expire(m.id);
    s = await poll(b, m.id);
    assert.deepEqual([tokens(s, 0)[0], s.turn, s.players[0].autoplay], [13, 1, false]);
    await t.move(b, await t.roll(b, s), 0);
    await t.expire(m.id);
    s = await poll(b, m.id);
    assert.equal(s.players[0].autoplay, true);
    assert.ok(lastEvent(s, 'autoplay'));
    s = await a.call('resume', { p_game_id: m.id });
    assert.equal(s.players[0].autoplay, false);
    assert.ok(s.act_in_ms > 25000);
    assert.equal((await t.move(a, s, 0)).turn, 1);
  });
  test('silence shows as offline and polling as online', async () => {
    const m = await t.match();
    await t.rows("update ludo_players set last_seen = now() - interval '1 minute' where game_id = $1 and seat = 1", [m.id]);
    assert.equal((await poll(m.players[0], m.id)).players[1].online, false);
    await poll(m.players[1], m.id);
    assert.equal((await poll(m.players[0], m.id)).players[1].online, true);
  });
});

describe('leaving a match', () => {
  test('gives a two-player match to the opponent', async () => {
    const m = await t.match();
    await m.players[0].call('leave', { p_game_id: m.id });
    const s = await poll(m.players[1], m.id);
    assert.deepEqual([s.status, s.players[1].rank, s.players[0].rank, s.xp], ['finished', 1, 2, 100]);
    assert.equal((await m.players[0].call('history'))[0].xp, 0);
    assert.match((await m.players[0].call('join_room', { p_room_code: m.code })).error, /You left/);
    assert.equal((await m.players[0].call('me')).game, null);
  });
  test('lets a bigger match continue without the seat', async () => {
    const m = await t.match(3);
    await t.loadDice([6, 1, 1]);
    await t.roll(m.players[0], m.state);
    await m.players[0].call('leave', { p_game_id: m.id });
    let s = await poll(m.players[1], m.id);
    assert.deepEqual([s.status, s.turn, s.roll, s.awaiting, s.host], ['active', 1, null, false, 1]);
    s = await t.roll(m.players[1], s);
    s = await t.roll(m.players[2], s);
    assert.equal(s.turn, 1, 'the empty seat is skipped');
  });
});

describe('security', () => {
  test('signed-in users can call only the published API and write nothing', async () => {
    const m = await t.match();
    const open = (await t.rows(`select proname from pg_proc where pronamespace = 'public'::regnamespace and proname like 'ludo%'
      and has_function_privilege('authenticated', oid, 'execute') order by 1`)).map((r) => r.proname);
    assert.deepEqual(open, ['create_room', 'history', 'is_member', 'join_room', 'leaderboard', 'leave', 'me', 'move_token', 'poll',
      'quick_match', 'react', 'rematch', 'resume', 'roll', 'save_profile', 'start'].map((n) => `ludo_${n}`));
    const anon = await t.rows(`select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname like 'ludo%' and has_function_privilege('anon', oid, 'execute')`);
    assert.equal(anon.length, 0);
    const tables = await t.rows(`select c.relname, c.relrowsecurity, has_table_privilege('authenticated', c.oid, 'select, insert, update, delete, truncate') as any
      from pg_class c where relkind = 'r' and relname like 'ludo%'`);
    assert.equal(tables.length, 5);
    for (const row of tables) assert.deepEqual([row.relrowsecurity, row.any], [true, false], row.relname);
    await assert.rejects(t.rpc(m.players[0].id, 'ludo_do_move', { p_game_id: m.id, p_token: 0 }), /permission denied/);
    await assert.rejects(t.rpc(null, 'ludo_me'), /sign in/);
  });
  test('snapshots never contain account ids', async () => {
    const m = await t.match();
    const text = JSON.stringify([await poll(m.players[0], m.id), await m.players[0].call('leaderboard'), await m.players[0].call('me')]);
    for (const p of m.players) assert.ok(!text.includes(p.id));
  });
  test('names are cleaned and avatars restricted', async () => {
    const p = await t.player();
    const save = (name, avatar = 'fox') => p.call('save_profile', { p_name: name, p_avatar: avatar });
    assert.equal((await save('  <b>Asha</b>   K\u202E ')).profile.display_name, 'bAsha/b K');
    assert.equal((await save('आशा')).profile.display_name, 'आशा');
    assert.equal((await save('x'.repeat(40))).profile.display_name.length, 18);
    await assert.rejects(save(' <> '), /Enter a name/);
    await assert.rejects(save('ok', 'javascript:'), /avatars/);
  });
  test('guessing codes, spamming rooms and spamming reactions are limited', async () => {
    const p = await t.player();
    for (let i = 0; i < 30; i++) await p.call('join_room', { p_room_code: 'ZZZZZZ' });
    assert.match((await p.call('join_room', { p_room_code: 'ZZZZZZ' })).error, /Too many/);
    for (let i = 0; i < 15; i++) await room(p);
    await assert.rejects(room(p), /Too many new rooms/);
    const m = await t.match();
    for (let i = 0; i < 12; i++) await m.players[0].call('react', { p_game_id: m.id, p_reaction: 'clap' });
    await assert.rejects(m.players[0].call('react', { p_game_id: m.id, p_reaction: 'clap' }), /Slow down/);
    await assert.rejects(m.players[1].call('react', { p_game_id: m.id, p_reaction: '<img>' }), /Unknown/);
    assert.equal((await t.raw(m.id)).events.length <= 20, true);
  });
  test('unknown rule values fall back to defaults', async () => {
    const s = await room(await t.player(), 2, 0, { turn_seconds: 99999, blocks: 'nope', extra: 1 });
    assert.deepEqual(s.rules, { blocks: true, capture_bonus: true, home_bonus: true, turn_seconds: 30 });
  });
});

describe('upgrading', () => {
  for (const schemas of [['tests/fixtures/schema-v1.sql'], ['tests/fixtures/schema-v1.sql', 'tests/fixtures/schema-v2-bots.sql']]) {
    test(`keeps a running match from ${schemas.at(-1)}`, async () => {
      const db = await openDatabase({ schemas });
      const [a, b] = [await db.newUser(), await db.newUser()];
      const [g] = await db.rows("insert into ludo_games(room_code, player_count, status) values ('ABC123', 2, 'active') returning id");
      const [broken] = await db.rows("insert into ludo_games(room_code, player_count, status) values ('BAD123', 3, 'active') returning id");
      for (const [id, uid, seat, color] of [[g.id, a, 0, 'red'], [g.id, b, 1, 'green'], [broken.id, a, 0, 'red']]) {
        await db.rows("insert into ludo_players(game_id, user_id, seat, color, display_name, tokens) values ($1,$2,$3,$4,'Old','[5,-1,-1,-1]')", [id, uid, seat, color]);
      }
      await db.load('supabase.sql');
      await db.load('supabase.sql');
      assert.equal((await db.rpc(a, 'ludo_me')).game.id, g.id);
      const s = await db.rpc(a, 'ludo_poll', { p_game_id: g.id });
      assert.deepEqual([s.status, s.players.length, s.players[1].color], ['active', 2, 'green']);
      const rolled = await db.rpc(a, 'ludo_roll', { p_game_id: g.id, p_seq: s.seq });
      assert.equal(rolled.seq, s.seq + 1);
      assert.equal((await db.rows("select status from ludo_games where room_code = 'BAD123'"))[0].status, 'finished');
      await db.close();
    });
  }
});
