-- Run in a Supabase PostgreSQL project. Client uses only the public anon key.
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  display_name text not null check (char_length(display_name) between 2 and 30),
  role text not null default 'user' check (role in ('user', 'admin'))
);
create function public.create_profile() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles(id, display_name) values (new.id, left(coalesce(nullif(trim(new.raw_user_meta_data->>'display_name'), ''), '读者'), 30));
  return new;
end $$;
create trigger on_user_created after insert on auth.users for each row execute function public.create_profile();
create table public.posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles on delete cascade,
  body text not null check (char_length(trim(body)) between 1 and 5000),
  created_at timestamptz not null default now(),
  status text not null default 'published' check (status in ('published', 'hidden', 'deleted'))
);
create table public.comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts on delete cascade,
  author_id uuid not null references public.profiles on delete cascade,
  body text not null check (char_length(trim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);
create table public.likes (
  post_id uuid not null references public.posts on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  primary key(post_id, user_id)
);
create table public.booklists (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles on delete cascade,
  title text not null check (char_length(trim(title)) between 1 and 80),
  description text not null default '' check (char_length(description) <= 500),
  type text not null default 'personal' check (type in ('personal', 'course', 'exam', 'textbook', 'custom')),
  visibility text not null default 'private' check (visibility in ('private', 'public')),
  status text not null default 'published' check (status in ('published', 'hidden', 'deleted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.booklist_items (
  id uuid primary key default gen_random_uuid(),
  booklist_id uuid not null references public.booklists on delete cascade,
  title text not null check (char_length(trim(title)) between 1 and 200),
  author text not null default '',
  note text not null default '',
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
create table public.booklist_favorites (
  booklist_id uuid not null references public.booklists on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  created_at timestamptz not null default now(),
  primary key (booklist_id, user_id)
);
create index posts_created on public.posts(created_at desc);
create index comments_post on public.comments(post_id, created_at);
alter table public.profiles enable row level security;
alter table public.posts enable row level security;
alter table public.comments enable row level security;
alter table public.likes enable row level security;
alter table public.booklists enable row level security;
alter table public.booklist_items enable row level security;
alter table public.booklist_favorites enable row level security;
grant select on public.profiles, public.posts, public.comments, public.likes to anon, authenticated;
grant insert, delete on public.posts, public.comments, public.likes to authenticated;
grant update (status) on public.posts to authenticated;
grant select on public.booklists, public.booklist_items, public.booklist_favorites to anon, authenticated;
grant insert, update, delete on public.booklists, public.booklist_items, public.booklist_favorites to authenticated;
create policy profiles_read on public.profiles for select using (true);
create policy posts_read on public.posts for select using (status = 'published' or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));
create policy posts_create on public.posts for insert to authenticated with check (auth.uid() = author_id);
create policy posts_delete on public.posts for delete to authenticated using (auth.uid() = author_id);
create policy posts_moderate on public.posts for update to authenticated using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')) with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));
create policy comments_read on public.comments for select using (true);
create policy comments_create on public.comments for insert to authenticated with check (auth.uid() = author_id);
create policy comments_delete on public.comments for delete to authenticated using (auth.uid() = author_id);
create policy likes_read on public.likes for select using (true);
create policy likes_create on public.likes for insert to authenticated with check (auth.uid() = user_id);
create policy likes_delete on public.likes for delete to authenticated using (auth.uid() = user_id);
create policy booklists_read on public.booklists for select using (status = 'published' and (visibility = 'public' or owner_id = auth.uid()) or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));
create policy booklists_create on public.booklists for insert to authenticated with check (auth.uid() = owner_id);
create policy booklists_update on public.booklists for update to authenticated using (auth.uid() = owner_id or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')) with check (auth.uid() = owner_id or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));
create policy booklists_delete on public.booklists for delete to authenticated using (auth.uid() = owner_id or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));
create policy booklist_items_read on public.booklist_items for select using (exists (select 1 from public.booklists where id = booklist_id and (visibility = 'public' and status = 'published' or owner_id = auth.uid())) or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));
create policy booklist_items_write on public.booklist_items for all to authenticated using (exists (select 1 from public.booklists where id = booklist_id and owner_id = auth.uid()) or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')) with check (exists (select 1 from public.booklists where id = booklist_id and owner_id = auth.uid()) or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));
create policy booklist_favorites_read on public.booklist_favorites for select using (true);
create policy booklist_favorites_write on public.booklist_favorites for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create index booklists_public on public.booklists(visibility, status, updated_at desc);
create index booklist_items_order on public.booklist_items(booklist_id, sort_order);
create index booklist_favorites_user on public.booklist_favorites(user_id, created_at desc);

-- Run once after creating your account, replacing the email address.
-- update public.profiles set role = 'admin' where id = (select id from auth.users where email = 'you@example.com');
