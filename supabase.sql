-- Ludo: complete database schema, rules engine and API.
--
-- Run the whole file in Supabase Dashboard > SQL Editor. It is idempotent and
-- works on a new project as well as on one that already ran an earlier
-- supabase.sql (with or without supabase-bots.sql). Rooms are kept.
--
-- The browser can only call the functions granted at the bottom of this file.
-- It never writes a table, never picks a dice value and never sets a position.
--
-- Token positions: -1 in the yard, 0..50 on the shared track counted from the
-- player's own start, 51..55 on the home lane, 56 home.

begin;

-- ---------------------------------------------------------------- tables --

create table if not exists public.ludo_games (
  id uuid primary key default gen_random_uuid(),
  room_code text not null unique check (room_code ~ '^[A-Z0-9]{6}$'),
  player_count smallint not null check (player_count between 2 and 4),
  status text not null default 'waiting' check (status in ('waiting', 'active', 'finished')),
  current_seat smallint not null default 0,
  roll smallint check (roll between 1 and 6),
  sixes smallint not null default 0,
  awaiting_move boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.ludo_games
  add column if not exists is_public boolean not null default false,
  add column if not exists created_by uuid,
  add column if not exists rules jsonb not null default '{}'::jsonb,
  add column if not exists act_at timestamptz,
  add column if not exists version integer not null default 0,
  add column if not exists action_seq integer not null default 0,
  add column if not exists events jsonb not null default '[]'::jsonb,
  add column if not exists started_at timestamptz,
  add column if not exists finished_at timestamptz,
  add column if not exists next_game_id uuid references public.ludo_games(id) on delete set null,
  drop column if exists notice;

create table if not exists public.ludo_players (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.ludo_games(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  seat smallint not null check (seat between 0 and 3),
  color text not null check (color in ('red', 'green', 'yellow', 'blue')),
  display_name text not null check (char_length(display_name) between 1 and 18),
  tokens jsonb not null default '[-1,-1,-1,-1]'::jsonb
    check (jsonb_typeof(tokens) = 'array' and jsonb_array_length(tokens) = 4),
  finished boolean not null default false,
  joined_at timestamptz not null default now(),
  unique (game_id, seat),
  unique (game_id, color)
);

alter table public.ludo_players
  add column if not exists id uuid not null default gen_random_uuid(),
  add column if not exists is_bot boolean not null default false,
  add column if not exists avatar text not null default 'tiger',
  add column if not exists left_game boolean not null default false,
  add column if not exists autoplay boolean not null default false,
  add column if not exists missed smallint not null default 0,
  add column if not exists last_seen timestamptz not null default now(),
  add column if not exists rank smallint,
  add column if not exists captures smallint not null default 0;

-- The first release keyed players by (game_id, user_id), which cannot hold bots.
do $$
declare v_key text;
begin
  select c.conname into v_key from pg_constraint c
  where c.conrelid = 'public.ludo_players'::regclass and c.contype = 'p' and array_length(c.conkey, 1) > 1;
  if v_key is not null then
    execute format('alter table public.ludo_players drop constraint %I', v_key);
    alter table public.ludo_players add primary key (id);
  end if;
end $$;
alter table public.ludo_players alter column user_id drop not null;
update public.ludo_players set user_id = null where is_bot and user_id is not null;
create unique index if not exists ludo_human_one_seat on public.ludo_players(game_id, user_id) where not is_bot;
create index if not exists ludo_players_user on public.ludo_players(user_id);
create index if not exists ludo_games_status on public.ludo_games(status, updated_at);

-- Earlier versions seated the wrong number of bots. Rooms damaged by that can
-- never be played, so close them instead of offering them for resume.
update public.ludo_games g set status = 'finished', act_at = null
where g.status <> 'finished' and (
  exists (select 1 from public.ludo_players p where p.game_id = g.id and p.seat >= g.player_count)
  or (g.status = 'active' and (select count(*) from public.ludo_players p where p.game_id = g.id) <> g.player_count));

create table if not exists public.ludo_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 18),
  avatar text not null default 'tiger',
  xp integer not null default 0,
  games integer not null default 0,
  wins integer not null default 0,
  bot_games integer not null default 0,
  bot_wins integer not null default 0,
  captures integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists ludo_profiles_rank on public.ludo_profiles(wins desc, xp desc) where games > 0;

create table if not exists public.ludo_results (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null,                       -- kept after the room is cleaned up
  user_id uuid not null references auth.users(id) on delete cascade,
  rank smallint not null,
  left_early boolean not null default false,
  online boolean not null,
  captures smallint not null default 0,
  xp integer not null default 0,
  players jsonb not null,
  duration_seconds integer not null default 0,
  finished_at timestamptz not null default now(),
  unique (game_id, user_id)
);
create index if not exists ludo_results_user on public.ludo_results(user_id, finished_at desc);

create table if not exists public.ludo_limits (
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  window_start timestamptz not null default now(),
  hits integer not null default 1,
  primary key (user_id, action)
);

-- Functions are recreated below, so drop every older signature first.
drop policy if exists "members can read their game" on public.ludo_games;
drop policy if exists "members can read game players" on public.ludo_players;
do $$
declare v_fn regprocedure;
begin
  for v_fn in select p.oid::regprocedure from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname like 'ludo\_%'
  loop execute format('drop function %s', v_fn); end loop;
end $$;

-- --------------------------------------------------------------- helpers --

create function public.ludo_uid() returns uuid language plpgsql stable set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  return auth.uid();
end $$;

create function public.ludo_is_member(p_game_id uuid) returns boolean
language sql security definer stable set search_path = public, pg_temp as $$
  select exists (select 1 from ludo_players
    where game_id = p_game_id and user_id = auth.uid() and not is_bot and not left_game);
$$;

-- Unbiased 0..p_sides-1 from the operating system's CSPRNG (random() is predictable).
create function public.ludo_random(p_sides integer) returns integer
language plpgsql volatile set search_path = public, pg_temp as $$
declare v_byte integer;
begin
  loop
    v_byte := get_byte(uuid_send(gen_random_uuid()), 0);
    if v_byte < 256 - mod(256, p_sides) then return mod(v_byte, p_sides); end if;
  end loop;
end $$;

create function public.ludo_dice() returns integer
language sql volatile set search_path = public, pg_temp as $$ select ludo_random(6) + 1 $$;

create function public.ludo_new_code() returns text
language plpgsql volatile set search_path = public, pg_temp as $$
declare
  v_letters constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';  -- no 0/O or 1/I
  v_code text;
begin
  loop
    select string_agg(substr(v_letters, ludo_random(32) + 1, 1), '') into v_code from generate_series(1, 6);
    exit when not exists (select 1 from ludo_games where room_code = v_code);
  end loop;
  return v_code;
end $$;

create function public.ludo_clean_name(p_name text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select btrim(left(btrim(regexp_replace(regexp_replace(coalesce(p_name, ''),
    '[[:cntrl:]<>&"''`\\\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]', '', 'g'), '\s+', ' ', 'g')), 18));
$$;

create function public.ludo_clean_rules(p_rules jsonb) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'blocks', p_rules -> 'blocks' is distinct from 'false'::jsonb,
    'capture_bonus', p_rules -> 'capture_bonus' is distinct from 'false'::jsonb,
    'home_bonus', p_rules -> 'home_bonus' is distinct from 'false'::jsonb,
    'turn_seconds', case p_rules ->> 'turn_seconds' when '15' then 15 when '60' then 60 else 30 end);
$$;

-- True while the caller is inside the allowance.
create function public.ludo_allow(p_action text, p_max integer, p_window interval) returns boolean
language plpgsql set search_path = public, pg_temp as $$
declare v_hits integer;
begin
  insert into ludo_limits as l (user_id, action) values (auth.uid(), p_action)
  on conflict (user_id, action) do update set
    hits = case when l.window_start < now() - p_window then 1 else l.hits + 1 end,
    window_start = case when l.window_start < now() - p_window then now() else l.window_start end
  returning hits into v_hits;
  return v_hits <= p_max;
end $$;

create function public.ludo_start_index(p_color text) returns integer
language sql immutable set search_path = public, pg_temp as $$
  select case p_color when 'red' then 0 when 'green' then 13 when 'yellow' then 26 when 'blue' then 39 end;
$$;

-- Two players sit at opposite corners, so neither starts right behind the other.
create function public.ludo_seat_color(p_player_count integer, p_seat integer) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when p_player_count = 2 then (array['red','yellow'])[p_seat + 1]
    else (array['red','green','yellow','blue'])[p_seat + 1] end;
$$;

-- Appends to the short event log clients animate from, and bumps the version.
create function public.ludo_emit(p_game_id uuid, p_event jsonb) returns void
language sql set search_path = public, pg_temp as $$
  update ludo_games g set version = g.version + 1, updated_at = clock_timestamp(), events = (
    select jsonb_agg(s.e order by s.ord) from (
      select t.e, t.ord from jsonb_array_elements(
        g.events || jsonb_build_array(p_event || jsonb_build_object('v', g.version + 1))) with ordinality as t(e, ord)
      order by t.ord desc limit 20) s)
  where g.id = p_game_id;
$$;

-- --------------------------------------------------------- rules engine --
-- Everything in this section assumes the caller holds the ludo_games row lock.

-- The only definition of a legal move: the destination, or null when illegal.
create function public.ludo_destination(p_game_id uuid, p_seat integer, p_token integer, p_roll integer)
returns integer language plpgsql stable set search_path = public, pg_temp as $$
declare v_pos integer; v_start integer; v_blocks boolean;
begin
  if p_roll is null or p_roll not between 1 and 6 or p_token not between 0 and 3 then return null; end if;
  select (p.tokens ->> p_token)::integer, ludo_start_index(p.color), g.rules -> 'blocks' is distinct from 'false'::jsonb
    into v_pos, v_start, v_blocks
    from ludo_players p join ludo_games g on g.id = p.game_id
    where p.game_id = p_game_id and p.seat = p_seat and not p.finished and not p.left_game;
  if v_pos is null then return null; end if;
  if v_pos = -1 then return case when p_roll = 6 then 0 end; end if;
  if v_pos + p_roll > 56 then return null; end if;
  -- Two tokens of one opponent on a square form a block nobody else may pass.
  if v_blocks and exists (
    select 1 from ludo_players o cross join lateral jsonb_array_elements_text(o.tokens) as t(pos)
    where o.game_id = p_game_id and o.seat <> p_seat and t.pos::integer between 0 and 50
      and mod(ludo_start_index(o.color) + t.pos::integer - v_start - v_pos + 104, 52) between 1 and least(p_roll, 50 - v_pos)
    group by o.seat, t.pos having count(*) >= 2) then return null; end if;
  return v_pos + p_roll;
end $$;

create function public.ludo_legal_tokens(p_game_id uuid, p_seat integer, p_roll integer) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(i order by i), '[]'::jsonb) from generate_series(0, 3) i
  where ludo_destination(p_game_id, p_seat, i, p_roll) is not null;
$$;

create function public.ludo_is_safe(p_tile integer) returns boolean
language sql immutable set search_path = public, pg_temp as $$ select p_tile in (0, 8, 13, 21, 26, 34, 39, 47) $$;

-- Opponent tokens that landing on this position would send back.
create function public.ludo_targets(p_game_id uuid, p_seat integer, p_position integer)
returns table (seat integer, token integer, pos integer)
language sql stable set search_path = public, pg_temp as $$
  select o.seat::integer, (t.ord - 1)::integer, t.pos::integer
  from ludo_players me join ludo_players o on o.game_id = me.game_id and o.seat <> me.seat
  cross join lateral jsonb_array_elements_text(o.tokens) with ordinality as t(pos, ord)
  where me.game_id = p_game_id and me.seat = p_seat
    and p_position between 0 and 50 and t.pos::integer between 0 and 50
    and not ludo_is_safe(mod(ludo_start_index(me.color) + p_position, 52))
    and mod(ludo_start_index(o.color) + t.pos::integer, 52) = mod(ludo_start_index(me.color) + p_position, 52);
$$;

-- How many opponent tokens sit 1..6 squares behind a position (0 when safe).
create function public.ludo_danger(p_game_id uuid, p_seat integer, p_position integer) returns integer
language sql stable set search_path = public, pg_temp as $$
  select count(*)::integer from ludo_players me
  join ludo_players o on o.game_id = me.game_id and o.seat <> me.seat and not o.left_game
  cross join lateral jsonb_array_elements_text(o.tokens) as t(pos)
  cross join lateral (select mod(ludo_start_index(me.color) + p_position - ludo_start_index(o.color) - t.pos::integer + 104, 52) as gap) d
  where me.game_id = p_game_id and me.seat = p_seat and p_position between 0 and 50
    and not ludo_is_safe(mod(ludo_start_index(me.color) + p_position, 52))
    and t.pos::integer between 0 and 50 and d.gap between 1 and 6 and t.pos::integer + d.gap <= 50;
$$;

-- Move choice for bots, timed-out turns and auto-play.
create function public.ludo_pick_token(p_game_id uuid, p_seat integer, p_roll integer) returns integer
language sql stable set search_path = public, pg_temp as $$
  select m.i from (
    select i, (p.tokens ->> i)::integer as pos, ludo_destination(p_game_id, p_seat, i, p_roll) as dest, p.color
    from ludo_players p, generate_series(0, 3) i where p.game_id = p_game_id and p.seat = p_seat) m
  where m.dest is not null
  order by (select 100 * count(*) from ludo_targets(p_game_id, p_seat, m.dest))
    + case when m.dest = 56 then 90 when m.pos = -1 then 60 when m.dest > 50 and m.pos <= 50 then 45
        when m.dest <= 50 and ludo_is_safe(mod(ludo_start_index(m.color) + m.dest, 52)) then 35 else 0 end
    + 25 * ludo_danger(p_game_id, p_seat, m.pos) - 25 * ludo_danger(p_game_id, p_seat, m.dest)
    + m.pos / 4.0 desc, m.i
  limit 1;
$$;

create function public.ludo_next_seat(p_game_id uuid, p_current integer) returns integer
language sql stable set search_path = public, pg_temp as $$
  select coalesce((select p.seat::integer from ludo_players p join ludo_games g on g.id = p.game_id
    where p.game_id = p_game_id and not p.finished and not p.left_game and p.seat <> p_current
    order by mod(p.seat - p_current + g.player_count, g.player_count) limit 1), p_current);
$$;

-- When the server may act for the current seat. p_delay leaves time for animation.
create function public.ludo_set_deadline(p_game_id uuid, p_delay interval) returns void
language sql set search_path = public, pg_temp as $$
  update ludo_games g set act_at = clock_timestamp() + p_delay
    + case when p.is_bot or p.autoplay then interval '0' else make_interval(secs => coalesce((g.rules ->> 'turn_seconds')::integer, 30)) end
  from ludo_players p where g.id = p_game_id and p.game_id = g.id and p.seat = g.current_seat;
$$;

create function public.ludo_finish(p_game_id uuid) returns void
language plpgsql set search_path = public, pg_temp as $$
declare v_game ludo_games%rowtype; v_players jsonb; v_online boolean; v_p record; v_xp integer;
begin
  update ludo_players p set rank = r.place from (
    select id, (select count(*) from ludo_players where game_id = p_game_id and rank is not null)
      + row_number() over (order by finished desc, left_game,
          (select sum(t.pos::integer) from jsonb_array_elements_text(tokens) as t(pos)) desc, seat) as place
    from ludo_players where game_id = p_game_id and rank is null) r where p.id = r.id;
  update ludo_games set status = 'finished', roll = null, awaiting_move = false, act_at = null, finished_at = now()
    where id = p_game_id returning * into v_game;
  select jsonb_agg(jsonb_build_object('name', display_name, 'avatar', avatar, 'color', color, 'rank', rank, 'is_bot', is_bot) order by rank),
    count(*) filter (where not is_bot) >= 2 into v_players, v_online from ludo_players where game_id = p_game_id;
  for v_p in select * from ludo_players where game_id = p_game_id and user_id is not null and not is_bot order by user_id loop
    v_xp := case when v_p.left_game and not v_p.finished then 0
      else v_p.captures * 5 + case when v_online then case when v_p.rank = 1 then 100 else 30 end
        else case when v_p.rank = 1 then 40 else 10 end end end;
    insert into ludo_results(game_id, user_id, rank, left_early, online, captures, xp, players, duration_seconds)
    values (p_game_id, v_p.user_id, v_p.rank, v_p.left_game and not v_p.finished, v_online, v_p.captures, v_xp, v_players,
      extract(epoch from now() - coalesce(v_game.started_at, v_game.created_at))::integer)
    on conflict do nothing;
    update ludo_profiles set xp = xp + v_xp, captures = captures + v_p.captures,
      games = games + v_online::integer, wins = wins + (v_online and v_p.rank = 1)::integer,
      bot_games = bot_games + (not v_online)::integer, bot_wins = bot_wins + (not v_online and v_p.rank = 1)::integer
      where user_id = v_p.user_id;
  end loop;
  perform ludo_emit(p_game_id, jsonb_build_object('t', 'over'));
end $$;

-- The match ends once one contender, or no human contender, is left.
create function public.ludo_finish_if_over(p_game_id uuid) returns boolean
language plpgsql set search_path = public, pg_temp as $$
declare v_left integer; v_humans integer;
begin
  select count(*), count(*) filter (where not is_bot) into v_left, v_humans
    from ludo_players where game_id = p_game_id and not finished and not left_game;
  if v_left > 1 and v_humans > 0 then return false; end if;
  perform ludo_finish(p_game_id);
  return true;
end $$;

create function public.ludo_do_roll(p_game_id uuid) returns void
language plpgsql set search_path = public, pg_temp as $$
declare v_game ludo_games%rowtype; v_roll integer; v_sixes integer; v_outcome text;
begin
  select * into v_game from ludo_games where id = p_game_id;
  v_roll := ludo_dice();
  v_sixes := case when v_roll = 6 then v_game.sixes + 1 else 0 end;
  v_outcome := case when v_sixes >= 3 then 'void'
    when ludo_legal_tokens(p_game_id, v_game.current_seat, v_roll) = '[]'::jsonb then 'pass' else 'move' end;
  if v_outcome = 'move' then
    update ludo_games set roll = v_roll, sixes = v_sixes, awaiting_move = true, action_seq = action_seq + 1 where id = p_game_id;
  else
    update ludo_games set roll = null, sixes = 0, awaiting_move = false, action_seq = action_seq + 1,
      current_seat = ludo_next_seat(p_game_id, v_game.current_seat) where id = p_game_id;
  end if;
  perform ludo_set_deadline(p_game_id, case when v_outcome = 'move' then interval '1.3 seconds' else interval '2.2 seconds' end);
  perform ludo_emit(p_game_id, jsonb_build_object('t', 'roll', 'seat', v_game.current_seat, 'value', v_roll, 'outcome', v_outcome));
end $$;

create function public.ludo_do_move(p_game_id uuid, p_token integer) returns void
language plpgsql set search_path = public, pg_temp as $$
declare
  v_game ludo_games%rowtype; v_me ludo_players%rowtype; v_dest integer; v_from integer;
  v_hit record; v_hits jsonb := '[]'::jsonb; v_done boolean; v_bonus text; v_rank integer;
begin
  select * into v_game from ludo_games where id = p_game_id;
  select * into v_me from ludo_players where game_id = p_game_id and seat = v_game.current_seat;
  v_dest := ludo_destination(p_game_id, v_me.seat, p_token, v_game.roll);
  if v_dest is null then raise exception 'That token cannot move %.', v_game.roll; end if;
  v_from := (v_me.tokens ->> p_token)::integer;

  for v_hit in select * from ludo_targets(p_game_id, v_me.seat, v_dest) loop
    update ludo_players set tokens = jsonb_set(tokens, array[v_hit.token::text], '-1'::jsonb)
      where game_id = p_game_id and seat = v_hit.seat;
    v_hits := v_hits || jsonb_build_object('seat', v_hit.seat, 'token', v_hit.token, 'from', v_hit.pos);
  end loop;
  update ludo_players set tokens = jsonb_set(tokens, array[p_token::text], to_jsonb(v_dest)),
    captures = captures + jsonb_array_length(v_hits) where id = v_me.id returning tokens = '[56,56,56,56]'::jsonb into v_done;

  if v_done then
    select count(*) + 1 into v_rank from ludo_players where game_id = p_game_id and finished;
    update ludo_players set finished = true, rank = v_rank where id = v_me.id;
  else
    v_bonus := case
      when v_hits <> '[]'::jsonb and v_game.rules -> 'capture_bonus' is distinct from 'false'::jsonb then 'capture'
      when v_dest = 56 and v_game.rules -> 'home_bonus' is distinct from 'false'::jsonb then 'home'
      when v_game.roll = 6 then 'six' end;
  end if;
  update ludo_games set roll = null, awaiting_move = false, action_seq = action_seq + 1,
    sixes = case when v_bonus is null then 0 else sixes end,
    current_seat = case when v_bonus is null then ludo_next_seat(p_game_id, v_me.seat) else current_seat end
    where id = p_game_id;
  perform ludo_set_deadline(p_game_id, interval '1 second' + interval '0.16 seconds' * greatest(v_dest - greatest(v_from, 0), 1)
    + interval '0.6 seconds' * least(jsonb_array_length(v_hits), 1));
  perform ludo_emit(p_game_id, jsonb_build_object('t', 'move', 'seat', v_me.seat, 'token', p_token, 'from', v_from, 'to', v_dest,
    'captured', v_hits, 'bonus', v_bonus, 'rank', v_rank));
  if v_done then perform ludo_finish_if_over(p_game_id); end if;
end $$;

-- One overdue server action: a bot, an auto-playing seat, or a turn that timed out.
create function public.ludo_step(p_game_id uuid) returns void
language plpgsql set search_path = public, pg_temp as $$
declare v_game ludo_games%rowtype; v_me ludo_players%rowtype;
begin
  select * into v_game from ludo_games where id = p_game_id;
  select * into v_me from ludo_players where game_id = p_game_id and seat = v_game.current_seat;
  -- A turn counts as missed once: its forced move follows the forced roll.
  if not v_me.is_bot and not v_me.autoplay and (v_me.missed = 0 or not v_game.awaiting_move) then
    update ludo_players set missed = missed + 1, autoplay = missed + 1 >= 2 where id = v_me.id returning * into v_me;
    perform ludo_emit(p_game_id, jsonb_build_object('t', case when v_me.autoplay then 'autoplay' else 'timeout' end, 'seat', v_me.seat));
  end if;
  if v_game.awaiting_move then
    perform ludo_do_move(p_game_id, ludo_pick_token(p_game_id, v_me.seat, v_game.roll));
  else
    perform ludo_do_roll(p_game_id);
    -- Finish a timed-out turn promptly instead of waiting a second full timer.
    update ludo_games set act_at = least(act_at, clock_timestamp() + interval '1.3 seconds')
      where id = p_game_id and awaiting_move;
  end if;
end $$;

-- --------------------------------------------------------------- rooms --

-- Volatile on purpose: a stable function would not see rows written by the
-- statement that calls it.
create function public.ludo_snapshot(p_game_id uuid) returns jsonb
language sql volatile set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', g.id, 'code', g.room_code, 'status', g.status, 'is_public', g.is_public, 'player_count', g.player_count,
    'rules', ludo_clean_rules(g.rules), 'turn', g.current_seat, 'roll', g.roll, 'awaiting', g.awaiting_move,
    'seq', g.action_seq, 'version', g.version, 'events', g.events,
    'act_in_ms', (extract(epoch from g.act_at - clock_timestamp()) * 1000)::integer,
    'legal', case when g.status = 'active' and g.awaiting_move then ludo_legal_tokens(g.id, g.current_seat, g.roll) else '[]'::jsonb end,
    'me', (select seat from ludo_players where game_id = g.id and user_id = auth.uid() and not is_bot),
    'host', (select min(seat) from ludo_players where game_id = g.id and not is_bot and not left_game),
    'rematch', (select room_code from ludo_games n where n.id = g.next_game_id),
    'xp', (select xp from ludo_results r where r.game_id = g.id and r.user_id = auth.uid()),
    'duration', extract(epoch from coalesce(g.finished_at, now()) - g.started_at)::integer,
    'players', (select jsonb_agg(jsonb_build_object('seat', seat, 'color', color, 'name', display_name, 'avatar', avatar,
        'is_bot', is_bot, 'left', left_game, 'autoplay', autoplay, 'online', is_bot or last_seen > now() - interval '25 seconds',
        'tokens', tokens, 'finished', finished, 'rank', rank, 'captures', captures) order by seat)
      from ludo_players where game_id = g.id))
  from ludo_games g where g.id = p_game_id;
$$;

create function public.ludo_begin(p_game_id uuid) returns void
language plpgsql set search_path = public, pg_temp as $$
begin
  update ludo_games set status = 'active', started_at = now(), current_seat = (select min(seat) from ludo_players where game_id = p_game_id)
    where id = p_game_id;
  perform ludo_set_deadline(p_game_id, interval '2 seconds');
  perform ludo_emit(p_game_id, jsonb_build_object('t', 'start'));
end $$;

create function public.ludo_add_bots(p_game_id uuid, p_count integer) returns void
language sql set search_path = public, pg_temp as $$
  insert into ludo_players(game_id, seat, color, display_name, avatar, is_bot)
  select g.id, s, ludo_seat_color(g.player_count, s), (array['Chanda','Bholu','Mithu','Gajju'])[s + 1],
    (array['owl','monkey','parrot','elephant'])[s + 1], true
  from ludo_games g, generate_series(0, g.player_count - 1) s
  where g.id = p_game_id and not exists (select 1 from ludo_players p where p.game_id = g.id and p.seat = s)
  order by s desc limit p_count;
$$;

-- Seats the caller in the first free seat and starts the match once it is full.
create function public.ludo_sit(p_game_id uuid) returns void
language plpgsql set search_path = public, pg_temp as $$
declare v_count integer; v_seat integer;
begin
  select player_count into v_count from ludo_games where id = p_game_id;
  select s into v_seat from generate_series(0, v_count - 1) s
    where not exists (select 1 from ludo_players p where p.game_id = p_game_id and p.seat = s) order by s limit 1;
  insert into ludo_players(game_id, user_id, seat, color, display_name, avatar)
    select p_game_id, user_id, v_seat, ludo_seat_color(v_count, v_seat), display_name, avatar
    from ludo_profiles where user_id = auth.uid();
  if not found then raise exception 'Choose a name before you play.'; end if;
  perform ludo_emit(p_game_id, jsonb_build_object('t', 'join', 'seat', v_seat));
  if (select count(*) from ludo_players where game_id = p_game_id) = v_count then perform ludo_begin(p_game_id); end if;
end $$;

create function public.ludo_open_room(p_player_count integer, p_bot_count integer, p_public boolean, p_rules jsonb) returns uuid
language plpgsql set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if not ludo_allow('create', 15, interval '10 minutes') then raise exception 'Too many new rooms. Try again in a few minutes.'; end if;
  -- Housekeeping: nothing can be resumed after this long. Results are stored separately.
  delete from ludo_games where (status = 'waiting' and updated_at < now() - interval '1 day')
    or updated_at < now() - interval '7 days';
  insert into ludo_games(room_code, player_count, is_public, rules, created_by)
    values (ludo_new_code(), p_player_count, p_public, ludo_clean_rules(p_rules), auth.uid()) returning id into v_id;
  perform ludo_add_bots(v_id, p_bot_count);
  perform ludo_sit(v_id);
  return v_id;
end $$;

-- ----------------------------------------------------------- public API --

create function public.ludo_me() returns jsonb
language plpgsql security definer stable set search_path = public, pg_temp as $$
begin
  perform ludo_uid();
  return jsonb_build_object(
    'profile', (select to_jsonb(p) - 'user_id' from ludo_profiles p where user_id = auth.uid()),
    'game', (select jsonb_build_object('id', g.id, 'code', g.room_code, 'status', g.status)
      from ludo_games g join ludo_players p on p.game_id = g.id
      where p.user_id = auth.uid() and not p.is_bot and not p.left_game and not p.finished
        and g.status <> 'finished' and g.updated_at > now() - interval '1 day'
      order by g.status, g.updated_at desc limit 1));
end $$;

create function public.ludo_save_profile(p_name text, p_avatar text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_name text := ludo_clean_name(p_name);
begin
  perform ludo_uid();
  if v_name = '' then raise exception 'Enter a name with at least one letter or number.'; end if;
  if p_avatar is null or p_avatar not in ('tiger','elephant','peacock','owl','monkey','parrot','panda','fox') then
    raise exception 'Choose one of the listed avatars.'; end if;
  insert into ludo_profiles(user_id, display_name, avatar) values (auth.uid(), v_name, p_avatar)
    on conflict (user_id) do update set display_name = excluded.display_name, avatar = excluded.avatar;
  return ludo_me();
end $$;

create function public.ludo_create_room(p_player_count integer, p_bot_count integer, p_rules jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform ludo_uid();
  if p_player_count is null or p_player_count not between 2 and 4 then raise exception 'Choose 2, 3 or 4 players.'; end if;
  if p_bot_count is null or p_bot_count not between 0 and p_player_count - 1 then raise exception 'Too many bots for this table.'; end if;
  return ludo_snapshot(ludo_open_room(p_player_count, p_bot_count, false, p_rules));
end $$;

-- Failures come back as {"error"} so the attempt counter is committed: room
-- codes are the only secret protecting a private room.
create function public.ludo_join_room(p_room_code text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_game ludo_games%rowtype; v_me ludo_players%rowtype;
begin
  perform ludo_uid();
  if not ludo_allow('join', 30, interval '5 minutes') then
    return jsonb_build_object('error', 'Too many attempts. Wait a few minutes and try again.'); end if;
  select * into v_game from ludo_games where room_code = upper(btrim(p_room_code)) for update;
  if not found then return jsonb_build_object('error', 'No room has that code. Check it and try again.'); end if;
  select * into v_me from ludo_players where game_id = v_game.id and user_id = auth.uid() and not is_bot;
  if v_me.left_game then return jsonb_build_object('error', 'You left this match, so you cannot rejoin it.'); end if;
  if v_me.id is null then
    if v_game.status <> 'waiting' then return jsonb_build_object('error', 'That match has already started.'); end if;
    if (select count(*) from ludo_players where game_id = v_game.id) >= v_game.player_count then
      return jsonb_build_object('error', 'That room is full.'); end if;
    perform ludo_sit(v_game.id);
  end if;
  return ludo_snapshot(v_game.id);
end $$;

create function public.ludo_quick_match(p_player_count integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  perform ludo_uid();
  if p_player_count is null or p_player_count not between 2 and 4 then raise exception 'Choose 2, 3 or 4 players.'; end if;
  -- One matchmaker at a time, so two people searching together share a table.
  perform pg_advisory_xact_lock(hashtext('ludo_quick_match'), p_player_count);
  select g.id into v_id from ludo_games g join ludo_players p on p.game_id = g.id
    where g.status = 'waiting' and g.is_public and g.player_count = p_player_count and p.user_id = auth.uid() limit 1;
  if v_id is not null then return ludo_snapshot(v_id); end if;
  select g.id into v_id from ludo_games g
    where g.status = 'waiting' and g.is_public and g.player_count = p_player_count
      and exists (select 1 from ludo_players p where p.game_id = g.id and p.last_seen > now() - interval '25 seconds')
    order by g.created_at limit 1 for update;
  if v_id is not null and exists (select 1 from ludo_games where id = v_id and status = 'waiting') then
    delete from ludo_players where game_id = v_id and last_seen < now() - interval '45 seconds' and not is_bot;
    if (select count(*) from ludo_players where game_id = v_id) < p_player_count then
      perform ludo_sit(v_id);
      return ludo_snapshot(v_id);
    end if;
  end if;
  return ludo_snapshot(ludo_open_room(p_player_count, 0, true, '{}'));
end $$;

-- The host can start early; bots take the empty seats.
create function public.ludo_start(p_game_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_game ludo_games%rowtype;
begin
  perform ludo_uid();
  select * into v_game from ludo_games where id = p_game_id for update;
  if not ludo_is_member(p_game_id) then raise exception 'You are not in this room.'; end if;
  if v_game.status = 'waiting' then
    if (select user_id from ludo_players where game_id = p_game_id and not is_bot order by seat limit 1) <> auth.uid() then
      raise exception 'Only the host can start the match.'; end if;
    perform ludo_add_bots(p_game_id, 3);
    perform ludo_begin(p_game_id);
  end if;
  return ludo_snapshot(p_game_id);
end $$;

-- Heartbeat, reconnect and clock in one call. Any member may trigger an overdue
-- server action, but nobody can trigger one early or influence its result.
create function public.ludo_poll(p_game_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_game ludo_games%rowtype;
begin
  perform ludo_uid();
  if not ludo_is_member(p_game_id) then raise exception 'You are not in this room.'; end if;
  select * into v_game from ludo_games where id = p_game_id;
  if v_game.status = 'active' and (v_game.act_at is null or v_game.act_at <= clock_timestamp()) then
    select * into v_game from ludo_games where id = p_game_id for update;
    if v_game.status = 'active' and v_game.act_at is null then perform ludo_set_deadline(p_game_id, interval '1 second');
    elsif v_game.status = 'active' and v_game.act_at <= clock_timestamp() then perform ludo_step(p_game_id); end if;
  end if;
  -- After the game row: every function locks in that order, so they cannot deadlock.
  update ludo_players set last_seen = now()
    where game_id = p_game_id and user_id = auth.uid() and last_seen < now() - interval '4 seconds';
  return ludo_snapshot(p_game_id);
end $$;

-- Locks the game and proves that it is the caller's turn for this exact action.
create function public.ludo_claim_turn(p_game_id uuid, p_seq integer, p_moving boolean) returns void
language plpgsql set search_path = public, pg_temp as $$
declare v_game ludo_games%rowtype; v_me ludo_players%rowtype;
begin
  perform ludo_uid();
  select * into v_game from ludo_games where id = p_game_id for update;
  select * into v_me from ludo_players where game_id = p_game_id and user_id = auth.uid() and not is_bot and not left_game;
  if v_me.id is null then raise exception 'You are not in this room.'; end if;
  if v_game.status <> 'active' then raise exception 'This match is not in progress.'; end if;
  if v_me.seat <> v_game.current_seat then raise exception 'It is not your turn.'; end if;
  if p_seq is distinct from v_game.action_seq then raise exception 'That action was already handled.'; end if;
  if v_game.awaiting_move <> p_moving then
    raise exception '%', case when p_moving then 'Roll the dice first.' else 'Move a token before rolling again.' end; end if;
  update ludo_players set missed = 0, autoplay = false, last_seen = now() where id = v_me.id;
end $$;

create function public.ludo_roll(p_game_id uuid, p_seq integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform ludo_claim_turn(p_game_id, p_seq, false);
  perform ludo_do_roll(p_game_id);
  return ludo_snapshot(p_game_id);
end $$;

create function public.ludo_move_token(p_game_id uuid, p_seq integer, p_token integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform ludo_claim_turn(p_game_id, p_seq, true);
  perform ludo_do_move(p_game_id, p_token);
  return ludo_snapshot(p_game_id);
end $$;

-- Take control back after auto-play.
create function public.ludo_resume(p_game_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_game ludo_games%rowtype; v_seat integer;
begin
  perform ludo_uid();
  select * into v_game from ludo_games where id = p_game_id for update;
  if not ludo_is_member(p_game_id) then raise exception 'You are not in this room.'; end if;
  update ludo_players set autoplay = false, missed = 0, last_seen = now()
    where game_id = p_game_id and user_id = auth.uid() and autoplay returning seat into v_seat;
  if v_seat is not null and v_game.status = 'active' then
    if v_seat = v_game.current_seat then perform ludo_set_deadline(p_game_id, interval '0'); end if;
    perform ludo_emit(p_game_id, jsonb_build_object('t', 'resume', 'seat', v_seat));
  end if;
  return ludo_snapshot(p_game_id);
end $$;

create function public.ludo_leave(p_game_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_game ludo_games%rowtype; v_me ludo_players%rowtype;
begin
  perform ludo_uid();
  select * into v_game from ludo_games where id = p_game_id for update;
  select * into v_me from ludo_players where game_id = p_game_id and user_id = auth.uid() and not is_bot and not left_game;
  if v_me.id is null or v_game.status = 'finished' then return; end if;
  if v_game.status = 'waiting' then
    delete from ludo_players where id = v_me.id;
    if exists (select 1 from ludo_players where game_id = p_game_id and not is_bot) then
      perform ludo_emit(p_game_id, jsonb_build_object('t', 'leave', 'seat', v_me.seat, 'name', v_me.display_name));
    else delete from ludo_games where id = p_game_id; end if;
    return;
  end if;
  update ludo_players set left_game = true, tokens = case when finished then tokens else '[-1,-1,-1,-1]'::jsonb end where id = v_me.id;
  perform ludo_emit(p_game_id, jsonb_build_object('t', 'leave', 'seat', v_me.seat, 'name', v_me.display_name));
  if ludo_finish_if_over(p_game_id) then return; end if;
  if v_game.current_seat = v_me.seat then
    update ludo_games set current_seat = ludo_next_seat(p_game_id, v_me.seat), roll = null, sixes = 0, awaiting_move = false,
      action_seq = action_seq + 1 where id = p_game_id;
    perform ludo_set_deadline(p_game_id, interval '1 second');
  end if;
end $$;

-- The first player to ask opens the next room; everyone else joins that one.
create function public.ludo_rematch(p_game_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_game ludo_games%rowtype; v_next ludo_games%rowtype; v_id uuid;
begin
  perform ludo_uid();
  select * into v_game from ludo_games where id = p_game_id for update;
  if not ludo_is_member(p_game_id) then raise exception 'You are not in this room.'; end if;
  if v_game.status <> 'finished' then raise exception 'This match is still being played.'; end if;
  select * into v_next from ludo_games where id = v_game.next_game_id;
  if v_next.id is not null then return ludo_join_room(v_next.room_code); end if;
  v_id := ludo_open_room(v_game.player_count,
    (select count(*)::integer from ludo_players where game_id = p_game_id and is_bot), false, v_game.rules);
  update ludo_games set next_game_id = v_id where id = p_game_id;
  perform ludo_emit(p_game_id, jsonb_build_object('t', 'rematch', 'seat',
    (select seat from ludo_players where game_id = p_game_id and user_id = auth.uid() and not is_bot)));
  return ludo_snapshot(v_id);
end $$;

-- Preset reactions only: nothing to moderate.
create function public.ludo_react(p_game_id uuid, p_reaction text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_seat integer;
begin
  perform ludo_uid();
  if p_reaction is null or p_reaction not in ('laugh','wow','cry','angry','clap','luck') then raise exception 'Unknown reaction.'; end if;
  if not ludo_allow('react', 12, interval '30 seconds') then raise exception 'Slow down a little.'; end if;
  perform 1 from ludo_games where id = p_game_id for update;
  select seat into v_seat from ludo_players where game_id = p_game_id and user_id = auth.uid() and not is_bot and not left_game;
  if v_seat is null then raise exception 'You are not in this room.'; end if;
  perform ludo_emit(p_game_id, jsonb_build_object('t', 'react', 'seat', v_seat, 'r', p_reaction));
end $$;

create function public.ludo_leaderboard() returns jsonb
language plpgsql security definer stable set search_path = public, pg_temp as $$
begin
  perform ludo_uid();
  return (select coalesce(jsonb_agg(to_jsonb(r) - 'user_id' || jsonb_build_object('is_me', r.user_id = auth.uid()) order by r.place), '[]'::jsonb)
    from (select user_id, display_name as name, avatar, wins, games, xp,
        row_number() over (order by wins desc, xp desc, created_at) as place
      from ludo_profiles where games > 0) r where r.place <= 50 or r.user_id = auth.uid());
end $$;

create function public.ludo_history() returns jsonb
language plpgsql security definer stable set search_path = public, pg_temp as $$
begin
  perform ludo_uid();
  return (select coalesce(jsonb_agg(to_jsonb(r) - 'user_id' order by r.finished_at desc), '[]'::jsonb)
    from (select * from ludo_results where user_id = auth.uid() order by finished_at desc limit 30) r);
end $$;

-- ---------------------------------------------------------- permissions --

alter table public.ludo_games enable row level security;
alter table public.ludo_players enable row level security;
alter table public.ludo_profiles enable row level security;
alter table public.ludo_results enable row level security;
alter table public.ludo_limits enable row level security;
revoke all on public.ludo_games, public.ludo_players, public.ludo_profiles, public.ludo_results, public.ludo_limits
  from public, anon, authenticated;
-- Realtime only needs to say "this room changed"; clients then call ludo_poll.
grant select (id, version, status) on public.ludo_games to authenticated;
create policy "members can read their game" on public.ludo_games
  for select to authenticated using (public.ludo_is_member(id));

do $$
declare v_fn regprocedure;
begin
  for v_fn in select p.oid::regprocedure from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname like 'ludo\_%'
  loop execute format('revoke all on function %s from public, anon, authenticated', v_fn); end loop;
end $$;
grant execute on function
  public.ludo_is_member(uuid), public.ludo_me(), public.ludo_save_profile(text, text),
  public.ludo_create_room(integer, integer, jsonb), public.ludo_join_room(text), public.ludo_quick_match(integer),
  public.ludo_start(uuid), public.ludo_poll(uuid), public.ludo_roll(uuid, integer), public.ludo_move_token(uuid, integer, integer),
  public.ludo_resume(uuid), public.ludo_leave(uuid), public.ludo_rematch(uuid), public.ludo_react(uuid, text),
  public.ludo_leaderboard(), public.ludo_history()
to authenticated;

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'ludo_games') then
    alter publication supabase_realtime add table public.ludo_games;
  end if;
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'ludo_players') then
    alter publication supabase_realtime drop table public.ludo_players;
  end if;
end $$;

commit;

notify pgrst, 'reload schema';
