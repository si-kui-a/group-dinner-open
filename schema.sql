-- Group Dinner (open source) -- Supabase schema.
-- Run once in the Supabase SQL Editor. Every object is prefixed gdo_ so it can live
-- next to other tables/functions in the same project without name clashes.
-- Design: tables are closed to the public (RLS on, no policies, all privileges revoked).
-- The browser can only call the SECURITY DEFINER functions below via /rest/v1/rpc/<name>.
-- Error codes raised to the client: closed, full, locked, bad_password, bad_token,
-- bad_key, bad_input, not_found, nick_taken, final_locked.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.gdo_rooms (
  id           text primary key check (id ~ '^[0-9a-f]{16}$'),
  title        text not null check (char_length(title) between 1 and 60),
  pw_hash      text not null,
  admin_hash   text not null,
  date_start   date not null,
  date_end     date not null,
  max_people   int  not null check (max_people between 2 and 100),
  deadline     timestamptz,
  fail_count   int  not null default 0,
  locked_until timestamptz,
  created_at   timestamptz not null default now(),
  owner        uuid,  -- reserved for a future login feature
  check (date_end >= date_start and date_end - date_start <= 59)
);

create table if not exists public.gdo_responses (
  room        text not null references public.gdo_rooms(id) on delete cascade,
  nick        text not null check (char_length(nick) between 1 and 20),
  data        jsonb not null check (pg_column_size(data) < 20000),
  secret_hash text,           -- sha256 of the per-nick secret kept in the owner's browser
  updated_at  timestamptz not null default now(),
  primary key (room, nick)
);

create table if not exists public.gdo_tokens (
  hash       text primary key,           -- sha256 of the random access token
  room       text not null references public.gdo_rooms(id) on delete cascade,
  is_admin   boolean not null default false,
  expires_at timestamptz not null default now() + interval '24 hours'
);

alter table public.gdo_rooms     enable row level security;
alter table public.gdo_responses enable row level security;
alter table public.gdo_tokens    enable row level security;
revoke all on public.gdo_rooms, public.gdo_responses, public.gdo_tokens from anon, authenticated;

-- ---------- helpers (not callable by the public) ----------
create or replace function public.gdo_sha(t text) returns text
language sql immutable set search_path = public, extensions as
$$ select encode(extensions.digest(t, 'sha256'), 'hex') $$;

create or replace function public.gdo_heads(d jsonb) returns int
language sql immutable set search_path = public as
$$ select 1 + case when d->>'extra' ~ '^[0-9]{1,3}$' then least(9, (d->>'extra')::int) else 0 end $$;

-- Resolve a token to is_admin; raises bad_token when unknown, expired or for another room.
create or replace function public.gdo_auth(p_room text, p_token text)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
declare t public.gdo_tokens;
begin
  select * into t from public.gdo_tokens where hash = public.gdo_sha(coalesce(p_token, ''));
  if not found or t.expires_at < now() or t.room <> p_room then
    raise exception 'bad_token';
  end if;
  return t.is_admin;
end $$;

create or replace function public.gdo_issue(p_room text, p_admin boolean)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare raw text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  delete from public.gdo_tokens where expires_at < now();
  insert into public.gdo_tokens(hash, room, is_admin) values (public.gdo_sha(raw), p_room, p_admin);
  return raw;
end $$;

-- ---------- public API ----------
create or replace function public.gdo_create_room(
  p_title text, p_password text, p_start date, p_end date, p_max int, p_deadline timestamptz
) returns json language plpgsql security definer set search_path = public, extensions as $$
declare rid text := encode(extensions.gen_random_bytes(8), 'hex');
        akey text := encode(extensions.gen_random_bytes(16), 'hex');
begin
  if char_length(coalesce(p_title, '')) not between 1 and 60
     or char_length(coalesce(p_password, '')) < 6 or char_length(p_password) > 72
     or p_start is null or p_end is null or p_end < p_start or p_end - p_start > 59
     or p_max is null or p_max not between 2 and 100 then
    raise exception 'bad_input';
  end if;
  insert into public.gdo_rooms(id, title, pw_hash, admin_hash, date_start, date_end, max_people, deadline)
  values (rid, p_title, extensions.crypt(p_password, extensions.gen_salt('bf')), public.gdo_sha(akey),
          p_start, p_end, p_max, p_deadline);
  return json_build_object('room', rid, 'admin_key', akey);
end $$;

create or replace function public.gdo_join_room(p_room text, p_password text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare r public.gdo_rooms;
begin
  select * into r from public.gdo_rooms where id = p_room for update;
  -- unknown room answers exactly like a wrong password (no room-existence oracle)
  if not found then return json_build_object('error', 'bad_password'); end if;
  if r.locked_until is not null and r.locked_until > now() then raise exception 'locked'; end if;
  if r.pw_hash <> extensions.crypt(coalesce(p_password, ''), r.pw_hash) then
    update public.gdo_rooms
       set locked_until = case when fail_count + 1 >= 5 then now() + interval '10 minutes' end,
           fail_count = case when fail_count + 1 >= 5 then 0 else fail_count + 1 end
     where id = p_room;
    -- the failed attempt must persist, so return an error code instead of raising
    return json_build_object('error', 'bad_password');
  end if;
  update public.gdo_rooms set fail_count = 0, locked_until = null where id = p_room;
  return json_build_object('token', public.gdo_issue(p_room, false));
end $$;

create or replace function public.gdo_admin_join(p_room text, p_admin_key text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare r public.gdo_rooms;
begin
  select * into r from public.gdo_rooms where id = p_room;
  if not found or r.admin_hash <> public.gdo_sha(coalesce(p_admin_key, '')) then
    raise exception 'bad_key';
  end if;
  return json_build_object('token', public.gdo_issue(p_room, true));
end $$;

create or replace function public.gdo_get_room(p_room text, p_token text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare r public.gdo_rooms; adm boolean; rows json; total int;
begin
  adm := public.gdo_auth(p_room, p_token);
  select * into r from public.gdo_rooms where id = p_room;
  select coalesce(json_agg(json_build_object('nick', nick, 'data', data, 'updated_at', updated_at)), '[]'::json),
         coalesce(sum(public.gdo_heads(data)) filter (where nick <> '__config'), 0)
    into rows, total from public.gdo_responses where room = p_room;
  return json_build_object(
    'room', json_build_object('id', r.id, 'title', r.title, 'date_start', r.date_start,
      'date_end', r.date_end, 'max_people', r.max_people, 'deadline', r.deadline,
      'now', now(), 'is_admin', adm, 'total', total),
    'rows', rows);
end $$;

create or replace function public.gdo_save_response(
  p_room text, p_token text, p_nick text, p_data jsonb, p_secret text
) returns json language plpgsql security definer set search_path = public, extensions as $$
declare r public.gdo_rooms; old public.gdo_responses; total int; oldheads int := 0; newheads int;
        existed boolean; rowcount int;
        sh text := public.gdo_sha(coalesce(p_secret, ''));
begin
  perform public.gdo_auth(p_room, p_token);
  if char_length(coalesce(p_nick, '')) not between 1 and 20 or jsonb_typeof(p_data) <> 'object' then
    raise exception 'bad_input';
  end if;
  select * into r from public.gdo_rooms where id = p_room for update;  -- serialises cap checks
  select * into old from public.gdo_responses where room = p_room and nick = p_nick;
  existed := found;

  if p_nick = '__config' then
    -- shared settings row: whitelist keys, no deadline/cap/final rules
    if exists (select 1 from jsonb_object_keys(p_data) k where k not in ('hours', 'early', 'hostess')) then
      raise exception 'bad_input';
    end if;
    insert into public.gdo_responses(room, nick, data) values (p_room, p_nick, p_data)
    on conflict (room, nick) do update set data = excluded.data, updated_at = now();
    return json_build_object('ok', true);
  end if;

  if r.deadline is not null and r.deadline <= now() then raise exception 'closed'; end if;
  if existed then
    if coalesce((old.data->>'final')::boolean, false) then raise exception 'final_locked'; end if;
    if old.secret_hash is not null and old.secret_hash <> sh then raise exception 'nick_taken'; end if;
    oldheads := public.gdo_heads(old.data);
  else
    -- cap the number of rows per room so a token holder cannot fill the database
    select count(*) into rowcount from public.gdo_responses where room = p_room;
    if rowcount >= 150 then raise exception 'full'; end if;
  end if;
  newheads := public.gdo_heads(p_data);
  select coalesce(sum(public.gdo_heads(data)), 0) into total
    from public.gdo_responses where room = p_room and nick <> '__config';
  if total - oldheads + newheads > r.max_people then raise exception 'full'; end if;

  insert into public.gdo_responses(room, nick, data, secret_hash) values (p_room, p_nick, p_data, sh)
  on conflict (room, nick) do update set data = excluded.data, updated_at = now();
  return json_build_object('ok', true);
end $$;

create or replace function public.gdo_admin_update_room(
  p_room text, p_token text, p_start date, p_end date, p_max int, p_deadline timestamptz
) returns json language plpgsql security definer set search_path = public, extensions as $$
declare r public.gdo_rooms; total int;
begin
  if not public.gdo_auth(p_room, p_token) then raise exception 'bad_token'; end if;
  select * into r from public.gdo_rooms where id = p_room for update;
  select coalesce(sum(public.gdo_heads(data)), 0) into total
    from public.gdo_responses where room = p_room and nick <> '__config';
  if p_start is null or p_end is null or p_end < p_start or p_end - p_start > 59
     or p_max is null or p_max not between 2 and 100 or p_max < total then
    raise exception 'bad_input';
  end if;
  update public.gdo_rooms set date_start = p_start, date_end = p_end, max_people = p_max, deadline = p_deadline
   where id = p_room;
  return json_build_object('ok', true);
end $$;

create or replace function public.gdo_admin_delete_response(p_room text, p_token text, p_nick text)
returns json language plpgsql security definer set search_path = public, extensions as $$
begin
  if not public.gdo_auth(p_room, p_token) then raise exception 'bad_token'; end if;
  delete from public.gdo_responses where room = p_room and nick = p_nick and nick <> '__config';
  return json_build_object('ok', true);
end $$;

-- Only the public API is callable by the browser.
revoke all on function public.gdo_sha(text), public.gdo_heads(jsonb), public.gdo_auth(text, text),
  public.gdo_issue(text, boolean) from public, anon, authenticated;
revoke all on function public.gdo_create_room(text, text, date, date, int, timestamptz),
  public.gdo_join_room(text, text), public.gdo_admin_join(text, text), public.gdo_get_room(text, text),
  public.gdo_save_response(text, text, text, jsonb, text),
  public.gdo_admin_update_room(text, text, date, date, int, timestamptz),
  public.gdo_admin_delete_response(text, text, text) from public;
grant execute on function public.gdo_create_room(text, text, date, date, int, timestamptz),
  public.gdo_join_room(text, text), public.gdo_admin_join(text, text), public.gdo_get_room(text, text),
  public.gdo_save_response(text, text, text, jsonb, text),
  public.gdo_admin_update_room(text, text, date, date, int, timestamptz),
  public.gdo_admin_delete_response(text, text, text) to anon;

-- ---- Part 2 (same as migrations/002): room code, friend link, code-only entry ----
-- Migration 002: system-generated room code. The code is both the friend-link key and the
-- "enter by code" credential, so friends can open the link OR type the code on the home page.
-- Additive for data: no existing column is changed or dropped, and no existing row is touched.
-- Rooms created before this migration keep working with link + their old password (guest_key stays null).
-- The old 6-argument gdo_create_room (host-chosen password) is dropped and replaced by a 5-argument one.

alter table public.gdo_rooms add column if not exists guest_key text;   -- the room code, e.g. K7M2Q9XPA4TD
alter table public.gdo_rooms add column if not exists pw_lookup text;   -- sha256 of the code, used only to find the room
create unique index if not exists gdo_rooms_pw_lookup_key on public.gdo_rooms (pw_lookup) where pw_lookup is not null;
create unique index if not exists gdo_rooms_guest_key_key on public.gdo_rooms (guest_key) where guest_key is not null;

-- Input is forgiven: case, dashes and spaces are ignored (K7M2-Q9XP-A4TD = k7m2q9xpa4td).
create or replace function public.gdo_norm_code(p text) returns text
language sql immutable as $$ select upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g')) $$;

-- Host-chosen password version goes away: no caller can pick a weak password any more.
drop function if exists public.gdo_create_room(text, text, date, date, int, timestamptz);

-- 12 symbols from a 32-symbol alphabet (no I, O, 0, 1) = 60 random bits; 256 % 32 = 0 so there is no modulo bias.
create or replace function public.gdo_create_room(
  p_title text, p_start date, p_end date, p_max int, p_deadline timestamptz
) returns json language plpgsql security definer set search_path = public, extensions as $$
declare rid text := encode(extensions.gen_random_bytes(8), 'hex');
        akey text := encode(extensions.gen_random_bytes(16), 'hex');
        alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        bytes bytea := extensions.gen_random_bytes(12);
        code text := '';
        i int;
begin
  if char_length(coalesce(p_title, '')) not between 1 and 60
     or p_start is null or p_end is null or p_end < p_start or p_end - p_start > 59
     or p_max is null or p_max not between 2 and 100 then
    raise exception 'bad_input';
  end if;
  for i in 0..11 loop
    code := code || substr(alphabet, (get_byte(bytes, i) % 32) + 1, 1);
  end loop;
  insert into public.gdo_rooms(id, title, pw_hash, admin_hash, guest_key, pw_lookup, date_start, date_end, max_people, deadline)
  values (rid, p_title, extensions.crypt(code, extensions.gen_salt('bf')), public.gdo_sha(akey),
          code, public.gdo_sha('gdo-pw:' || code), p_start, p_end, p_max, p_deadline);
  return json_build_object('room', rid, 'admin_key', akey, 'guest_key', code);
end $$;

-- Friend link: room id + code -> guest token.
create or replace function public.gdo_guest_join(p_room text, p_guest_key text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare r public.gdo_rooms;
begin
  select * into r from public.gdo_rooms where id = p_room;
  if not found or r.guest_key is null or r.guest_key <> public.gdo_norm_code(p_guest_key) then
    raise exception 'bad_key';
  end if;
  return json_build_object('token', public.gdo_issue(p_room, false));
end $$;

-- Code alone: finds the room by the code's hash. 60 random bits cannot be guessed online,
-- so there is no site-wide lockout (a lockout would let anyone block every friend from entering).
create or replace function public.gdo_join_by_password(p_password text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare r public.gdo_rooms;
begin
  select * into r from public.gdo_rooms
   where pw_lookup = public.gdo_sha('gdo-pw:' || public.gdo_norm_code(p_password));
  if not found then
    return json_build_object('error', 'bad_password');
  end if;
  return json_build_object('room', r.id, 'token', public.gdo_issue(r.id, false));
end $$;

-- gdo_get_room: unchanged except the host also receives the code (to re-copy the friend link).
create or replace function public.gdo_get_room(p_room text, p_token text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare r public.gdo_rooms; adm boolean; rows json; total int;
begin
  adm := public.gdo_auth(p_room, p_token);
  select * into r from public.gdo_rooms where id = p_room;
  select coalesce(json_agg(json_build_object('nick', nick, 'data', data, 'updated_at', updated_at)), '[]'::json),
         coalesce(sum(public.gdo_heads(data)) filter (where nick <> '__config'), 0)
    into rows, total from public.gdo_responses where room = p_room;
  return json_build_object(
    'room', json_build_object('id', r.id, 'title', r.title, 'date_start', r.date_start,
      'date_end', r.date_end, 'max_people', r.max_people, 'deadline', r.deadline,
      'now', now(), 'is_admin', adm, 'total', total,
      'guest_key', case when adm then r.guest_key end),
    'rows', rows);
end $$;

revoke all on function public.gdo_norm_code(text), public.gdo_create_room(text, date, date, int, timestamptz),
  public.gdo_guest_join(text, text), public.gdo_join_by_password(text) from public;
grant execute on function public.gdo_create_room(text, date, date, int, timestamptz),
  public.gdo_guest_join(text, text), public.gdo_join_by_password(text) to anon;

-- Housekeeping: delete rooms 90 days after their last date (pg_cron: enable it under Database > Extensions).
-- select cron.schedule('gdo-cleanup', '17 3 * * *',
--   $$ delete from public.gdo_rooms where date_end < current_date - 90 $$);

-- ---- Part 3 (same as migrations/003): validate __config values ----
-- Migration 003: validate the values of the shared __config row (keys were already whitelisted).
-- Any room member can write this row, so without this a guest could store e.g. hostess = "x" and break
-- every viewer's totals. Rules mirror sanitizeCfg() in core.js: hostess = integer 0..20, early = boolean,
-- hours = number 0..24. Only gdo_save_response changes; no table or existing row is touched.
create or replace function public.gdo_save_response(
  p_room text, p_token text, p_nick text, p_data jsonb, p_secret text
) returns json language plpgsql security definer set search_path = public, extensions as $$
declare r public.gdo_rooms; old public.gdo_responses; total int; oldheads int := 0; newheads int;
        existed boolean; rowcount int;
        sh text := public.gdo_sha(coalesce(p_secret, ''));
begin
  perform public.gdo_auth(p_room, p_token);
  if char_length(coalesce(p_nick, '')) not between 1 and 20 or jsonb_typeof(p_data) <> 'object' then
    raise exception 'bad_input';
  end if;
  select * into r from public.gdo_rooms where id = p_room for update;  -- serialises cap checks
  select * into old from public.gdo_responses where room = p_room and nick = p_nick;
  existed := found;

  if p_nick = '__config' then
    -- shared settings row: whitelist keys, validate values, no deadline/cap/final rules
    if exists (select 1 from jsonb_object_keys(p_data) k where k not in ('hours', 'early', 'hostess'))
       or (p_data ? 'hostess' and not (jsonb_typeof(p_data->'hostess') = 'null'
            or (jsonb_typeof(p_data->'hostess') = 'number' and (p_data->>'hostess') ~ '^[0-9]{1,2}$'
                and (p_data->>'hostess')::int <= 20)))
       or (p_data ? 'early' and jsonb_typeof(p_data->'early') <> 'boolean')
       or (p_data ? 'hours' and not (jsonb_typeof(p_data->'hours') = 'null'
            or (jsonb_typeof(p_data->'hours') = 'number' and (p_data->>'hours') ~ '^[0-9]{1,2}(\.[0-9]+)?$'
                and (p_data->>'hours')::numeric <= 24))) then
      raise exception 'bad_input';
    end if;
    insert into public.gdo_responses(room, nick, data) values (p_room, p_nick, p_data)
    on conflict (room, nick) do update set data = excluded.data, updated_at = now();
    return json_build_object('ok', true);
  end if;

  if r.deadline is not null and r.deadline <= now() then raise exception 'closed'; end if;
  if existed then
    if coalesce((old.data->>'final')::boolean, false) then raise exception 'final_locked'; end if;
    if old.secret_hash is not null and old.secret_hash <> sh then raise exception 'nick_taken'; end if;
    oldheads := public.gdo_heads(old.data);
  else
    -- cap the number of rows per room so a token holder cannot fill the database
    select count(*) into rowcount from public.gdo_responses where room = p_room;
    if rowcount >= 150 then raise exception 'full'; end if;
  end if;
  newheads := public.gdo_heads(p_data);
  select coalesce(sum(public.gdo_heads(data)), 0) into total
    from public.gdo_responses where room = p_room and nick <> '__config';
  if total - oldheads + newheads > r.max_people then raise exception 'full'; end if;

  insert into public.gdo_responses(room, nick, data, secret_hash) values (p_room, p_nick, p_data, sh)
  on conflict (room, nick) do update set data = excluded.data, updated_at = now();
  return json_build_object('ok', true);
end $$;
-- create or replace keeps the existing grants (revoke from public, execute to anon).
