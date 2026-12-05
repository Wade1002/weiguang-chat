-- Let a profile leave gender blank. Nicknames remain non-empty; the client supplies "匿名使用者" when omitted.
alter table public.profiles alter column gender drop not null;

-- A blank gender only matches users whose preference is "any"; gender-specific filters remain accurate.
create or replace function public.find_match()
returns table (
  matched_room_id uuid,
  partner_nickname text,
  partner_gender text,
  partner_bio text,
  partner_avatar_path text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_gender text;
  v_looking_for text;
  v_room_id uuid;
  v_partner_id uuid;
  v_partner_nickname text;
  v_partner_gender text;
  v_partner_bio text;
  v_partner_avatar_path text;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select p.gender, p.looking_for
  into v_gender, v_looking_for
  from public.profiles p
  where p.user_id = v_user_id;

  if not found then
    raise exception 'Create a profile before matching';
  end if;

  select r.id, case when r.user_a = v_user_id then r.user_b else r.user_a end
  into v_room_id, v_partner_id
  from public.chat_rooms r
  where r.status = 'active'
    and (r.user_a = v_user_id or r.user_b = v_user_id)
  order by r.created_at desc
  limit 1;

  if v_room_id is not null then
    select p.nickname, p.gender, p.bio, p.avatar_path
    into v_partner_nickname, v_partner_gender, v_partner_bio, v_partner_avatar_path
    from public.profiles p
    where p.user_id = v_partner_id;

    return query select v_room_id, v_partner_nickname, v_partner_gender,
      v_partner_bio, v_partner_avatar_path;
    return;
  end if;

  insert into public.match_queue (user_id)
  values (v_user_id)
  on conflict (user_id) do nothing;

  perform 1
  from public.match_queue q
  where q.user_id = v_user_id
  for update;

  select q.user_id, p.nickname, p.gender, p.bio, p.avatar_path
  into v_partner_id, v_partner_nickname, v_partner_gender, v_partner_bio,
    v_partner_avatar_path
  from public.match_queue q
  join public.profiles p on p.user_id = q.user_id
  where q.user_id <> v_user_id
    and (v_looking_for = 'any' or p.gender = v_looking_for)
    and (p.looking_for = 'any' or (v_gender is not null and p.looking_for = v_gender))
    and not exists (
      select 1
      from public.chat_rooms r
      where r.status = 'active'
        and (r.user_a = q.user_id or r.user_b = q.user_id)
    )
    and not exists (
      select 1
      from public.chat_blocks b
      where b.blocked_until > now()
        and ((b.blocker_id = v_user_id and b.blocked_id = q.user_id)
          or (b.blocker_id = q.user_id and b.blocked_id = v_user_id))
    )
  order by q.queued_at
  limit 1
  for update of q skip locked;

  if v_partner_id is null then
    return query select null::uuid, null::text, null::text, null::text, null::text;
    return;
  end if;

  if v_user_id < v_partner_id then
    insert into public.chat_rooms (user_a, user_b)
    values (v_user_id, v_partner_id)
    returning id into v_room_id;
  else
    insert into public.chat_rooms (user_a, user_b)
    values (v_partner_id, v_user_id)
    returning id into v_room_id;
  end if;

  delete from public.match_queue
  where user_id in (v_user_id, v_partner_id);

  return query select v_room_id, v_partner_nickname, v_partner_gender,
    v_partner_bio, v_partner_avatar_path;
end;
$$;


revoke all on function public.find_match() from public, anon;
grant execute on function public.find_match() to authenticated;
