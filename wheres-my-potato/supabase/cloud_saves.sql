-- WHERE'S MY POTATO? — sauvegardes en ligne par code
-- À coller UNE FOIS dans Supabase → SQL Editor → Run (projet du jeu).
-- La table n'est accessible qu'au travers des 3 fonctions ci-dessous (RLS sans policy).

create table if not exists public.wmp_saves (
  code text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.wmp_saves enable row level security;

create or replace function public.wmp_load(p_code text) returns jsonb
language sql security definer set search_path = public as $$
  select data from public.wmp_saves where code = lower(trim(p_code));
$$;

create or replace function public.wmp_create(p_code text, p_data jsonb) returns boolean
language plpgsql security definer set search_path = public as $$
declare c text := lower(trim(p_code));
begin
  if c !~ '^[a-z0-9]{4,16}$' or pg_column_size(p_data) > 300000 then return false; end if;
  insert into public.wmp_saves(code, data) values (c, p_data) on conflict (code) do nothing;
  return found;
end $$;

create or replace function public.wmp_put(p_code text, p_data jsonb) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if pg_column_size(p_data) > 300000 then return false; end if;
  -- refuse an older version (a device left open with an old game must not erase newer progress)
  update public.wmp_saves set data = p_data, updated_at = now()
   where code = lower(trim(p_code))
     and coalesce((data->>'rev')::bigint, 0) < coalesce((p_data->>'rev')::bigint, 0);
  return found;
end $$;

revoke all on public.wmp_saves from anon, authenticated;
grant execute on function public.wmp_load(text), public.wmp_create(text, jsonb), public.wmp_put(text, jsonb) to anon, authenticated;
