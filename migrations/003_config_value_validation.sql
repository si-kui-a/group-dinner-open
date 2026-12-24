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
