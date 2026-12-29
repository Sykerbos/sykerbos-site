-- Additive change; existing plant ownership policies govern this column.
alter table public.plants add column if not exists measurement_context jsonb;
comment on column public.plants.measurement_context is
  'Versioned current pot/location analysis boundary and explicitly confirmed reference weights. Prior raw readings and original setup references are retained.';
