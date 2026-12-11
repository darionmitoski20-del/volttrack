-- ============================================================================
-- VoltTrack — 0046 Deliveries (owner only)
--
-- Orders from suppliers (Platt, Crescent, Amazon…) that come to a job site or
-- to the garage: date and time window, items ordered vs received, the order
-- document, a tracking link (Amazon), a photo when it arrives.
-- The owner can turn the whole feature off in Settings (deliveries_enabled).
-- Reminders: the day before, and when it is late (date passed, not received).
-- Files: private bucket 'deliveries', path {company_id}/{file}, owner only.
-- ============================================================================

alter table public.companies
  add column if not exists deliveries_enabled boolean not null default true;

create table if not exists public.deliveries (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  supplier text not null,
  po_number text,
  job_site_id uuid references public.job_sites(id) on delete set null,   -- null = garage / shop
  delivery_date date,
  time_window text,
  status text not null default 'ordered' check (status in ('ordered', 'way', 'received', 'late', 'partial')),
  total numeric(12,2),
  tracking_url text,
  doc_path text,
  photo_path text,
  notes text,
  received_at timestamptz,
  late_notified boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_deliveries_company on public.deliveries(company_id, delivery_date);

drop trigger if exists trg_deliveries_updated on public.deliveries;
create trigger trg_deliveries_updated before update on public.deliveries
  for each row execute function public.set_updated_at();

create table if not exists public.delivery_items (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.deliveries(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  name text not null,
  qty_ordered numeric(10,2) not null default 1,
  qty_received numeric(10,2),
  unit_price numeric(12,2),
  sort int not null default 0
);
create index if not exists idx_delivery_items_delivery on public.delivery_items(delivery_id, sort);

alter table public.deliveries enable row level security;
alter table public.delivery_items enable row level security;

drop policy if exists deliveries_owner on public.deliveries;
create policy deliveries_owner on public.deliveries for all
  using (public.is_company_owner(company_id)) with check (public.is_company_owner(company_id));
grant select, insert, update, delete on public.deliveries to authenticated;

drop policy if exists delivery_items_owner on public.delivery_items;
create policy delivery_items_owner on public.delivery_items for all
  using (public.is_company_owner(company_id)) with check (public.is_company_owner(company_id));
grant select, insert, update, delete on public.delivery_items to authenticated;

insert into storage.buckets (id, name, public, file_size_limit)
values ('deliveries', 'deliveries', false, 15728640)
on conflict (id) do nothing;

drop policy if exists "deliveries owner read" on storage.objects;
create policy "deliveries owner read" on storage.objects for select to authenticated
  using (bucket_id = 'deliveries' and public.is_company_owner(((storage.foldername(name))[1])::uuid));
drop policy if exists "deliveries owner upload" on storage.objects;
create policy "deliveries owner upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'deliveries' and public.is_company_owner(((storage.foldername(name))[1])::uuid));
drop policy if exists "deliveries owner delete" on storage.objects;
create policy "deliveries owner delete" on storage.objects for delete to authenticated
  using (bucket_id = 'deliveries' and public.is_company_owner(((storage.foldername(name))[1])::uuid));

-- daily: remind the day before, mark late ones and tell the owner once
create or replace function public.deliveries_daily()
returns int language plpgsql security definer set search_path = public as $$
declare n int := 0; r record; today date;
begin
  for r in
    select d.*, c.timezone, js.name as site_name
    from public.deliveries d
    join public.companies c on c.id = d.company_id
    left join public.job_sites js on js.id = d.job_site_id
    where c.deliveries_enabled and d.delivery_date is not null and d.status in ('ordered', 'way', 'late')
  loop
    today := (now() at time zone coalesce(r.timezone, 'America/New_York'))::date;
    if r.delivery_date = today + 1 and r.status <> 'late' then
      insert into public.notifications (company_id, user_id, type, title, message)
      select r.company_id, m.user_id, 'delivery',
             'Delivery tomorrow: ' || r.supplier,
             coalesce(r.po_number || ' · ', '') || coalesce(r.site_name, 'Garage') || coalesce(' · ' || r.time_window, '')
      from public.company_members m where m.company_id = r.company_id and m.role = 'owner' and m.status = 'active';
      n := n + 1;
    elsif r.delivery_date < today and not r.late_notified then
      update public.deliveries set status = 'late', late_notified = true where id = r.id;
      insert into public.notifications (company_id, user_id, type, title, message)
      select r.company_id, m.user_id, 'delivery',
             'Delivery late: ' || r.supplier,
             coalesce(r.po_number || ' · ', '') || 'was due ' || to_char(r.delivery_date, 'Mon DD') || ' · ' || coalesce(r.site_name, 'Garage')
      from public.company_members m where m.company_id = r.company_id and m.role = 'owner' and m.status = 'active';
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;
revoke all on function public.deliveries_daily() from public, anon, authenticated;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('deliveries-daily') where exists (select 1 from cron.job where jobname = 'deliveries-daily');
    perform cron.schedule('deliveries-daily', '0 12 * * *', 'select public.deliveries_daily()');
  end if;
end $$;
