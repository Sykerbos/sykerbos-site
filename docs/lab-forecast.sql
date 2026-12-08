create schema if not exists lab_forecast_private;
revoke all on schema lab_forecast_private from public, anon, authenticated;

create table lab_forecast_private.config (
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
  early_g numeric not null check (early_g > 0),
  middle_g numeric not null check (middle_g > 0),
  late_g numeric not null check (late_g > 0),
  primary key (user_id, device_id)
);

create table public.lab_daily_forecasts (
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
  issued_day date not null,
  issued_at timestamptz not null,
  baseline_at timestamptz not null,
  target_at timestamptz not null,
  cycle_at timestamptz,
  cycle_source text not null,
  phase integer not null check (phase between 1 and 3),
  baseline_g numeric not null,
  phase_loss_g numeric not null,
  prior_loss_g numeric,
  forecast_loss_g numeric not null,
  forecast_g numeric generated always as (baseline_g - forecast_loss_g) stored,
  adjustment_pct numeric(20,10) generated always as
    (round(100 * (forecast_loss_g / phase_loss_g - 1), 10)) stored,
  weight_loss_pct numeric(20,10) generated always as
    (round(100 * forecast_loss_g / baseline_g, 10)) stored,
  forecast_radius_g numeric not null default 2.7 check (forecast_radius_g > 0),
  range_sample_count integer not null default 0,
  forecast_min_g numeric generated always as (baseline_g - forecast_loss_g - forecast_radius_g) stored,
  forecast_max_g numeric generated always as (baseline_g - forecast_loss_g + forecast_radius_g) stored,
  model_curve jsonb not null,
  model_version text not null default 'dry-down-v1',
  actual_at timestamptz,
  actual_g numeric,
  status text not null default 'pending' check (status in ('pending','scored','interrupted','missing')),
  reason text,
  error_g numeric generated always as (case when status = 'scored' then actual_g - (baseline_g - forecast_loss_g) end) stored,
  error_pct numeric(20,10) generated always as
    (case when status = 'scored' then round(100 * (actual_g - (baseline_g - forecast_loss_g)) / nullif(actual_g, 0), 10) end) stored,
  actual_min_g numeric,
  actual_max_g numeric,
  temperature_min_c numeric,
  temperature_max_c numeric,
  primary key (user_id, device_id, issued_day)
);

alter table public.lab_daily_forecasts enable row level security;
revoke all on public.lab_daily_forecasts from public, anon, authenticated;
grant select on public.lab_daily_forecasts to authenticated;

create policy "Researchers read forecasts for their own Minis"
on public.lab_daily_forecasts for select to authenticated
using (
  user_id = (select auth.uid())
  and not coalesce((select (auth.jwt()->>'is_anonymous')::boolean), false)
  and exists (
    select 1 from public.devices d
    where d.id = lab_daily_forecasts.device_id and d.device_code ~* '^Mini'
  )
);

create function lab_forecast_private.phase(hours numeric)
returns integer language sql immutable set search_path = '' as $$
  select case when hours < 72 then 1 when hours < 168 then 2 else 3 end;
$$;

create function lab_forecast_private.samples(p_device uuid, p_start timestamptz, p_end timestamptz)
returns table(at timestamptz, weight numeric, run text)
language sql stable set search_path = '' as $$
  select distinct on (coalesce(r.measured_at, r.created_at))
    coalesce(r.measured_at, r.created_at), r.weight_g, r.run_id
  from public.readings r
  where r.device_id = p_device
    and coalesce(r.measured_at, r.created_at) between p_start and p_end
  order by coalesce(r.measured_at, r.created_at), r.id desc;
$$;

create function lab_forecast_private.window_problem(
  p_owner uuid, p_device uuid, p_start timestamptz, p_end timestamptz, p_weight numeric
)
returns text language sql stable set search_path = '' as $$
  select case when exists (
    select 1 from public.lab_event_reviews r
    where r.user_id = p_owner and r.device_id = p_device and r.event_at <= p_end
      and ((r.classification = 'disturbance' and r.through_at >= p_start)
        or (r.classification = 'irrigation' and r.event_at > p_start))
  ) then 'Reviewed irrigation or disturbance'
  when exists (
    select 1 from (
      select *, lag(at) over (order by at) as before_at,
        lag(weight) over (order by at) as before_weight, lag(run) over (order by at) as before_run
      from lab_forecast_private.samples(p_device, p_start, p_end)
    ) s
    where s.weight is null or s.weight < greatest(50, p_weight * 0.35)
       or s.weight > p_weight * 2.8
       or (s.before_at is not null and (
         s.at - s.before_at > interval '90 minutes' or s.run is distinct from s.before_run
         or abs(s.weight - s.before_weight) >= greatest(15, abs(s.before_weight) * 0.035)))
  ) then 'Uninterrupted weight series unavailable'
  end;
$$;

create function lab_forecast_private.tick(p_now timestamptz default clock_timestamp())
returns void language plpgsql set search_path = '' as $$
declare
  pot record;
  score record;
  latest record;
  reading record;
  anchor record;
  before_reading record;
  problem text;
  observed_g numeric;
  phase_id integer;
  previous_phase integer;
  profile numeric[];
  curve jsonb;
  expected_g numeric;
  prior_g numeric;
  observed_window record;
  range_radius numeric;
  range_count integer;
begin
  if not pg_try_advisory_xact_lock(82012609) then return; end if;

  for pot in
    select c.* from lab_forecast_private.config c
    join public.user_devices u using (user_id, device_id)
    join auth.users a on a.id = c.user_id and not a.is_anonymous
  loop
    -- Preserve a scored reading if it is later labelled, but remove it from metrics and training.
    update public.lab_daily_forecasts f
    set status = 'interrupted', reason = 'Reviewed irrigation or disturbance'
    where f.user_id = pot.user_id and f.device_id = pot.device_id and f.status = 'scored'
      and exists (
        select 1 from public.lab_event_reviews r where r.user_id = f.user_id and r.device_id = f.device_id
          and r.event_at <= f.actual_at
          and ((r.classification = 'disturbance' and r.through_at >= f.baseline_at)
            or (r.classification = 'irrigation' and r.event_at > f.baseline_at))
      );

    for score in
      select * from public.lab_daily_forecasts f
      where f.user_id = pot.user_id and f.device_id = pot.device_id
        and f.status = 'pending' and f.target_at <= p_now
    loop
      select s.* into reading from lab_forecast_private.samples(pot.device_id, score.target_at,
        least(p_now, score.target_at + interval '55 minutes')) s
      where s.weight is not null order by s.at limit 1;

      if found then
        problem := lab_forecast_private.window_problem(pot.user_id, pot.device_id, score.baseline_at, reading.at, score.baseline_g);
        select min(r.weight_g) as low, max(r.weight_g) as high,
          min(r.temperature_c) filter (where r.temperature_c between -30 and 60) as temp_low,
          max(r.temperature_c) filter (where r.temperature_c between -30 and 60) as temp_high
        into observed_window from public.readings r
        where r.device_id = pot.device_id and coalesce(r.measured_at,r.created_at) between score.baseline_at and reading.at;
        update public.lab_daily_forecasts f
        set actual_min_g = observed_window.low, actual_max_g = observed_window.high,
            temperature_min_c = observed_window.temp_low, temperature_max_c = observed_window.temp_high,
            actual_at = reading.at, actual_g = reading.weight,
            status = case when problem is null then 'scored' else 'interrupted' end, reason = problem
        where f.user_id = score.user_id and f.device_id = score.device_id and f.issued_day = score.issued_day;
      elsif p_now > score.target_at + interval '75 minutes' then
        update public.lab_daily_forecasts f set status = 'missing', reason = 'No weight arrived in the target window'
        where f.user_id = score.user_id and f.device_id = score.device_id and f.issued_day = score.issued_day;
      end if;
    end loop;

    if exists (
      select 1 from public.lab_daily_forecasts f where f.user_id = pot.user_id and f.device_id = pot.device_id
        and (f.status = 'pending' or f.issued_day = (p_now at time zone 'UTC')::date
             or f.issued_at > p_now - interval '20 hours')
    ) then continue; end if;

    select s.* into latest from lab_forecast_private.samples(pot.device_id, p_now - interval '90 minutes', p_now) s
    where s.weight is not null order by s.at desc limit 1;
    if not found or latest.weight not between 200 and 1500 then continue; end if;
    if exists (
      select 1 from public.lab_event_reviews r where r.user_id = pot.user_id and r.device_id = pot.device_id
        and r.classification = 'disturbance' and latest.at between r.event_at and r.through_at
    ) then continue; end if;

    -- Choose a documented watering, a sustained mass gain, or recovery after a severe disturbance.
    select candidate.at, candidate.source into anchor from (
      select r.event_at as at, 'Confirmed irrigation'::text as source, 3 as priority
      from public.lab_event_reviews r where r.user_id = pot.user_id and r.device_id = pot.device_id
        and r.classification = 'irrigation' and r.event_at between latest.at - interval '28 days' and latest.at
      union all
      select s.at, case when s.before_weight not between 200 and 1500
        then 'Recovery after disturbance' else 'Detected irrigation' end, 1
      from (
        select *, lag(weight) over (order by at) as before_weight, lag(at) over (order by at) as before_at,
          lead(weight) over (order by at) as next_weight, lead(at) over (order by at) as next_at,
          lag(run) over (order by at) as before_run, lead(run) over (order by at) as next_run
        from lab_forecast_private.samples(pot.device_id, latest.at - interval '28 days', latest.at)
      ) s
      where s.weight between 200 and 1500 and s.next_weight between 200 and 1500
        and s.at - s.before_at <= interval '90 minutes' and s.next_at - s.at <= interval '90 minutes'
        and s.before_run is not distinct from s.run and s.next_run is not distinct from s.run
        and (s.before_weight not between 200 and 1500 or (
          s.weight - s.before_weight >= greatest(15, s.before_weight * 0.035)
          and s.next_weight - s.before_weight >= greatest(8, (s.weight - s.before_weight) * 0.65)))
        and (s.before_weight between 200 and 1500 or abs(s.next_weight - s.weight) <= 15)
        and not exists (
          select 1 from public.lab_event_reviews r where r.user_id = pot.user_id and r.device_id = pot.device_id
            and r.classification = 'disturbance' and s.at between r.event_at and r.through_at
        )
    ) candidate order by candidate.at desc, candidate.priority desc limit 1;
    if not found or latest.at - anchor.at < interval '2 hours' then continue; end if;

    phase_id := lab_forecast_private.phase(extract(epoch from latest.at - anchor.at) / 3600);
    previous_phase := lab_forecast_private.phase(extract(epoch from latest.at - interval '24 hours' - anchor.at) / 3600);

    with priors as (
      select * from unnest(array[pot.early_g, pot.middle_g, pot.late_g]) with ordinality as p(grams, phase)
    ), per_cycle as (
      select f.phase, f.cycle_at, avg((f.baseline_g - f.actual_g) * 86400 /
        extract(epoch from (f.actual_at - f.baseline_at))) as loss_g, count(*) as days
      from public.lab_daily_forecasts f
      where f.user_id = pot.user_id and f.device_id = pot.device_id and f.status = 'scored'
        and f.baseline_g >= f.actual_g and f.issued_at >= p_now - interval '120 days'
        and f.cycle_source <> 'Recovery after disturbance'
      group by f.phase, f.cycle_at
    ), fitted as (
      select p.phase, round((4 * p.grams + coalesce(sum(c.loss_g), 0)) / (4 + count(c.cycle_at)), 6) as loss_g,
        count(c.cycle_at) as cycles, coalesce(sum(c.days), 0) as days
      from priors p left join per_cycle c on c.phase = p.phase group by p.phase, p.grams
    )
    select array_agg(loss_g order by phase),
      jsonb_agg(jsonb_build_object('phase', phase, 'loss_g', loss_g, 'cycles', cycles, 'days', days) order by phase)
    into profile, curve from fitted;

    prior_g := null;
    if latest.at - anchor.at >= interval '26 hours' then
      select s.* into before_reading from lab_forecast_private.samples(pot.device_id, latest.at - interval '24 hours 40 minutes',
        latest.at - interval '23 hours 20 minutes') s
      where s.weight is not null order by abs(extract(epoch from s.at - (latest.at - interval '24 hours'))) limit 1;
      if found and lab_forecast_private.window_problem(pot.user_id, pot.device_id, before_reading.at, latest.at, before_reading.weight) is null then
        observed_g := (before_reading.weight - latest.weight) * 86400 / extract(epoch from latest.at - before_reading.at);
        if observed_g >= 0 then prior_g := round(observed_g, 6); end if;
      end if;
    end if;

    expected_g := profile[phase_id];
    if prior_g is not null then
      expected_g := greatest(0, expected_g + 0.5 * (prior_g - profile[previous_phase]));
    end if;
    expected_g := round(least(expected_g, latest.weight * 0.25), 6);

    -- Freeze an empirical error band using only outcomes available before issuance.
    select count(*), percentile_cont(0.8) within group (order by abs(f.error_g))::numeric
    into range_count, range_radius from public.lab_daily_forecasts f
    where f.user_id = pot.user_id and f.device_id = pot.device_id and f.status = 'scored'
      and f.issued_at >= p_now - interval '120 days';
    if range_count < 10 then
      range_count := 0;
      range_radius := 2.7;
    end if;

    insert into public.lab_daily_forecasts (
      user_id, device_id, issued_day, issued_at, baseline_at, target_at, cycle_at,
      cycle_source, phase, baseline_g, phase_loss_g, prior_loss_g, forecast_loss_g, model_curve, forecast_radius_g, range_sample_count
    ) values (
      pot.user_id, pot.device_id, (p_now at time zone 'UTC')::date, p_now, latest.at, latest.at + interval '24 hours',
      anchor.at, anchor.source, phase_id, latest.weight, profile[phase_id], prior_g, expected_g, curve, greatest(0.1, round(range_radius, 3)), range_count
    ) on conflict do nothing;
  end loop;
end;
$$;

revoke all on all functions in schema lab_forecast_private from public, anon, authenticated;
