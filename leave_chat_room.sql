-- Allows an authenticated participant to end only their own active chat room.
create or replace function public.leave_chat_room(p_room_id uuid)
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
  where id = p_room_id
    and status = 'active'
    and (user_a = v_user_id or user_b = v_user_id);

  if not found and not exists (
    select 1
    from public.chat_rooms
    where id = p_room_id
      and (user_a = v_user_id or user_b = v_user_id)
  ) then
    raise exception using errcode = '42501', message = 'Not a participant in this room';
  end if;

  delete from public.match_queue
  where user_id = v_user_id;
end;
$$;

revoke all on function public.leave_chat_room(uuid) from public, anon;
grant execute on function public.leave_chat_room(uuid) to authenticated;
