create table public.lab_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  device_id uuid not null,
  kind text not null check (kind in ('observation', 'prediction')),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  event_at timestamptz not null,
  predicted_g numeric(8,1) check (predicted_g between 0 and 50000),
  actual_g numeric,
  actual_at timestamptz,
  outcome_reading_id bigint,
  created_at timestamptz not null default now(),
  check (
    (kind = 'observation' and predicted_g is null and outcome_reading_id is null)
    or (kind = 'prediction' and predicted_g is not null)
  ),
  check (
    (actual_g is null and actual_at is null and outcome_reading_id is null)
    or (actual_g is not null and actual_at is not null and outcome_reading_id is not null
        and abs(extract(epoch from actual_at - event_at)) <= 3600)
  )
);

create index lab_entries_user_device_created_idx on public.lab_entries (user_id, device_id, created_at desc);

alter table public.lab_entries enable row level security;
revoke all on public.lab_entries from public, anon, authenticated;
grant select on public.lab_entries to authenticated;
grant insert (device_id, kind, title, body, event_at, predicted_g) on public.lab_entries to authenticated;
grant update (title, body, event_at, actual_g, actual_at, outcome_reading_id) on public.lab_entries to authenticated;

create policy "Researchers access entries for their own Minis"
on public.lab_entries for all to authenticated
using (
  user_id = (select auth.uid())
  and not coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false)
  and exists (
    select 1 from public.devices d
    where d.id = lab_entries.device_id and d.device_code ~* '^Mini'
  )
)
with check (
  user_id = (select auth.uid())
  and not coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false)
  and exists (
    select 1 from public.devices d
    where d.id = lab_entries.device_id and d.device_code ~* '^Mini'
  )
);

create function public.lab_keep_prediction()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.kind = 'prediction' and (
    new.title is distinct from old.title or new.body is distinct from old.body
    or new.event_at is distinct from old.event_at
  ) then
    raise exception 'The original prediction is fixed.';
  end if;
  if new.outcome_reading_id is not null and not exists (
    select 1 from public.readings r where r.id = new.outcome_reading_id
    and r.device_id = old.device_id and r.weight_g = new.actual_g
    and coalesce(r.measured_at, r.created_at) = new.actual_at
  ) then
    raise exception 'The outcome must match a reading from the selected Mini.';
  end if;
  return new;
end;
$$;

revoke execute on function public.lab_keep_prediction() from public, anon, authenticated;
create trigger lab_keep_prediction before update on public.lab_entries
for each row execute function public.lab_keep_prediction();
