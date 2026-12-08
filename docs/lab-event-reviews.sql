create table public.lab_event_reviews (
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid not null,
  event_at timestamptz not null,
  through_at timestamptz not null check (through_at >= event_at),
  classification text not null check (classification in ('irrigation', 'disturbance')),
  primary key (user_id, device_id, event_at)
);

alter table public.lab_event_reviews enable row level security;
revoke all on public.lab_event_reviews from public, anon, authenticated;
grant select, insert, update, delete on public.lab_event_reviews to authenticated;

create policy "Researchers review events for their own Minis"
on public.lab_event_reviews for all to authenticated
using (
  user_id = (select auth.uid())
  and not coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false)
  and exists (
    select 1 from public.devices d
    where d.id = lab_event_reviews.device_id and d.device_code ~* '^Mini'
  )
)
with check (
  user_id = (select auth.uid())
  and not coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false)
  and exists (
    select 1 from public.devices d
    where d.id = lab_event_reviews.device_id and d.device_code ~* '^Mini'
  )
);
