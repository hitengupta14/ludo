// Needs real parallel connections:
//   TEST_DATABASE_URL=postgres://localhost/empty_database npm test
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.mjs';

const url = process.env.TEST_DATABASE_URL;
const wins = (results) => results.filter((r) => r.status === 'fulfilled').length;

describe('simultaneous requests', { skip: !url && 'set TEST_DATABASE_URL to an empty Postgres database' }, () => {
  let t;
  before(async () => { t = await setup({ url }); });
  after(() => t?.close());

  test('only one of many identical rolls or moves counts', async () => {
    const m = await t.match();
    await t.loadDice([6, 6, 6, 6, 6]);
    assert.equal(wins(await Promise.allSettled(Array.from({ length: 12 }, () => t.roll(m.players[0], m.state)))), 1);
    const s = await m.players[0].call('poll', { p_game_id: m.id });
    assert.equal(wins(await Promise.allSettled([0, 1, 2, 3, 0, 1].map((k) => t.move(m.players[0], s, k)))), 1);
    const [{ tokens }] = await t.rows('select tokens from ludo_players where game_id = $1 and seat = 0', [m.id]);
    assert.equal(tokens.filter((x) => x === 0).length, 1);
  });
  test('the last seat goes to one person', async () => {
    const host = await t.player();
    const s = await host.call('create_room', { p_player_count: 2, p_bot_count: 0, p_rules: {} });
    const guests = await Promise.all(Array.from({ length: 10 }, () => t.player()));
    const results = await Promise.all(guests.map((g) => g.call('join_room', { p_room_code: s.code })));
    assert.equal(results.filter((r) => !r.error).length, 1);
  });
  test('quick match fills tables when everyone searches at once', async () => {
    const crowd = await Promise.all(Array.from({ length: 12 }, () => t.player()));
    const states = await Promise.all(crowd.map((p) => p.call('quick_match', { p_player_count: 4 })));
    assert.equal(new Set(states.map((s) => s.id)).size, 3);
  });
  test('an overdue bot turn is played once however many clients ask', async () => {
    const [a, b] = [await t.player(), await t.player()];
    const s = await a.call('create_room', { p_player_count: 3, p_bot_count: 1, p_rules: {} });
    await b.call('join_room', { p_room_code: s.code });
    await t.rows('update ludo_games set current_seat = 2 where id = $1', [s.id]);
    await t.expire(s.id);
    const before = await t.raw(s.id);
    await Promise.all(Array.from({ length: 16 }, (_, i) => [a, b][i % 2].call('poll', { p_game_id: s.id })));
    assert.equal((await t.raw(s.id)).action_seq, before.action_seq + 1);
  });
  test('moves, polls, reactions and leaving do not deadlock', async () => {
    const m = await t.match(4);
    await t.loadDice([]);
    for (let i = 0; i < 15; i++) {
      await t.expire(m.id);
      await t.rows("update ludo_players set last_seen = now() - interval '1 minute' where game_id = $1", [m.id]);
      const results = await Promise.allSettled(m.players.flatMap((p) => [p.call('poll', { p_game_id: m.id }),
        p.call('resume', { p_game_id: m.id }), p.call('react', { p_game_id: m.id, p_reaction: 'wow' })]));
      for (const r of results) if (r.status === 'rejected') assert.match(r.reason.message, /Slow down/);
    }
    await Promise.all(m.players.map((p) => p.call('leave', { p_game_id: m.id })));
    assert.equal((await t.raw(m.id)).status, 'finished');
  });
});
