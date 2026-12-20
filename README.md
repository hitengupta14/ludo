# Ludo

Online Ludo for two to four people, with bots for empty seats. A static site in
plain JavaScript on top of Supabase. All game rules run inside the database.

## Run it on your computer

```sh
npm install
npm run dev          # http://localhost:4173
```

This needs no Supabase project. It runs the real `supabase.sql` in an embedded
Postgres, and forgets everything when it stops.

## Set up or update Supabase

1. Open **SQL Editor**, paste all of `supabase.sql` and run it. The file is safe
   to run again, and it upgrades a database made by any earlier version. Publish
   the site straight after: old pages cannot talk to the new database.
2. In **Authentication > Sign In / Providers**, keep **Anonymous sign-ins** on.
   Email must be on too if players should be able to create accounts.
3. In **Authentication > URL Configuration**, set the Site URL to the address of
   your site, so confirmation and password links return to it.
4. Put the project URL and *publishable* key in `supabase-config.js`. Both are
   meant to be public. Never put a secret or service role key there.

What the upgrade changes: new columns and three new tables (profiles, results,
rate limits); bots lose their borrowed user id; the unused `notice` column is
dropped; rooms with the wrong number of seats, caused by an old bug, are closed.

## Publish

Upload `index.html`, `styles.css`, `icon.svg`, `supabase-config.js`, `src/`,
`vendor/` and `fonts/` to any static host. There is no build step. On a custom
Supabase domain, add it to `connect-src` in `index.html`.

## How it works

| Where | What |
| --- | --- |
| `supabase.sql` | Tables, dice, rules, bots, turn timer, matchmaking, permissions |
| `src/api.js` | The only file that talks to Supabase |
| `src/game/room.js` | Keeps a room in step with the server |
| `src/game/geometry.js` | Turns a position number into a square on the board |
| `src/game/board.js`, `die.js` | Drawing and animation |
| `src/views/`, `src/dialogs.js` | Screens |

- The browser can only call the functions granted at the end of `supabase.sql`.
  It cannot write a table. `ludo_destination` is the single definition of a legal
  move, and the server tells the client which tokens may move.
- Each change raises the room's `version`. Realtime announces it, and clients
  fetch the whole state with `ludo_poll`. Without realtime they poll instead.
- Rolls and moves carry an action number, so a repeated request is refused.
- There is no scheduler. An overdue turn (a bot, or a player whose time ran out)
  is played when any player in the room next polls. If everyone leaves the page,
  the match waits for someone to return.
- Waiting rooms are deleted after a day without activity and all rooms after a
  week, whenever someone opens a new room. Match results are kept.

## Tests

```sh
npm run check        # lint, types, unit tests, browser tests
```

The browser tests use the installed Google Chrome; set `E2E_CHANNEL` for another
channel. Two suites need more:

```sh
# Simultaneous requests, on an empty Postgres database
TEST_DATABASE_URL=postgres://localhost/ludo_test npm test

# The browser tests on a local Supabase with supabase.sql loaded, anonymous
# sign-ins and email confirmation on, and http://127.0.0.1:4174/ as the site URL
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_KEY=sb_publishable_... MAILPIT_URL=http://127.0.0.1:54324 \
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres E2E_PORT=4174 npm run test:e2e
```

`npm run vendor` rebuilds `vendor/supabase.js` after updating `@supabase/supabase-js`.
