-- Run this AFTER supabase.sql. It upgrades existing rooms without deleting them.
-- Bots share the room creator's authenticated identity internally, but are marked
-- is_bot and can only act through the server-validated bot RPC path.

alter table public.ludo_players add column if not exists id uuid default gen_random_uuid();
update public.ludo_players set id = gen_random_uuid() where id is null;
alter table public.ludo_players alter column id set not null;
alter table public.ludo_players add column if not exists is_bot boolean not null default false;

do $$ declare key_name text; begin
  select conname into key_name from pg_constraint
  where conrelid = 'public.ludo_players'::regclass and contype = 'p';
  if key_name is not null then execute format('alter table public.ludo_players drop constraint %I', key_name); end if;
end $$;
alter table public.ludo_players add primary key (id);
create unique index if not exists ludo_human_one_seat on public.ludo_players(game_id, user_id) where not is_bot;

-- Replace the create/join flow so a room can reserve any number of computer seats.
create or replace function public.ludo_create_room(p_player_count smallint, p_bot_count smallint, p_display_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  new_game_id uuid;
  new_code text;
  bot_seat smallint;
  bot_color text;
begin
  if auth.uid() is null then raise exception 'Please sign in first'; end if;
  if p_player_count not between 2 and 4 or p_bot_count not between 0 and p_player_count - 1 then
    raise exception 'Choose 2–4 seats and leave at least one human player';
  end if;
  loop
    new_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
    exit when not exists (select 1 from ludo_games where room_code = new_code);
  end loop;
  insert into ludo_games(room_code, player_count, notice)
  values (new_code, p_player_count, case when p_bot_count = p_player_count - 1 then 'Game started — Red rolls first.' else 'Share the room code to invite players.' end)
  returning id into new_game_id;
  insert into ludo_players(game_id, user_id, seat, color, display_name, is_bot)
  values (new_game_id, auth.uid(), 0, 'red', left(trim(p_display_name), 18), false);
  for bot_seat in reverse p_player_count - p_bot_count..p_player_count - 1 loop
    bot_color := (array['red','green','yellow','blue'])[bot_seat + 1];
    insert into ludo_players(game_id, user_id, seat, color, display_name, is_bot)
    values (new_game_id, auth.uid(), bot_seat, bot_color, 'CPU ' || initcap(bot_color), true);
  end loop;
  if p_bot_count = p_player_count - 1 then
    update ludo_games set status = 'active' where id = new_game_id;
  end if;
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
  if exists (select 1 from ludo_players where game_id = target.id and user_id = auth.uid() and not is_bot) then
    return jsonb_build_object('game_id', target.id, 'room_code', target.room_code);
  end if;
  if target.status <> 'waiting' then raise exception 'This game has already started'; end if;
  select count(*) into member_count from ludo_players where game_id = target.id;
  if member_count >= target.player_count then raise exception 'This room is full'; end if;
  select seat::smallint into assigned_seat from generate_series(0, target.player_count - 1) as seat
  where not exists (select 1 from ludo_players where game_id = target.id and ludo_players.seat = seat)
  order by seat limit 1;
  assigned_color := (array['red','green','yellow','blue'])[assigned_seat + 1];
  insert into ludo_players(game_id, user_id, seat, color, display_name, is_bot)
  values (target.id, auth.uid(), assigned_seat, assigned_color, left(trim(p_display_name), 18), false);
  if member_count + 1 = target.player_count then
    update ludo_games set status = 'active', notice = 'Game started — Red rolls first.', updated_at = now() where id = target.id;
  end if;
  return jsonb_build_object('game_id', target.id, 'room_code', target.room_code);
end;
$$;

drop function if exists public.ludo_roll(uuid);
create function public.ludo_roll(p_game_id uuid, p_bot boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare
  game_row ludo_games%rowtype;
  actor ludo_players%rowtype;
  rolled smallint;
  new_sixes smallint;
begin
  select * into game_row from ludo_games where id = p_game_id for update;
  if p_bot then
    if not ludo_is_member(p_game_id) then raise exception 'Not a room member'; end if;
    select * into actor from ludo_players where game_id = p_game_id and seat = game_row.current_seat and is_bot for update;
  else
    select * into actor from ludo_players where game_id = p_game_id and user_id = auth.uid() and not is_bot for update;
  end if;
  if game_row.status <> 'active' or actor.id is null or actor.seat <> game_row.current_seat or game_row.awaiting_move then raise exception 'It is not your turn to roll'; end if;
  rolled := floor(random() * 6 + 1)::smallint;
  new_sixes := case when rolled = 6 then game_row.sixes + 1 else 0 end;
  if new_sixes = 3 then
    update ludo_games set current_seat = ludo_next_seat(p_game_id, actor.seat), roll = null, sixes = 0, awaiting_move = false, notice = 'Three consecutive sixes — turn voided.', updated_at = now() where id = p_game_id;
  elsif not ludo_has_move(p_game_id, actor.seat, rolled) then
    update ludo_games set current_seat = ludo_next_seat(p_game_id, actor.seat), roll = null, sixes = 0, awaiting_move = false, notice = 'No moves available.', updated_at = now() where id = p_game_id;
  else
    update ludo_games set roll = rolled, sixes = new_sixes, awaiting_move = true, notice = 'Choose a highlighted token.', updated_at = now() where id = p_game_id;
  end if;
end;
$$;

drop function if exists public.ludo_move_token(uuid, smallint);
create function public.ludo_move_token(p_game_id uuid, p_token_index smallint, p_bot boolean default false)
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
  if p_bot then
    if not ludo_is_member(p_game_id) then raise exception 'Not a room member'; end if;
    select * into me from ludo_players where game_id = p_game_id and seat = game_row.current_seat and is_bot for update;
  else
    select * into me from ludo_players where game_id = p_game_id and user_id = auth.uid() and not is_bot for update;
  end if;
  if game_row.status <> 'active' or me.id is null or me.seat <> game_row.current_seat or not game_row.awaiting_move then raise exception 'It is not your turn to move'; end if;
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
  update ludo_players set tokens = jsonb_set(tokens, array[p_token_index::text], to_jsonb(destination), false) where id = me.id;
  if destination <= 50 and mod(ludo_start_index(me.seat) + destination, 52) <> all (array[0,8,13,21,26,34,39,47]) then
    landing := mod(ludo_start_index(me.seat) + destination, 52);
    for other in select * from ludo_players where game_id = p_game_id and seat <> me.seat for update loop
      select jsonb_agg(to_jsonb(case when item.position::integer between 0 and 50 and mod(ludo_start_index(other.seat) + item.position::integer, 52) = landing then -1 else item.position::integer end) order by item.ordinality)
      into rebuilt_tokens from jsonb_array_elements_text(other.tokens) with ordinality as item(position, ordinality);
      if rebuilt_tokens is distinct from other.tokens then captured := true; update ludo_players set tokens = rebuilt_tokens where id = other.id; end if;
    end loop;
  end if;
  select bool_and(item.position::integer = 56) into all_home from ludo_players mine cross join lateral jsonb_array_elements_text(mine.tokens) as item(position) where mine.id = me.id;
  if all_home then
    update ludo_players set finished = true where id = me.id;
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

grant execute on function public.ludo_create_room(smallint, smallint, text), public.ludo_join_room(text, text), public.ludo_roll(uuid, boolean), public.ludo_move_token(uuid, smallint, boolean) to authenticated;
