-- Store profile avatars in the existing private chat-media bucket.
-- Owners can upload to their own avatar folder. A user's avatar is readable
-- only by that user and their current active chat partner.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and policyname = 'profile_avatar_insert_own'
  ) then
    create policy profile_avatar_insert_own
      on storage.objects for insert to authenticated
      with check (
        bucket_id = 'chat-media'
        and (storage.foldername(name))[1] = 'avatars'
        and (storage.foldername(name))[2] = auth.uid()::text
      );
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and policyname = 'profile_avatar_select_for_chat'
  ) then
    create policy profile_avatar_select_for_chat
      on storage.objects for select to authenticated
      using (
        bucket_id = 'chat-media'
        and (storage.foldername(name))[1] = 'avatars'
        and (
          (storage.foldername(name))[2] = auth.uid()::text
          or exists (
            select 1
            from public.chat_rooms r
            where r.status = 'active'
              and (
                (r.user_a = auth.uid() and r.user_b::text = (storage.foldername(name))[2])
                or (r.user_b = auth.uid() and r.user_a::text = (storage.foldername(name))[2])
              )
          )
        )
      );
  end if;
end;
$$;

-- Let each user permanently delete only files in their own avatar folder.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and policyname = 'profile_avatar_delete_own'
  ) then
    create policy profile_avatar_delete_own
      on storage.objects for delete to authenticated
      using (
        bucket_id = 'chat-media'
        and (storage.foldername(name))[1] = 'avatars'
        and (storage.foldername(name))[2] = auth.uid()::text
      );
  end if;
end;
$$;
