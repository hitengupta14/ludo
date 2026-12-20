import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup, tokens, lastEvent } from './helpers.mjs';

let t;
before(async () => { t = await setup(); });
after(() => t.close());

/** Seat 0 is red (start 0); in a two-player match seat 1 is yellow (start 26). */
async function turn(dice, red, yellow, rules) {
  const m = await t.match(2, rules);
  await t.place(m.id, 0, red);
  if (yellow) await t.place(m.id, 1, yellow);
  await t.loadDice(dice);
  return { ...m, me: m.players[0], rolled: await t.roll(m.players[0], m.state) };
}

describe('dice', () => {
  test('are fair and within 1..6', async () => {
    const t2 = await setup();
    const rows = await t2.rows('select ludo_dice() as d, count(*)::int as n from generate_series(1, 12000) group by 1 order by 1');
    assert.deepEqual(rows.map((r) => r.d), [1, 2, 3, 4, 5, 6]);
    for (const { d, n } of rows) assert.ok(Math.abs(n - 2000) < 250, `${d} came up ${n} times`);
    await t2.close();
  });
  test('cannot be rolled twice', async () => {
    const { me, rolled } = await turn([3, 5], [10, -1, -1, -1]);
    await assert.rejects(t.roll(me, rolled), /Move a token before rolling again/);
  });
  test('a repeated request is refused rather than applied to the next action', async () => {
    const { me, state, rolled } = await turn([6, 6], [10, -1, -1, -1]);
    const moved = await t.move(me, rolled, 0);
    assert.equal(moved.turn, 0);
    await assert.rejects(t.roll(me, state), /already handled/);
  });
});

describe('leaving the yard', () => {
  test('needs a six', async () => {
    const { rolled } = await turn([5], [-1, -1, -1, -1]);
    assert.equal(rolled.turn, 1);
    assert.deepEqual(lastEvent(rolled, 'roll'), { t: 'roll', seat: 0, value: 5, outcome: 'pass', v: rolled.version });
  });
  test('puts the token on the start square and grants another roll', async () => {
    const { me, rolled } = await turn([6], [-1, -1, -1, -1]);
    assert.deepEqual(rolled.legal, [0, 1, 2, 3]);
    const s = await t.move(me, rolled, 2);
    assert.deepEqual(tokens(s, 0), [-1, -1, 0, -1]);
    assert.equal(s.turn, 0);
    assert.equal(s.awaiting, false);
    assert.equal(lastEvent(s, 'move').bonus, 'six');
  });
  test('only movable tokens are legal', async () => {
    const { me, rolled } = await turn([4], [-1, 12, 55, 56]);
    assert.deepEqual(rolled.legal, [1]);
    for (const token of [0, 2, 3, 4, -1]) await assert.rejects(t.move(me, rolled, token), /cannot move/);
  });
});

describe('captures', () => {
  // Red on 5 plus 4 = tile 9; yellow reaches tile 9 at position 35.
  test('send the opponent back and grant another roll', async () => {
    const { me, rolled } = await turn([4], [5, -1, -1, -1], [35, 2, -1, -1]);
    const s = await t.move(me, rolled, 0);
    assert.deepEqual(tokens(s, 1), [-1, 2, -1, -1]);
    assert.equal(s.turn, 0);
    assert.equal(s.players[0].captures, 1);
    assert.deepEqual(lastEvent(s, 'move').captured, [{ seat: 1, token: 0, from: 35 }]);
  });
  test('do not happen on safe squares', async () => {
    const { me, rolled } = await turn([3], [5, -1, -1, -1], [34, -1, -1, -1]);   // both on tile 8
    const s = await t.move(me, rolled, 0);
    assert.deepEqual(tokens(s, 1), [34, -1, -1, -1]);
    assert.equal(s.turn, 1);
  });
  test('do not happen between home lanes', async () => {
    const { me, rolled } = await turn([2], [50, -1, -1, -1], [52, 26, -1, -1]);
    const s = await t.move(me, rolled, 0);
    assert.deepEqual(tokens(s, 0), [52, -1, -1, -1]);
    assert.deepEqual(tokens(s, 1), [52, 26, -1, -1]);
  });
  test('the bonus roll can be switched off', async () => {
    const { me, rolled } = await turn([4], [5, -1, -1, -1], [35, 2, -1, -1], { capture_bonus: false });
    assert.equal((await t.move(me, rolled, 0)).turn, 1);
  });
});

describe('blocks', () => {
  test('cannot be landed on or passed', async () => {
    for (const roll of [4, 5]) {
      const { rolled } = await turn([roll], [5, 20, -1, -1], [35, 35, -1, -1]);
      assert.deepEqual(rolled.legal, [1]);
    }
  });
  test('do not affect squares beyond the roll', async () => {
    const { rolled } = await turn([3], [5, -1, -1, -1], [35, 35, -1, -1]);
    assert.deepEqual(rolled.legal, [0]);
  });
  test('need two tokens of the same opponent', async () => {
    // Green (start 13) and yellow (start 26) each have one token on safe tile 8.
    const m = await t.match(3);
    await t.place(m.id, 0, [5, -1, -1, -1]);
    await t.place(m.id, 1, [47, -1, -1, -1]);
    await t.place(m.id, 2, [34, -1, -1, -1]);
    await t.loadDice([5]);
    assert.deepEqual((await t.roll(m.players[0], m.state)).legal, [0]);
  });
  test('can be switched off, and then both tokens are captured', async () => {
    const { me, rolled } = await turn([4], [5, -1, -1, -1], [35, 35, -1, -1], { blocks: false });
    assert.deepEqual(tokens(await t.move(me, rolled, 0), 1), [-1, -1, -1, -1]);
  });
  test('do not reach into the home lane', async () => {
    // Yellow's pair stands on red's start (tile 0): red turns off before it.
    const { rolled } = await turn([4], [49, -1, -1, -1], [26, 26, -1, -1]);
    assert.deepEqual(rolled.legal, [0]);
  });
});

describe('home stretch', () => {
  test('the last shared square leads into the home lane', async () => {
    const { me, rolled } = await turn([1], [50, -1, -1, -1]);
    assert.deepEqual(tokens(await t.move(me, rolled, 0), 0), [51, -1, -1, -1]);
  });
  test('home needs the exact roll', async () => {
    const { rolled } = await turn([4], [53, -1, -1, -1]);
    assert.equal(rolled.turn, 1);
  });
  test('reaching home grants another roll', async () => {
    const { me, rolled } = await turn([3], [53, -1, -1, -1]);
    const s = await t.move(me, rolled, 0);
    assert.deepEqual(tokens(s, 0), [56, -1, -1, -1]);
    assert.equal(s.turn, 0);
  });
});

describe('sixes', () => {
  test('three in a row void the turn', async () => {
    const m = await t.match();
    await t.loadDice([6, 6, 6]);
    let s = m.state;
    for (let i = 0; i < 2; i++) { s = await t.roll(m.players[0], s); s = await t.move(m.players[0], s, 0); }
    s = await t.roll(m.players[0], s);
    assert.equal(s.turn, 1);
    assert.equal(lastEvent(s, 'roll').outcome, 'void');
    assert.deepEqual(tokens(s, 0), [6, -1, -1, -1]);
  });
  test('the count does not carry over to the next player', async () => {
    const m = await t.match();
    await t.loadDice([6, 2, 6]);
    let s = await t.roll(m.players[0], m.state);
    s = await t.move(m.players[0], s, 0);
    s = await t.roll(m.players[0], s);
    s = await t.move(m.players[0], s, 0);
    assert.equal((await t.raw(m.id)).sixes, 0);
    await t.roll(m.players[1], s);
    assert.equal((await t.raw(m.id)).sixes, 1);
  });
});

describe('finishing', () => {
  test('two players: the first to bring four tokens home wins at once', async () => {
    const { me, rolled, players } = await turn([2], [56, 56, 56, 54], [10, -1, -1, -1]);
    const s = await t.move(me, rolled, 3);
    assert.equal(s.status, 'finished');
    assert.deepEqual(s.players.map((p) => p.rank), [1, 2]);
    assert.equal(s.xp, 100);
    const { profile } = await me.call('me');
    assert.deepEqual([profile.games, profile.wins, profile.xp], [1, 1, 100]);
    const [loss] = await players[1].call('history');
    assert.deepEqual([loss.rank, loss.online, loss.players.length], [2, true, 2]);
    await assert.rejects(t.roll(me, s), /not in progress/);
  });
  test('three players: the rest play on for second place', async () => {
    const m = await t.match(3);
    await t.place(m.id, 0, [56, 56, 56, 54]);
    await t.place(m.id, 1, [56, 56, 56, 53]);
    await t.loadDice([2, 1, 5, 2]);
    let s = await t.move(m.players[0], await t.roll(m.players[0], m.state), 3);
    assert.equal(s.status, 'active');
    assert.equal(s.turn, 1);
    s = await t.move(m.players[1], await t.roll(m.players[1], s), 3);
    s = await t.roll(m.players[2], s);
    assert.equal(s.turn, 1, 'the finished player is skipped');
    s = await t.move(m.players[1], await t.roll(m.players[1], s), 3);
    assert.equal(s.status, 'finished');
    assert.deepEqual(s.players.map((p) => p.rank), [1, 2, 3]);
  });
});

test('hundreds of random bot turns never reach an invalid state', async () => {
  const p = await t.player('Solo');
  await t.loadDice([]);
  for (let game = 0; game < 3; game++) {
    let s = await p.call('create_room', { p_player_count: 4, p_bot_count: 3, p_rules: {} });
    assert.equal(s.status, 'active');
    let steps = 0;
    while (s.status === 'active') {
      assert.ok(++steps < 3000, 'the match must end');
      await t.expire(s.id);
      const before = s;
      s = await p.call('poll', { p_game_id: s.id });
      assert.ok(s.version > before.version);
      for (const pl of s.players) assert.ok(pl.tokens.every((x) => Number.isInteger(x) && x >= -1 && x <= 56));
      if (s.status === 'active') {
        const current = s.players.find((x) => x.seat === s.turn);
        assert.ok(!current.finished && !current.left);
        assert.equal(s.awaiting, s.roll !== null);
        if (s.awaiting) assert.ok(s.legal.length > 0);
      }
    }
    assert.deepEqual(s.players.map((x) => x.rank).sort(), [1, 2, 3, 4]);
  }
});
