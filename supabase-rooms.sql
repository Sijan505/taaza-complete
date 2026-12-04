-- ============================================================
-- Taaza Resort — room bookings: double-booking guard,
-- safe partial updates, and room orders linked to a stay.
--
-- HOW TO RUN: Supabase → SQL Editor → New query → paste this whole
-- file → Run. Safe to run more than once.
--
-- What it adds:
--   1. taaza_res_guard   — refuses a reservation that would put two
--      guests in the same room on overlapping dates (or into a room
--      whose guest has arrived and not checked out). Runs inside the
--      database with a per-room lock, so two people booking at the same
--      moment can't both succeed — whichever app or page they use.
--   2. taaza_patch_reservation(id, patch) — changes only the given
--      fields of one reservation, so two devices editing the same
--      booking can't overwrite each other's changes.
--   3. taaza_qr_link     — stamps every room-service order with the
--      reservationId of the guest staying in that room when it was
--      ordered, so bills follow the booking, never the room number.
--      Also links existing room orders (one-time backfill at the end).
-- ============================================================

-- ---------- helpers ----------
-- 'YYYY-MM-DD…' → date (null if missing/invalid).
create or replace function taaza_d(t text) returns date
language sql immutable as $$
  select case when t ~ '^\d{4}-\d{2}-\d{2}'
              then make_date(substr(t,1,4)::int, substr(t,6,2)::int, substr(t,9,2)::int) end
$$;

-- Resort-local "today" (Nepal, UTC+5:45).
create or replace function taaza_today() returns date
language sql stable as $$ select (now() at time zone 'Asia/Kathmandu')::date $$;

-- A reservation holds its room while it has a room number, is not
-- checked out, and is not cancelled.
create or replace function taaza_res_active(d jsonb) returns boolean
language sql immutable as $$
  select coalesce(d->>'roomNumber','') ~ '^\d+$'
     and coalesce(d->>'checkedOut','false') <> 'true'
     and coalesce(d->>'status','') <> 'Cancelled'
$$;

-- First night held.
create or replace function taaza_res_lo(d jsonb) returns date
language sql immutable as $$ select taaza_d(d->>'checkIn') $$;

-- Day after the last night held. A short stay (or a same-day stay)
-- holds its one day. A guest who has arrived (check-in today or
-- earlier) and is not checked out holds the room until at least
-- tomorrow — even past their planned check-out date — because they are
-- still physically in the room.
create or replace function taaza_res_hi(d jsonb, today date) returns date
language sql immutable as $$
  select case
           when taaza_res_lo(d) is null then null
           when taaza_res_lo(d) <= today then greatest(planned, today + 1)
           else planned
         end
  from (select case
                 when d->>'source' = 'shortstay'
                   or taaza_d(d->>'checkOut') is null
                   or taaza_d(d->>'checkOut') <= taaza_res_lo(d)
                 then taaza_res_lo(d) + 1
                 else taaza_d(d->>'checkOut')
               end as planned) p
$$;

-- ---------- 1. double-booking guard ----------
create or replace function taaza_res_guard() returns trigger
language plpgsql as $$
declare
  room  int;
  today date := taaza_today();
  lo    date;
  hi    date;
  c     record;
begin
  if not taaza_res_active(new.data) then return new; end if;

  -- Edits that don't touch room, dates, type or checkout status (notes,
  -- payments, bill edits…) never need re-checking.
  if tg_op = 'UPDATE' and taaza_res_active(old.data)
     and (old.data->>'roomNumber') is not distinct from (new.data->>'roomNumber')
     and (old.data->>'checkIn')    is not distinct from (new.data->>'checkIn')
     and (old.data->>'checkOut')   is not distinct from (new.data->>'checkOut')
     and (old.data->>'source')     is not distinct from (new.data->>'source') then
    return new;
  end if;

  room := (new.data->>'roomNumber')::int;
  lo   := taaza_res_lo(new.data);
  hi   := taaza_res_hi(new.data, today);
  if lo is null then
    raise exception 'ROOM_CONFLICT: A check-in date is required to put a guest in Room %.', room
      using errcode = 'P0001';
  end if;

  -- One booking per room at a time: a second writer for the same room
  -- waits here until the first commits, then sees its row below.
  perform pg_advisory_xact_lock(hashtext('taaza_room_' || room));

  select x.id, x.data into c
    from taaza_reservations x
   where x.id <> new.id
     and taaza_res_active(x.data)
     and (x.data->>'roomNumber')::int = room
     and taaza_res_lo(x.data) < hi
     and taaza_res_hi(x.data, today) > lo
   limit 1;

  if found then
    raise exception 'ROOM_CONFLICT: Room % is already % % (%) from % to %. Check them out or pick another room.',
      room,
      case when taaza_res_lo(c.data) <= today then 'occupied by' else 'booked for' end,
      coalesce(c.data->>'fullName', 'another guest'), c.id,
      c.data->>'checkIn', coalesce(nullif(c.data->>'checkOut',''), c.data->>'checkIn')
      using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists taaza_res_guard on taaza_reservations;
create trigger taaza_res_guard
  before insert or update on taaza_reservations
  for each row execute function taaza_res_guard();

-- ---------- 2. partial update ----------
create or replace function taaza_patch_reservation(p_id text, p_patch jsonb)
returns jsonb language plpgsql as $$
declare v jsonb;
begin
  update taaza_reservations
     set data = data || p_patch, updated_at = now()
   where id = p_id
  returning data into v;
  if v is null then
    raise exception 'NOT_FOUND: Reservation % no longer exists.', p_id using errcode = 'P0002';
  end if;
  return v;
end $$;
grant execute on function taaza_patch_reservation(text, jsonb) to anon, authenticated;

-- ---------- 3. link room orders to the stay ----------
-- The stay in room `rn` at moment `at` (ISO timestamp): checked in on or
-- before that day, room assigned before it, not checked out before it.
create or replace function taaza_stay_at(rn text, at text) returns text
language sql stable as $$
  select r.id
    from taaza_reservations r
   where (r.data->>'roomNumber') = rn
     and coalesce(r.data->>'status','') <> 'Cancelled'
     and taaza_d(r.data->>'checkIn') <= (at::timestamptz at time zone 'Asia/Kathmandu')::date
     and (coalesce(r.data->>'roomAssignedAt','') = '' or r.data->>'roomAssignedAt' <= at)
     and (case when coalesce(r.data->>'checkedOut','false') = 'true'
               then coalesce(r.data->>'checkedOutAt','') <> '' and r.data->>'checkedOutAt' >= at
               else true end)
   order by coalesce(r.data->>'roomAssignedAt', r.data->>'createdAt') desc nulls last
   limit 1
$$;

create or replace function taaza_qr_link() returns trigger
language plpgsql as $$
declare rn text; at text; rid text;
begin
  if coalesce(new.data->>'reservationId','') <> '' then return new; end if;
  rn := new.data->>'roomNum';
  if rn is null or rn !~ '^\d+$' then return new; end if;
  if coalesce(new.data->>'type','') <> 'room' and coalesce(new.data->>'tableNum','') <> '' then return new; end if;
  at := coalesce(nullif(new.data->>'orderedAt',''), to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  begin
    rid := taaza_stay_at(rn, at);
  exception when others then rid := null;   -- a bad timestamp must never block an order
  end;
  if rid is not null then new.data := new.data || jsonb_build_object('reservationId', rid); end if;
  return new;
end $$;

drop trigger if exists taaza_qr_link on taaza_qr_orders;
create trigger taaza_qr_link
  before insert or update on taaza_qr_orders
  for each row execute function taaza_qr_link();

-- One-time backfill: link existing room orders (the trigger fills it in).
update taaza_qr_orders
   set data = data
 where coalesce(data->>'reservationId','') = ''
   and coalesce(data->>'roomNum','') ~ '^\d+$'
   and (data->>'type' = 'room' or coalesce(data->>'tableNum','') = '');

-- ---------- check ----------
-- Should list nothing: rooms with two active stays on overlapping dates.
select a.id, b.id as clashes_with, a.data->>'roomNumber' as room
  from taaza_reservations a
  join taaza_reservations b
    on a.id < b.id
   and taaza_res_active(a.data) and taaza_res_active(b.data)
   and a.data->>'roomNumber' = b.data->>'roomNumber'
   and taaza_res_lo(a.data) < taaza_res_hi(b.data, taaza_today())
   and taaza_res_hi(a.data, taaza_today()) > taaza_res_lo(b.data);
