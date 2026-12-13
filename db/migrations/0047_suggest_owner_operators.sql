-- Truck suggestions left the driver empty when the person on the truck is an owner-operator, so "Assign" put the truck on the load without
-- a driver. Now: the company driver on the truck first, otherwise whoever is assigned to it. Pay doesn't change (it follows the truck assignment).
do $$
declare src text := pg_get_functiondef('app.suggest_trucks(bigint)'::regprocedure); s text;
begin
  s := replace(src, 'where a.truck_id = t.id and p.role = ''driver'' and l.pu_date between a.start_date and coalesce(a.end_date, ''infinity'') order by a.seat limit 1) pid',
                    'where a.truck_id = t.id and l.pu_date between a.start_date and coalesce(a.end_date, ''infinity'') order by p.role <> ''driver'', a.seat limit 1) pid');
  if s = src then raise exception 'suggest_trucks() is not what this migration expects (driver)'; end if;
  execute s;
end $$;
revoke execute on all functions in schema app from public;
grant execute on function app.suggest_trucks(bigint) to abn_app;
