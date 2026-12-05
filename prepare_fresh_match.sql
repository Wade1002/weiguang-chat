-- Start every explicit matchmaking attempt in a new chat room.
-- Existing messages and media remain attached to their closed room.
create or replace function public.prepare_fresh_match()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception using errcode = '28000', message = 'Authentication required';
  end if;

  update public.chat_rooms
  set status = 'closed'
  where status = 'active'
    and (user_a = v_user_id or user_b = v_user_id);

  delete from public.match_queue
  where user_id = v_user_id;
end;
$$;

revoke all on function public.prepare_fresh_match() from public, anon;
grant execute on function public.prepare_fresh_match() to authenticated;
