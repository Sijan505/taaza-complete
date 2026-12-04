-- ============================================================
-- Taaza Resort — Outside / Counter Orders: one row per order.
--
-- HOW TO RUN: Supabase → SQL Editor → New query → paste this whole
-- file → Run. Safe to run more than once.
--
-- Why: outside orders used to live as ONE JSON array in
-- taaza_sync (key 'taaza_outside_orders'). Every save rewrote the whole
-- array, so the web and the staff app saving at the same moment could
-- lose an order, and every change sent the entire history (~270 KB)
-- to every open device. Now each order is its own row (id = billNum),
-- exactly like taaza_qr_orders / taaza_daily_sales.
--
-- Existing data: orders are COPIED from the old taaza_sync row. That
-- row is NOT changed or deleted — it stays as a backup. Re-running this
-- file copies only orders that aren't in the new table yet (never
-- overwrites one), so it is also the way to pick up any order saved by
-- an old, not-yet-refreshed admin page during the switch-over.
-- ============================================================

create table if not exists taaza_outside_orders (
  id          text primary key,              -- = billNum, e.g. 'OUT-123456'
  data        jsonb not null,
  updated_at  timestamptz not null default now()
);

-- The staff app loads one day at a time ("View Bill" date picker).
create index if not exists taaza_outside_orders_date_idx
  on taaza_outside_orders ((data->>'date'));

alter table taaza_outside_orders enable row level security;
drop policy if exists "public full access" on taaza_outside_orders;
create policy "public full access" on taaza_outside_orders
  for all using (true) with check (true);

-- Realtime: web and app see each other's orders live, one row at a time.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'taaza_outside_orders'
  ) then
    alter publication supabase_realtime add table taaza_outside_orders;
  end if;
end $$;

-- Copy existing orders (read-only on taaza_sync).
insert into taaza_outside_orders (id, data, updated_at)
select o->>'billNum', o || jsonb_build_object('id', o->>'billNum'), now()
from taaza_sync s,
     jsonb_array_elements(case when jsonb_typeof(s.data) = 'array' then s.data else '[]'::jsonb end) o
where s.key = 'taaza_outside_orders'
  and coalesce(o->>'billNum', '') <> ''
on conflict (id) do nothing;

-- Check: both numbers should match (715 orders at the time of writing).
select
  (select jsonb_array_length(data) from taaza_sync where key = 'taaza_outside_orders') as orders_in_old_row,
  (select count(*) from taaza_outside_orders)                                           as orders_in_new_table;
