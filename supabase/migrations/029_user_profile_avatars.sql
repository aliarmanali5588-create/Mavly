-- Mavly: User profile details & avatar persistence + Supabase Storage bucket.
-- Additive and idempotent. Safe to re-run.

begin;

create table if not exists public.user_profiles (
    user_id uuid primary key references auth.users (id) on delete cascade,
    full_name text,
    avatar_type text not null default 'default'
        check (avatar_type in ('default', 'preset', 'upload')),
    avatar_id text,
    avatar_storage_path text,
    avatar_url text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table public.user_profiles enable row level security;

drop policy if exists "user_profiles_select_own" on public.user_profiles;
create policy "user_profiles_select_own"
    on public.user_profiles
    for select
    to authenticated
    using (auth.uid() = user_id);

drop policy if exists "user_profiles_insert_own" on public.user_profiles;
create policy "user_profiles_insert_own"
    on public.user_profiles
    for insert
    to authenticated
    with check (auth.uid() = user_id);

drop policy if exists "user_profiles_update_own" on public.user_profiles;
create policy "user_profiles_update_own"
    on public.user_profiles
    for update
    to authenticated
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);

-- Dedicated bucket for user-uploaded profile photos (separate from preset SVGs).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
    'mavly-avatars',
    'mavly-avatars',
    true,
    5242880,
    array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
    set public = excluded.public,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "mavly_avatars_public_read" on storage.objects;
create policy "mavly_avatars_public_read"
    on storage.objects
    for select
    to public
    using (bucket_id = 'mavly-avatars');

drop policy if exists "mavly_avatars_user_insert" on storage.objects;
create policy "mavly_avatars_user_insert"
    on storage.objects
    for insert
    to authenticated
    with check (
        bucket_id = 'mavly-avatars'
        and (storage.foldername(name))[1] = auth.uid()::text
    );

drop policy if exists "mavly_avatars_user_update" on storage.objects;
create policy "mavly_avatars_user_update"
    on storage.objects
    for update
    to authenticated
    using (
        bucket_id = 'mavly-avatars'
        and (storage.foldername(name))[1] = auth.uid()::text
    )
    with check (
        bucket_id = 'mavly-avatars'
        and (storage.foldername(name))[1] = auth.uid()::text
    );

drop policy if exists "mavly_avatars_user_delete" on storage.objects;
create policy "mavly_avatars_user_delete"
    on storage.objects
    for delete
    to authenticated
    using (
        bucket_id = 'mavly-avatars'
        and (storage.foldername(name))[1] = auth.uid()::text
    );

commit;
