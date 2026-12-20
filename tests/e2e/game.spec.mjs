import { test as base, expect } from '@playwright/test';

const REAL = Boolean(process.env.SUPABASE_URL);

/** A fresh person in their own browser. Any page or console error fails the test. */
const test = /** @type {any} */ (base).extend({
  person: async ({ browser, baseURL }, use) => {
    const contexts = [], problems = [];
    await use(async (name, options = {}) => {
      const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'], ...options });
      contexts.push(context);
      const page = await context.newPage();
      page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
      page.on('console', (m) => {
        // The embedded server has no realtime, and the browser itself logs refused requests.
        if (m.type() === 'error' && !/WebSocket|Failed to load resource/.test(m.text())) problems.push(`${name}: ${m.text()}`);
      });
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Ludo' })).toBeVisible();
      if (name) {
        await page.goto('/#/profile');
        await page.getByLabel('Name', { exact: true }).fill(name);
        await page.getByRole('button', { name: 'Save' }).click();
        await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
      }
      return page;
    });
    for (const context of contexts) await context.close();
    expect(problems).toEqual([]);
  },
  server: async ({ request }, use) => {
    const sql = async (text, params) => (await request.post('/__test/sql', { data: { sql: text, params } })).json();
    await use({
      sql,
      dice: (...values) => request.post('/__test/dice', { data: { values } }),
      place: (code, seat, tokens) => sql('update ludo_players set tokens = $3 where seat = $2 and game_id = (select id from ludo_games where room_code = $1)', [code, seat, JSON.stringify(tokens)]),
      state: async (code) => (await sql('select * from ludo_games where room_code = $1', [code]))[0],
    });
  },
});

const codeOf = (page) => page.url().slice(-6);
const die = (page) => page.getByRole('button', { name: 'Roll the die' });
const status = (page) => page.locator('.status');
const token = (page, color, n) => page.getByRole('button', { name: new RegExp(`${color} token ${n},`) });

async function openRoom(page, players = '2') {
  await page.goto('/#/');
  await page.getByRole('button', { name: /Friends/ }).click();
  await page.getByRole('radio', { name: players, exact: true }).check();
  await page.getByRole('button', { name: 'Create room' }).click();
  await expect(page.getByRole('heading', { name: 'Invite your friends' })).toBeVisible();
  return codeOf(page);
}
async function match(person) {
  const a = await person('Asha'), b = await person('Ravi');
  const code = await openRoom(a);
  await b.goto(`/#/room/${code}`);
  await expect(die(a)).toBeEnabled();
  await expect(status(b)).toHaveText('Asha is playing.');
  return { a, b, code };
}

test('a newcomer is asked for a name and can play bots at once', async ({ person, server }) => {
  const page = await person();
  await page.getByRole('button', { name: /Bots/ }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toHaveText(/Enter a name/);
  await page.getByLabel('Name', { exact: true }).fill('Asha');
  await page.getByRole('radio', { name: 'peacock' }).check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('radio', { name: '3', exact: true }).check();
  await server.dice(6, 2, 1, 1, 1);
  await page.getByRole('button', { name: 'Start match' }).click();
  await expect(page.locator('.player')).toHaveCount(4);
  await die(page).click();                                   // 6: four equal choices, so one moves by itself
  await expect(token(page, 'red', 1)).toHaveAccessibleName(/56 steps from home/);
  await die(page).click();                                   // 2
  await expect(token(page, 'red', 1)).toHaveAccessibleName(/54 steps from home/);
  await expect(status(page)).toHaveText('Your turn. Roll the die.', { timeout: 25_000 });   // three bots have played
});

test('two players share one match: roll, choose, capture, reload, finish, rematch', async ({ person, server }) => {
  const { a, b, code } = await match(person);
  await server.place(code, 0, [5, 20, -1, -1]);
  await server.place(code, 1, [35, -1, -1, -1]);
  await a.reload();
  await server.dice(4);
  await die(a).click();
  await expect(status(a)).toHaveText('You rolled 4. Choose a token.');
  await expect(die(a)).toBeDisabled();

  await a.reload();                                          // mid-turn
  await expect(status(a)).toHaveText('You rolled 4. Choose a token.');
  await token(a, 'red', 1).click();
  for (const page of [a, b]) {
    await expect(token(page, 'red', 1)).toHaveAccessibleName(/47 steps from home/);
    await expect(token(page, 'yellow', 1)).toHaveAccessibleName(/in the yard/);
  }
  await expect(status(a)).toHaveText('Your turn. Roll the die.');

  await server.place(code, 0, [56, 56, 56, 54]);
  await server.dice(2);
  await a.reload();
  await die(a).click();
  await expect(a.getByRole('heading', { name: 'You won!' })).toBeVisible();
  await expect(b.getByRole('heading', { name: 'You finished second' })).toBeVisible();
  await expect(a.getByText('+105 XP')).toBeVisible();
  await a.getByRole('button', { name: 'Play again' }).click();
  await expect(a.getByRole('heading', { name: 'Invite your friends' })).toBeVisible();
  await expect(b.getByText('Someone is already waiting for a rematch.')).toBeVisible();
  await b.getByRole('button', { name: 'Play again' }).click();
  await expect(die(a)).toBeEnabled();

  await b.goto('/#/history');
  await expect(b.getByText('2nd', { exact: true })).toBeVisible();
  await a.goto('/#/leaderboard');
  await expect(a.getByRole('row', { name: /Asha \(you\)/ })).toBeVisible();
});

test('clicking quickly or from two tabs rolls once', async ({ person, server }) => {
  const { a, code } = await match(person);
  const tab = await a.context().newPage();
  await tab.goto(`/#/room/${code}`);
  await server.place(code, 0, [5, 20, -1, -1]);
  await server.dice(3, 3, 3);
  const before = (await server.state(code)).action_seq;
  await expect(die(tab)).toBeEnabled();
  await Promise.all([die(a).dblclick(), die(tab).dispatchEvent('click')]);
  await expect(status(a)).toHaveText('You rolled 3. Choose a token.');
  await expect(status(tab)).toHaveText('You rolled 3. Choose a token.');
  expect((await server.state(code)).action_seq).toBe(before + 1);
});

test('keyboard play', async ({ person, server }) => {
  const { a, code } = await match(person);
  await server.place(code, 0, [5, 20, -1, -1]);
  await a.reload();
  await expect(die(a)).toBeEnabled();
  await server.dice(3);
  await a.keyboard.press('Space');
  await expect(status(a)).toHaveText('You rolled 3. Choose a token.');
  await a.keyboard.press('2');
  await expect(token(a, 'red', 2)).toHaveAccessibleName(/33 steps from home/);
});

test('a lost connection is shown and recovers with the latest state', async ({ person, server }) => {
  const { a, b, code } = await match(person);
  await server.place(code, 0, [5, -1, -1, -1]);
  await a.reload(); await expect(die(a)).toBeEnabled();
  await b.context().setOffline(true);
  await expect(b.getByText('Reconnecting')).toBeVisible({ timeout: 30_000 });
  await server.dice(4);
  await die(a).click();
  await expect(token(a, 'red', 1)).toHaveAccessibleName(/47 steps/);
  await b.context().setOffline(false);
  await expect(b.getByText('Reconnecting')).toBeHidden();
  await expect(token(b, 'red', 1)).toHaveAccessibleName(/47 steps/);
  await expect(die(b)).toBeEnabled();
});

test('an absent player is played for, and can take over again', async ({ person, server }) => {
  const { a, b, code } = await match(person);
  await server.place(code, 0, [5, 20, -1, -1]);
  await server.sql("update ludo_players set autoplay = true where seat = 0 and game_id = (select id from ludo_games where room_code = $1)", [code]);
  await server.dice(1);
  await server.sql("update ludo_games set act_at = now() where room_code = $1", [code]);
  await expect(die(b)).toBeEnabled();
  await expect(b.locator('.player', { hasText: 'Asha' })).toContainText('Auto-play');
  await a.getByRole('button', { name: 'Take over again' }).click();
  await expect(a.getByRole('button', { name: 'Take over again' })).toBeHidden();
});

test('leaving hands over the win, and reactions arrive', async ({ person }) => {
  const { a, b } = await match(person);
  await b.getByRole('button', { name: 'Applaud' }).click();
  await expect(a.getByRole('img', { name: 'Applaud' })).toBeVisible();
  await b.getByRole('button', { name: 'Leave match' }).click();
  await b.getByRole('dialog').getByRole('button', { name: 'Leave match' }).click();
  await expect(b.getByRole('heading', { name: 'Ludo' })).toBeVisible();
  await expect(b.getByText('Your match is still going')).toBeHidden();
  await expect(a.getByRole('heading', { name: 'You won!' })).toBeVisible();
});

test('waiting room: copy the code, join by code, return, start early with bots, leave', async ({ person }) => {
  const a = await person('Asha'), b = await person('Ravi');
  const code = await openRoom(a, '4');
  await a.getByRole('button', { name: 'Copy code' }).click();
  expect(await a.evaluate(() => navigator.clipboard.readText())).toBe(code);
  await b.goto('/#/');
  await b.getByRole('button', { name: /Join/ }).click();
  await b.getByLabel('Room code').fill('zz');
  await b.getByRole('button', { name: 'Join room' }).click();
  await expect(b.getByRole('alert')).toHaveText('A room code has six characters.');
  await b.getByLabel('Room code').fill('zzzzzz');
  await b.getByRole('button', { name: 'Join room' }).click();
  await expect(b.getByRole('alert')).toHaveText(/No room has that code/);
  await b.getByLabel('Room code').fill(code.toLowerCase());
  await b.getByRole('button', { name: 'Join room' }).click();
  await expect(a.getByRole('listitem').filter({ hasText: 'Ravi' })).toBeVisible();
  await expect(b.getByRole('button', { name: /Start now/ })).toBeHidden();
  await b.getByRole('button', { name: 'Leave room' }).click();
  await expect(a.getByRole('listitem').filter({ hasText: 'Ravi' })).toBeHidden();
  await a.goto('/#/');
  await a.getByRole('link', { name: /Your room is open/ }).click();
  await a.getByRole('button', { name: 'Start now with bots' }).click();
  await expect(a.locator('.player')).toHaveCount(4);
});

test('quick match brings two strangers together', async ({ person }) => {
  const pages = [await person('Asha'), await person('Ravi')];
  for (const page of pages) {
    await page.goto('/#/');
    await page.getByRole('button', { name: /Play online/ }).click();
    await page.getByRole('button', { name: 'Find players' }).click();
  }
  await expect(die(pages[0])).toBeEnabled();
  expect(codeOf(pages[0])).toBe(codeOf(pages[1]));
});

test('pages, empty states, settings and unknown addresses', async ({ person }) => {
  const page = await person('Asha');
  for (const [link, heading] of [['History', 'No matches yet'], ['Profile', 'Asha'], ['Play', 'Ludo']]) {
    await page.getByRole('navigation').getByRole('link', { name: link, exact: true }).click();
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
  }
  await page.getByRole('navigation').getByRole('link', { name: 'Leaderboard' }).click();
  await expect(page.getByRole('heading', { name: /Leaderboard|No winners yet/ })).toBeVisible();
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('switch', { name: 'Sound' }).uncheck();
  await page.keyboard.press('Escape');
  await page.reload();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('switch', { name: 'Sound' })).not.toBeChecked();
  await page.goto('/#/nowhere');
  await expect(page.getByRole('heading', { name: 'This page does not exist' })).toBeVisible();
  await page.goto('/#/room/ZZZZZZ');
  await expect(page.getByText(/No room has that code/)).toBeVisible();
  await page.getByRole('link', { name: 'Back to home' }).click();
  await expect(page.getByRole('heading', { name: 'Ludo' })).toBeVisible();
});

test('server problems are explained and can be retried', async ({ person }) => {
  const page = await person('Asha');
  await page.goto('/#/');
  await page.route('**/rpc/ludo_me', (route) => route.abort());
  await page.reload();
  await expect(page.getByText(/Cannot reach the game server/)).toBeVisible();
  await page.unroute('**/rpc/ludo_me');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: 'Ludo' })).toBeVisible();
  await page.route('**/rpc/ludo_me', (route) => route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, json: { code: 'PGRST202', message: 'Could not find the function' } }));
  await page.reload();
  await expect(page.getByText(/Run supabase.sql/)).toBeVisible();
});

test('a guest can create an account and continue on another device', async ({ person, request }) => {
  const page = await person('Asha'), email = `asha-${Date.now()}@example.com`;
  await page.goto('/#/profile');
  await page.getByRole('button', { name: 'Create account' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Email').fill(email);
  await dialog.getByLabel('Password').fill('short');
  await dialog.getByRole('button', { name: 'Create account' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Use at least 8 characters.');
  await dialog.getByLabel('Password').fill('correct horse');
  await dialog.getByRole('button', { name: 'Create account' }).click();
  if (REAL) {
    await expect(page.getByText(`Open the link we sent to ${email}`, { exact: false })).toBeVisible();
    let link;
    await expect.poll(async () => {
      const { messages } = await (await request.get(`${process.env.MAILPIT_URL}/api/v1/search?query=to:${email}`)).json();
      if (!messages.length) return false;
      const { Text } = await (await request.get(`${process.env.MAILPIT_URL}/api/v1/message/${messages[0].ID}`)).json();
      link = /https?:\/\/\S*\/verify\?[^\s)]+/.exec(Text)?.[0];
      return Boolean(link);
    }).toBe(true);
    await page.goto(link);
    await page.waitForURL(/127\.0\.0\.1:4174/);
    await expect(page.getByRole('heading', { name: 'Ludo' })).toBeVisible();
    await page.goto('/#/profile');
  }
  await expect(page.getByText(`Signed in as ${email}.`)).toBeVisible();

  const other = await person();
  await other.goto('/#/profile');
  await other.getByRole('button', { name: 'Sign in' }).click();
  await other.getByLabel('Email').fill(email);
  await other.getByLabel('Password').fill('wrong password');
  await other.getByRole('dialog').getByRole('button', { name: 'Sign in' }).click();
  await expect(other.getByRole('alert').filter({ hasText: 'do not match' })).toBeVisible();
  await other.getByLabel('Password').fill('correct horse');
  await other.getByRole('dialog').getByRole('button', { name: 'Sign in' }).click();
  await expect(other.getByRole('heading', { name: 'Asha', level: 1 })).toBeVisible();
  await other.getByRole('button', { name: 'Sign out' }).click();
  await expect(other.getByText(/playing as a guest/)).toBeVisible();
});

test('every screen fits every size, with tokens on their squares', async ({ person, server }) => {
  test.setTimeout(120_000);
  const page = await person('Asha');
  const sizes = [[320, 568], [375, 667], [390, 844], [768, 1024], [820, 1180], [1024, 768], [1280, 800], [1920, 1080], [667, 375], [844, 390]];
  const noSideScroll = async (where) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), where).toBeLessThanOrEqual(0);
  for (const path of ['/', '/leaderboard', '/history', '/profile']) {
    await page.goto(`/#${path}`);
    await expect(page.locator('h1')).toBeVisible();
    for (const [width, height] of sizes) { await page.setViewportSize({ width, height }); await noSideScroll(`${path} ${width}x${height}`); }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  const waiting = await openRoom(page, '4');
  for (const [width, height] of sizes) { await page.setViewportSize({ width, height }); await noSideScroll(`waiting ${width}x${height}`); }
  await page.getByRole('button', { name: /Start now/ }).click();
  await expect(die(page)).toBeEnabled();
  await server.place(waiting, 0, [0, 8, 55, -1]);
  await page.reload();
  await expect(die(page)).toBeEnabled();
  for (const [width, height] of sizes) {
    const where = `table ${width}x${height}`;
    await page.setViewportSize({ width, height });
    await noSideScroll(where);
    // Tokens glide for 0.2 s after a resize.
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState === 'running').length), where).toBe(0);
    const r = await page.evaluate(() => {
      const box = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height }; };
      const board = box(document.querySelector('.board')), art = box(document.querySelector('.board-art')), cell = art.w / 15;
      const at = (n) => box(document.querySelector(`[aria-label*="red token ${n},"]`));
      const want = (col, row) => [art.l + (col + 0.5) * cell, art.t + (row + 0.5) * cell];
      // Seen from red's side: the start square, a star square and the last square before home.
      const off = /** @type {any[]} */ ([[at(1), want(6, 13)], [at(2), want(2, 8)], [at(3), want(7, 9)]]).map(([b, [x, y]]) => Math.hypot(b.x - x, b.y - y) / cell);
      const cards = [...document.querySelectorAll('.player')].map(box), button = box(document.querySelector('.mine .die'));
      const overlaps = cards.filter((c) => c.l < board.r - 1 && c.r > board.l + 1 && c.t < board.b - 1 && c.b > board.t + 1).length;
      const foot = [...document.querySelectorAll('.status, .reactions')].map(box).filter((b) => b.w);
      return { off, overlaps, board, button, footInside: foot.every((b) => b.b <= innerHeight + 1 && b.l >= 0 && b.r <= innerWidth), inside: cards.every((c) => c.l >= 0 && c.r <= innerWidth + 0.5 && c.t >= 0 && c.b <= innerHeight + 0.5), h: innerHeight, w: innerWidth };
    });
    for (const off of r.off) expect(off, `${where} token position`).toBeLessThan(0.1);
    expect(r.overlaps, `${where} cards over the board`).toBe(0);
    expect(r.inside, `${where} cards inside the screen`).toBe(true);
    expect(r.footInside, `${where} status and reactions inside the screen`).toBe(true);
    expect(Math.abs(r.board.w - r.board.h), where).toBeLessThan(2);
    expect(r.board.b, where).toBeLessThanOrEqual(r.h + 1);
    expect(r.board.w / Math.min(r.w, r.h), `${where} board size`).toBeGreaterThan(0.7);
    expect(Math.min(r.button.w, r.button.h), `${where} die size`).toBeGreaterThanOrEqual(44);
  }
});
