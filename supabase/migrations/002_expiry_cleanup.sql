-- =====================================================================
-- Automatic deletion: every order is physically deleted from the
-- database 24 hours after its (server-generated) creation time.
-- Requires the pg_cron extension (Supabase: Database -> Extensions -> pg_cron).
-- =====================================================================
create extension if not exists pg_cron;

create or replace function public.delete_expired_orders()
returns integer
language plpgsql security definer
set search_path = public
as $$
declare n integer;
begin
  delete from public.orders where expires_at <= now();
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function public.delete_expired_orders() from public, anon, authenticated;

-- Re-runnable: drop any previous schedule, then create it (every minute).
do $$
begin
  if exists (select 1 from cron.job where jobname = 'restro-delete-expired-orders') then
    perform cron.unschedule('restro-delete-expired-orders');
  end if;
  perform cron.schedule('restro-delete-expired-orders', '* * * * *',
                        'select public.delete_expired_orders()');
end $$;
