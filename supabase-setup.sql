-- Baby Tracker database setup. Paste this whole file into Supabase → SQL Editor → Run.
-- One table holds everything (kids, feeds, diapers, sleep, foods...), so new
-- features never need database changes.

create table if not exists public.records (
  id          text primary key,
  doc         jsonb not null,
  updated_at  timestamptz not null,
  deleted     boolean not null default false,
  synced_at   timestamptz not null default now()
);
create index if not exists records_synced_at on public.records (synced_at);

-- Stamp every write with the server's clock (phones use this to fetch "what's new"),
-- and ignore an older edit arriving after a newer one.
create or replace function public.records_stamp() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.updated_at < old.updated_at then
    return null;
  end if;
  new.synced_at := clock_timestamp();
  return new;
end $$;

drop trigger if exists records_stamp on public.records;
create trigger records_stamp before insert or update on public.records
for each row execute function public.records_stamp();

-- Only signed-in users (your family login) can read or write. Nobody else.
alter table public.records enable row level security;
drop policy if exists "family only" on public.records;
create policy "family only" on public.records
  for all to authenticated using (true) with check (true);

grant select, insert, update on public.records to authenticated;
