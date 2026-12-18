-- =====================================================================
-- Restro: real-time ordering schema
-- Run in Supabase: SQL Editor -> paste -> Run   (or `supabase db push`)
-- =====================================================================

-- ---------- Menu (public read-only) ----------
create table if not exists public.menu_items (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (char_length(name) between 1 and 100),
  description  text,
  category     text not null,
  price        numeric(10,2) not null check (price > 0),
  is_available boolean not null default true,
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now()
);

-- ---------- Staff allowlist ----------
-- Only users listed here can see or update orders.
create table if not exists public.staff (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function public.is_staff()
returns boolean
language sql stable security definer
set search_path = public
as $$ select exists (select 1 from public.staff where user_id = auth.uid()) $$;

-- ---------- Orders ----------
create table if not exists public.orders (
  id              uuid primary key default gen_random_uuid(),
  order_code      text not null unique,
  idempotency_key uuid not null unique,
  customer_name   text not null,
  customer_phone  text not null,
  table_number    text,
  instructions    text,
  items           jsonb not null,          -- snapshot: [{id,name,unit_price,qty,line_total}]
  total           numeric(10,2) not null,
  status          text not null default 'new' check (status in ('new','preparing','ready')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  expires_at      timestamptz not null default (now() + interval '24 hours')
);
create index if not exists orders_expires_at_idx on public.orders (expires_at);
create index if not exists orders_phone_created_idx on public.orders (customer_phone, created_at);

-- Timestamps are ALWAYS set by the database clock (UTC), never by the client.
create or replace function public.orders_before_insert()
returns trigger language plpgsql as $$
begin
  new.created_at := now();
  new.updated_at := now();
  new.expires_at := new.created_at + interval '24 hours';
  new.status     := 'new';
  return new;
end $$;

create or replace function public.orders_before_update()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists orders_bi on public.orders;
create trigger orders_bi before insert on public.orders
  for each row execute function public.orders_before_insert();

drop trigger if exists orders_bu on public.orders;
create trigger orders_bu before update on public.orders
  for each row execute function public.orders_before_update();

-- ---------- Row Level Security ----------
alter table public.menu_items enable row level security;
alter table public.staff      enable row level security;
alter table public.orders     enable row level security;

drop policy if exists "menu is public"        on public.menu_items;
drop policy if exists "staff read own row"    on public.staff;
drop policy if exists "staff read live orders"   on public.orders;
drop policy if exists "staff update live orders" on public.orders;

create policy "menu is public" on public.menu_items
  for select to anon, authenticated using (true);

create policy "staff read own row" on public.staff
  for select to authenticated using (user_id = auth.uid());

-- Expired orders are invisible even if the cleanup job has not run yet.
create policy "staff read live orders" on public.orders
  for select to authenticated
  using ((select public.is_staff()) and expires_at > now());

create policy "staff update live orders" on public.orders
  for update to authenticated
  using ((select public.is_staff()) and expires_at > now())
  with check ((select public.is_staff()));

-- ---------- Table privileges (defence in depth on top of RLS) ----------
revoke all on public.orders, public.staff, public.menu_items from anon, authenticated;
grant select on public.menu_items to anon, authenticated;
grant select on public.staff      to authenticated;
grant select on public.orders     to authenticated;
grant update (status) on public.orders to authenticated;   -- staff can change ONLY the status

-- ---------- Server clock (so the dashboard timers ignore device clock skew) ----------
create or replace function public.server_time()
returns timestamptz language sql stable as $$ select now() $$;
revoke execute on function public.server_time() from public;
grant execute on function public.server_time() to authenticated;

-- ---------- Order receipt helper ----------
create or replace function public._order_receipt(o public.orders)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'order_code', o.order_code, 'total', o.total,
    'created_at', o.created_at, 'items', o.items, 'status', o.status)
$$;
revoke execute on function public._order_receipt(public.orders) from public;

-- ---------- place_order: the ONLY way customers create orders ----------
-- Validates everything on the server, takes prices from menu_items (client
-- prices are ignored), and is idempotent on p_idempotency_key.
create or replace function public.place_order(
  p_idempotency_key uuid,
  p_customer_name   text,
  p_customer_phone  text,
  p_table_number    text,
  p_instructions    text,
  p_items           jsonb
) returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_name   text := btrim(coalesce(p_customer_name, ''));
  v_phone  text := btrim(coalesce(p_customer_phone, ''));
  v_table  text := nullif(btrim(coalesce(p_table_number, '')), '');
  v_notes  text := nullif(btrim(coalesce(p_instructions, '')), '');
  v_order  public.orders;
  v_lines  jsonb;
  v_total  numeric(10,2);
  v_requested int;
  v_matched   int;
  v_code   text;
begin
  if p_idempotency_key is null then raise exception 'invalid_request'; end if;

  -- Duplicate submission (double tap / retry after lost response): return the original.
  select * into v_order from public.orders where idempotency_key = p_idempotency_key;
  if found then return public._order_receipt(v_order); end if;

  if char_length(v_name) < 2 or char_length(v_name) > 80 then raise exception 'invalid_name'; end if;
  if v_phone !~ '^\+?[0-9][0-9 -]{5,18}[0-9]$'           then raise exception 'invalid_phone'; end if;
  if v_table is not null and char_length(v_table) > 10    then raise exception 'invalid_table'; end if;
  if v_notes is not null and char_length(v_notes) > 500   then raise exception 'invalid_instructions'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) not between 1 and 30  then raise exception 'invalid_items'; end if;

  -- Basic abuse brake: max 5 orders per phone number per 10 minutes.
  if (select count(*) from public.orders
       where customer_phone = v_phone and created_at > now() - interval '10 minutes') >= 5 then
    raise exception 'rate_limited';
  end if;

  begin
    if exists (select 1 from jsonb_array_elements(p_items) e
               where not coalesce(((e->>'qty')::int between 1 and 20), false)) then
      raise exception 'invalid_items';
    end if;

    with req as (
      select (e->>'id')::uuid as id, sum((e->>'qty')::int) as qty
      from jsonb_array_elements(p_items) e
      group by 1
    )
    select count(*), count(m.id),
           jsonb_agg(jsonb_build_object(
             'id', m.id, 'name', m.name, 'unit_price', m.price,
             'qty', r.qty, 'line_total', m.price * r.qty)
             order by m.sort_order, m.name) filter (where m.id is not null),
           sum(m.price * r.qty) filter (where m.id is not null)
      into v_requested, v_matched, v_lines, v_total
      from req r
      left join public.menu_items m on m.id = r.id and m.is_available;
  exception when invalid_text_representation or numeric_value_out_of_range then
    raise exception 'invalid_items';
  end;

  if v_matched is distinct from v_requested or v_lines is null then
    raise exception 'invalid_items';   -- unknown or unavailable dish
  end if;

  loop
    v_code := 'RO-' || (select string_agg(
        substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 1 + floor(random() * 31)::int, 1), '')
      from generate_series(1, 6));
    exit when not exists (select 1 from public.orders where order_code = v_code);
  end loop;

  insert into public.orders
    (order_code, idempotency_key, customer_name, customer_phone,
     table_number, instructions, items, total)
  values
    (v_code, p_idempotency_key, v_name, v_phone, v_table, v_notes, v_lines, v_total)
  on conflict (idempotency_key) do nothing
  returning * into v_order;

  if v_order.id is null then   -- lost a race with a parallel identical request
    select * into v_order from public.orders where idempotency_key = p_idempotency_key;
  end if;

  return public._order_receipt(v_order);
end $$;

revoke execute on function public.place_order(uuid,text,text,text,text,jsonb) from public;
grant  execute on function public.place_order(uuid,text,text,text,text,jsonb) to anon, authenticated;

-- ---------- Realtime ----------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'orders') then
    alter publication supabase_realtime add table public.orders;
  end if;
end $$;
