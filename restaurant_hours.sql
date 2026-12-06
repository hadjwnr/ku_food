begin;

-- Intervals are local minutes from midnight. Ends over 1440 cross midnight.
create function public.valid_restaurant_hours(periods jsonb)
returns boolean
language plpgsql immutable strict
set search_path = ''
as $$
declare
  period jsonb;
  starts integer;
  ends integer;
  previous_end integer := 0;
begin
  if jsonb_typeof(periods) <> 'array' then return false; end if;
  if jsonb_array_length(periods) > 8 then return false; end if;
  for period in select value from jsonb_array_elements(periods)
  loop
    if jsonb_typeof(period) is distinct from 'array' then return false; end if;
    if jsonb_array_length(period) <> 2
       or coalesce(period->>0, '') !~ '^[0-9]{1,4}$'
       or coalesce(period->>1, '') !~ '^[0-9]{1,4}$'
       or jsonb_typeof(period->0) <> 'number'
       or jsonb_typeof(period->1) <> 'number' then return false; end if;
    starts := (period->>0)::integer;
    ends := (period->>1)::integer;
    if starts < previous_end or starts >= 1440
       or ends <= starts or ends > starts + 1440 then return false; end if;
    previous_end := ends;
  end loop;
  return true;
end;
$$;

create table public.restaurant_hours (
  id bigint generated always as identity primary key,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  weekday smallint check (weekday between 0 and 6),
  special_date date,
  periods jsonb not null default '[]'::jsonb
    check (public.valid_restaurant_hours(periods)),
  check ((weekday is null) <> (special_date is null)),
  unique (restaurant_id, weekday),
  unique (restaurant_id, special_date)
);

alter table public.restaurant_hours enable row level security;
revoke all on public.restaurant_hours from anon, authenticated;
grant select on public.restaurant_hours to anon, authenticated;
grant insert, update, delete on public.restaurant_hours to authenticated;

create policy restaurant_hours_read on public.restaurant_hours
  for select to anon, authenticated using (true);

create policy restaurant_hours_admin_write on public.restaurant_hours
  for all to authenticated
  using (exists (select 1 from public.restaurant_admins where user_id = (select auth.uid())))
  with check (exists (select 1 from public.restaurant_admins where user_id = (select auth.uid())));

commit;
