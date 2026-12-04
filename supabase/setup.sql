-- 暗記アプリ用のテーブルと写真置き場を作る SQL
-- Supabase の「SQL Editor」に全部貼り付けて「Run」を押してください。

create table if not exists public.decks (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now()
);

create table if not exists public.cards (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  deck_id uuid not null,
  front text not null default '',
  back text not null default '',
  note text not null default '',
  image_path text,
  state smallint not null default 0,
  due timestamptz,
  stability double precision not null default 0,
  difficulty double precision not null default 0,
  reps integer not null default 0,
  lapses integer not null default 0,
  last_review timestamptz,
  created_at timestamptz not null default now(),
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now()
);

create index if not exists cards_user_sync on public.cards (user_id, server_updated_at);
create index if not exists decks_user_sync on public.decks (user_id, server_updated_at);

-- 同期用：サーバーが受け取った時刻を記録する
create or replace function public.touch_server_updated_at()
returns trigger language plpgsql as $$
begin
  new.server_updated_at := clock_timestamp();
  return new;
end $$;

drop trigger if exists decks_touch on public.decks;
create trigger decks_touch before insert or update on public.decks
  for each row execute function public.touch_server_updated_at();
drop trigger if exists cards_touch on public.cards;
create trigger cards_touch before insert or update on public.cards
  for each row execute function public.touch_server_updated_at();

-- アプリ（ログインした人）からテーブルを使えるようにする
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.decks, public.cards to authenticated;

-- 自分のデータしか読み書きできないようにする
alter table public.decks enable row level security;
alter table public.cards enable row level security;

drop policy if exists "own decks" on public.decks;
create policy "own decks" on public.decks for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "own cards" on public.cards;
create policy "own cards" on public.cards for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- 写真置き場（非公開）
insert into storage.buckets (id, name, public)
values ('photos', 'photos', false)
on conflict (id) do update set public = false;

drop policy if exists "own photos read" on storage.objects;
create policy "own photos read" on storage.objects for select to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "own photos write" on storage.objects;
create policy "own photos write" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "own photos update" on storage.objects;
create policy "own photos update" on storage.objects for update to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "own photos delete" on storage.objects;
create policy "own photos delete" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
