-- ============================================================
-- Taaza Resort — change history for taaza_sync (run once in
-- Supabase → SQL Editor). Every UPDATE/DELETE of a taaza_sync row
-- (menu items, delivery foods, staff, stock, ledger, ...) first copies
-- the OLD row into taaza_sync_history, so a whole-array overwrite can
-- always be rolled back.
--
-- Restore example (menu, as it was before a given time):
--   select data, changed_at from taaza_sync_history
--    where key = 'taaza_menu_items' order by changed_at desc limit 20;
--   update taaza_sync set data = (select data from taaza_sync_history where id = <id>)
--    where key = 'taaza_menu_items';
-- ============================================================

create table if not exists taaza_sync_history (
  id          bigserial primary key,
  key         text not null,
  data        jsonb not null,
  old_updated_at timestamptz,
  changed_at  timestamptz not null default now(),
  op          text not null
);
create index if not exists taaza_sync_history_key_idx
  on taaza_sync_history (key, changed_at desc);

-- Not exposed to the public anon key: history is only readable from the
-- dashboard / SQL Editor, so a buggy or malicious client can't wipe it.
alter table taaza_sync_history enable row level security;

create or replace function taaza_sync_archive()
returns trigger as $$
begin
  if tg_op = 'DELETE' or old.data is distinct from new.data then
    insert into taaza_sync_history (key, data, old_updated_at, op)
    values (old.key, old.data, old.updated_at, tg_op);
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$ language plpgsql security definer;

drop trigger if exists trg_taaza_sync_archive on taaza_sync;
create trigger trg_taaza_sync_archive
  before update or delete on taaza_sync
  for each row execute function taaza_sync_archive();

-- Optional housekeeping: keep 60 days of history.
-- delete from taaza_sync_history where changed_at < now() - interval '60 days';
