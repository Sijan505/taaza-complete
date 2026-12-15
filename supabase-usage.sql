-- ============================================================
-- Taaza Resort — database usage meter for the admin panel
-- (Admin → System → Backup & Storage).
--
-- HOW TO RUN: Supabase → SQL Editor → New query → paste this whole
-- file → Run. Safe to run more than once. Run it again in any new
-- database you move to, so the meter works there too.
--
-- taaza_db_usage() returns only sizes and row counts, never any row
-- data, so it is safe to let the public anon key call it.
-- ============================================================

create or replace function taaza_db_usage() returns jsonb
language sql stable security definer
set search_path = public, pg_catalog
as $$
  select jsonb_build_object(
    'db_bytes', pg_database_size(current_database()),
    'tables', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name',  c.relname,
               'bytes', pg_total_relation_size(c.oid),
               'rows',  greatest(c.reltuples, 0)::bigint
             ) order by pg_total_relation_size(c.oid) desc)
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relkind = 'r'
         and c.relname like 'taaza\_%'
    ), '[]'::jsonb),
    'checked_at', now()
  )
$$;

grant execute on function taaza_db_usage() to anon, authenticated;
