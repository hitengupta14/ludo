-- Run this once in Supabase Dashboard → SQL Editor. It is safe to run on a new project.
create extension if not exists pgcrypto;

create table if not exists public.ludo_games (
  id uuid primary key default gen_random_uuid(),
  room_code text not null unique check (room_code ~ '^[A-Z0-9]{6}$'),
  player_count smallint not null check (player_count between 2 and 4),
  status text not null default 'waiting' check (status in ('waiting', 'active', 'finished')),
  current_seat smallint not null default 0,
  roll smallint check (roll between 1 and 6),
  sixes smallint not null default 0,
  awaiting_move boolean not null default false,
  notice text not null default 'Waiting for players to join.',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ludo_players (
  game_id uuid not null references public.ludo_games(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  seat smallint not null check (seat between 0 and 3),
  color text not null check (color in ('red', 'green', 'yellow', 'blue')),
  display_name text not null check (char_length(display_name) between 1 and 18),
  tokens jsonb not null default '[-1,-1,-1,-1]'::jsonb
    check (jsonb_typeof(tokens) = 'array' and jsonb_array_length(tokens) = 4),
  finished boolean not null default false,
  joined_at timestamptz not null default now(),
  primary key (game_id, user_id),
  unique (game_id, seat),
  unique (game_id, color)
);

alter table public.ludo_games enable row level security;
alter table public.ludo_players enable row level security;
grant select on public.ludo_games, public.ludo_players to authenticated;

create or replace function public.ludo_is_member(p_game_id uuid)
returns boolean language sql security definer set search_path = public stable as $$
  select exists (
    select 1 from public.ludo_players
    where game_id = p_game_id and user_id = auth.uid()
  );
$$;

drop policy if exists "members can read their game" on public.ludo_games;
create policy "members can read their game" on public.ludo_games
  for select to authenticated using (public.ludo_is_member(id));
drop policy if exists "members can read game players" on public.ludo_players;
create policy "members can read game players" on public.ludo_players
  for select to authenticated using (public.ludo_is_member(game_id));

create or replace function public.ludo_start_index(p_seat smallint)
returns integer language sql immutable as $$
  select case p_seat when 0 then 0 when 1 then 13 when 2 then 26 when 3 then 39 end;
$$;

create or replace function public.ludo_next_seat(p_game_id uuid, p_current smallint)
returns smallint language plpgsql security definer set search_path = public as $$
declare
  candidate smallint;
  count_players smallint;
begin
  select player_count into count_players from ludo_games where id = p_game_id;
  for offset_value in 1..count_players loop
    candidate := (p_current + offset_value) % count_players;
    if exists (select 1 from ludo_players where game_id = p_game_id and seat = candidate and not finished) then
      return candidate;
    end if;
  end loop;
  return p_current;
end;
$$;

create or replace function public.ludo_has_move(p_game_id uuid, p_seat smallint, p_roll smallint)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  own_tokens jsonb;
  token_pos integer;
  token_index integer;
  probe integer;
  blocked integer;
  start_at integer;
  move_allowed boolean;
begin
  select tokens into own_tokens from ludo_players where game_id = p_game_id and seat = p_seat;
  if own_tokens is null then return false; end if;
  start_at := ludo_start_index(p_seat);
  for token_index in 0..3 loop
    token_pos := (own_tokens ->> token_index)::integer;
    if token_pos = -1 and p_roll = 6 then return true; end if;
    if token_pos < 0 or token_pos = 56 or token_pos + p_roll > 56 then continue; end if;
    move_allowed := true;
    for probe in 1..p_roll loop
      if token_pos + probe <= 50 then
        select count(*) into blocked
        from ludo_players other
        cross join lateral jsonb_array_elements_text(other.tokens) as item(position)
        where other.game_id = p_game_id
          and other.seat <> p_seat
          and item.position::integer between 0 and 50
          and mod(ludo_start_index(other.seat) + item.position::integer, 52) = mod(start_at + token_pos + probe, 52);
        if blocked >= 2 then move_allowed := false; exit; end if;
      end if;
    end loop;
    if move_allowed then return true; end if;
  end loop;
  return false;
end;
$$;

create or replace function public.ludo_create_room(p_player_count smallint, p_display_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  new_game_id uuid;
  new_code text;
begin
  if auth.uid() is null then raise exception 'Please sign in first'; end if;
  if p_player_count not between 2 and 4 then raise exception 'Choose between 2 and 4 players'; end if;
  loop
    new_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
    exit when not exists (select 1 from ludo_games where room_code = new_code);
  end loop;
  insert into ludo_games(room_code, player_count, notice) values (new_code, p_player_count, 'Share the room code to invite players.') returning id into new_game_id;
  insert into ludo_players(game_id, user_id, seat, color, display_name) values (new_game_id, auth.uid(), 0, 'red', left(trim(p_display_name), 18));
  return jsonb_build_object('game_id', new_game_id, 'room_code', new_code);
end;
$$;

create or replace function public.ludo_join_room(p_room_code text, p_display_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  target ludo_games%rowtype;
  assigned_seat smallint;
  member_count integer;
  assigned_color text;
begin
  if auth.uid() is null then raise exception 'Please sign in first'; end if;
  select * into target from ludo_games where room_code = upper(trim(p_room_code)) for update;
  if not found then raise exception 'Room not found'; end if;
  if exists (select 1 from ludo_players where game_id = target.id and user_id = auth.uid()) then
    return jsonb_build_object('game_id', target.id, 'room_code', target.room_code);
  end if;
  if target.status <> 'waiting' then raise exception 'This game has already started'; end if;
  select count(*) into member_count from ludo_players where game_id = target.id;
  if member_count >= target.player_count then raise exception 'This room is full'; end if;
  assigned_seat := member_count;
  assigned_color := (array['red','green','yellow','blue'])[assigned_seat + 1];
  insert into ludo_players(game_id, user_id, seat, color, display_name) values (target.id, auth.uid(), assigned_seat, assigned_color, left(trim(p_display_name), 18));
  if member_count + 1 = target.player_count then
    update ludo_games set status = 'active', notice = 'Game started — Red rolls first.', updated_at = now() where id = target.id;
  end if;
  return jsonb_build_object('game_id', target.id, 'room_code', target.room_code);
end;
$$;

create or replace function public.ludo_roll(p_game_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  game_row ludo_games%rowtype;
  my_seat smallint;
  rolled smallint;
  new_sixes smallint;
begin
  select * into game_row from ludo_games where id = p_game_id for update;
  select seat into my_seat from ludo_players where game_id = p_game_id and user_id = auth.uid();
  if game_row.status <> 'active' or my_seat is null or my_seat <> game_row.current_seat or game_row.awaiting_move then raise exception 'It is not your turn to roll'; end if;
  rolled := floor(random() * 6 + 1)::smallint;
  new_sixes := case when rolled = 6 then game_row.sixes + 1 else 0 end;
  if new_sixes = 3 then
    update ludo_games set current_seat = ludo_next_seat(p_game_id, game_row.current_seat), roll = null, sixes = 0, awaiting_move = false, notice = 'Three consecutive sixes — turn voided.', updated_at = now() where id = p_game_id;
  elsif not ludo_has_move(p_game_id, my_seat, rolled) then
    update ludo_games set current_seat = ludo_next_seat(p_game_id, game_row.current_seat), roll = null, sixes = 0, awaiting_move = false, notice = 'No moves available.', updated_at = now() where id = p_game_id;
  else
    update ludo_games set roll = rolled, sixes = new_sixes, awaiting_move = true, notice = 'Choose a highlighted token.', updated_at = now() where id = p_game_id;
  end if;
end;
$$;

create or replace function public.ludo_move_token(p_game_id uuid, p_token_index smallint)
returns void language plpgsql security definer set search_path = public as $$
declare
  game_row ludo_games%rowtype;
  me ludo_players%rowtype;
  token_pos integer;
  destination integer;
  step_value integer;
  blocked integer;
  landing integer;
  captured boolean := false;
  other ludo_players%rowtype;
  rebuilt_tokens jsonb;
  all_home boolean;
  completed_count integer;
begin
  if p_token_index not between 0 and 3 then raise exception 'Invalid token'; end if;
  select * into game_row from ludo_games where id = p_game_id for update;
  select * into me from ludo_players where game_id = p_game_id and user_id = auth.uid() for update;
  if game_row.status <> 'active' or me.user_id is null or me.seat <> game_row.current_seat or not game_row.awaiting_move then raise exception 'It is not your turn to move'; end if;
  token_pos := (me.tokens ->> p_token_index)::integer;
  if token_pos = -1 then
    if game_row.roll <> 6 then raise exception 'A six is required to leave home'; end if;
    destination := 0;
  else
    destination := token_pos + game_row.roll;
    if token_pos = 56 or destination > 56 then raise exception 'An exact roll is required'; end if;
    for step_value in 1..game_row.roll loop
      if token_pos + step_value <= 50 then
        select count(*) into blocked from ludo_players opponent cross join lateral jsonb_array_elements_text(opponent.tokens) as item(position)
        where opponent.game_id = p_game_id and opponent.seat <> me.seat and item.position::integer between 0 and 50
          and mod(ludo_start_index(opponent.seat) + item.position::integer, 52) = mod(ludo_start_index(me.seat) + token_pos + step_value, 52);
        if blocked >= 2 then raise exception 'An opponent block is in the way'; end if;
      end if;
    end loop;
  end if;
  update ludo_players set tokens = jsonb_set(tokens, array[p_token_index::text], to_jsonb(destination), false) where game_id = p_game_id and user_id = auth.uid();
  if destination <= 50 and mod(ludo_start_index(me.seat) + destination, 52) <> all (array[0,8,13,21,26,34,39,47]) then
    landing := mod(ludo_start_index(me.seat) + destination, 52);
    for other in select * from ludo_players where game_id = p_game_id and seat <> me.seat for update loop
      select jsonb_agg(to_jsonb(case when item.position::integer between 0 and 50 and mod(ludo_start_index(other.seat) + item.position::integer, 52) = landing then -1 else item.position::integer end) order by item.ordinality)
      into rebuilt_tokens from jsonb_array_elements_text(other.tokens) with ordinality as item(position, ordinality);
      if rebuilt_tokens is distinct from other.tokens then captured := true; update ludo_players set tokens = rebuilt_tokens where game_id = p_game_id and user_id = other.user_id; end if;
    end loop;
  end if;
  select bool_and(item.position::integer = 56) into all_home from ludo_players mine cross join lateral jsonb_array_elements_text(mine.tokens) as item(position) where mine.game_id = p_game_id and mine.user_id = auth.uid();
  if all_home then
    update ludo_players set finished = true where game_id = p_game_id and user_id = auth.uid();
    select count(*) into completed_count from ludo_players where game_id = p_game_id and finished;
    if completed_count = game_row.player_count then
      update ludo_games set status = 'finished', roll = null, awaiting_move = false, notice = me.display_name || ' is the final finisher.', updated_at = now() where id = p_game_id;
    else
      update ludo_games set current_seat = ludo_next_seat(p_game_id, me.seat), roll = null, sixes = 0, awaiting_move = false, notice = me.display_name || ' completed every token.', updated_at = now() where id = p_game_id;
    end if;
  elsif captured or destination = 56 or game_row.roll = 6 then
    update ludo_games set roll = null, awaiting_move = false, notice = case when captured then me.display_name || ' captured a token — bonus roll.' when destination = 56 then me.display_name || ' brought a token home — bonus roll.' else me.display_name || ' rolled a six — roll again.' end, updated_at = now() where id = p_game_id;
  else
    update ludo_games set current_seat = ludo_next_seat(p_game_id, me.seat), roll = null, sixes = 0, awaiting_move = false, notice = 'Next player''s turn.', updated_at = now() where id = p_game_id;
  end if;
end;
$$;

grant execute on function public.ludo_create_room(smallint, text), public.ludo_join_room(text, text), public.ludo_roll(uuid), public.ludo_move_token(uuid, smallint) to authenticated;

do $$ begin
  alter publication supabase_realtime add table public.ludo_games;
exception when duplicate_object then null;
end $$;
do $$ begin
  alter publication supabase_realtime add table public.ludo_players;
exception when duplicate_object then null;
end $$;
