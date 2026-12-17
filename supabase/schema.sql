create table if not exists public.drafts (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  draft_id text not null,
  payload jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, draft_id)
);

alter table public.drafts enable row level security;

drop policy if exists "Users can read their own drafts" on public.drafts;
create policy "Users can read their own drafts"
  on public.drafts for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can add their own drafts" on public.drafts;
create policy "Users can add their own drafts"
  on public.drafts for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update their own drafts" on public.drafts;
create policy "Users can update their own drafts"
  on public.drafts for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete their own drafts" on public.drafts;
create policy "Users can delete their own drafts"
  on public.drafts for delete to authenticated
  using (auth.uid() = user_id);

grant select, insert, update, delete on public.drafts to authenticated;

create table if not exists public.shorts_jobs (
  job_date date primary key,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  status text not null check (status in ('generating', 'uploading', 'published', 'failed')),
  youtube_video_id text,
  error_message text,
  updated_at timestamptz not null default now()
);

alter table public.shorts_jobs enable row level security;

drop policy if exists "Owners can read their Shorts job status" on public.shorts_jobs;
create policy "Owners can read their Shorts job status"
  on public.shorts_jobs for select to authenticated
  using (auth.uid() = owner_user_id);

grant select on public.shorts_jobs to authenticated;

create table if not exists public.weekly_reports (
  week_start date primary key,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  week_end date not null,
  report_data jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.weekly_reports enable row level security;

drop policy if exists "Owners can read their weekly reports" on public.weekly_reports;
create policy "Owners can read their weekly reports"
  on public.weekly_reports for select to authenticated
  using (auth.uid() = owner_user_id);

grant select on public.weekly_reports to authenticated;
