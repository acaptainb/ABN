-- Truck suggestions: an expired CDL, medical card, registration, insurance or inspection is now a blocker there too (it can't be assigned,
-- see 0040), so such a truck is no longer listed first. A paper that runs out during the trip stays a warning.
do $$
declare src text := pg_get_functiondef('app.suggest_trucks(bigint)'::regprocedure); s text := src;
begin
  s := replace(s, 'and l.pu_date between a.start_date and coalesce(a.end_date, ''infinity'')))
           ], null) blockers', 'and l.pu_date between a.start_date and coalesce(a.end_date, ''infinity'')))
           ], null) || array(select jsonb_array_elements_text(app.assignment_check(t.id, null, l.pu_date, l.del_date, l.id) -> ''blockers'')) blockers');
  if s = src then raise exception 'suggest_trucks() is not what this migration expects (blockers)'; end if;
  src := s;
  s := replace(s, 'p.license_expires <= coalesce(l.del_date, l.pu_date)', 'p.license_expires >= l.pu_date and p.license_expires <= coalesce(l.del_date, l.pu_date)');
  s := replace(s, 'p.medical_card_expires <= coalesce(l.del_date, l.pu_date)', 'p.medical_card_expires >= l.pu_date and p.medical_card_expires <= coalesce(l.del_date, l.pu_date)');
  s := replace(s, 'when t.registration_expires <= coalesce(l.del_date, l.pu_date)', 'when t.registration_expires >= l.pu_date and t.registration_expires <= coalesce(l.del_date, l.pu_date)');
  s := replace(s, 'when t.insurance_expires <= coalesce(l.del_date, l.pu_date)', 'when t.insurance_expires >= l.pu_date and t.insurance_expires <= coalesce(l.del_date, l.pu_date)');
  if length(s) - length(src) < 100 then raise exception 'suggest_trucks() is not what this migration expects (warnings)'; end if;
  execute s;
end $$;
