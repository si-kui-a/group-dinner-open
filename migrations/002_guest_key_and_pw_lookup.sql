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
