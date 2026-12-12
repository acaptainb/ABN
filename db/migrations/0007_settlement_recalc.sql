-- Recompute a settlement's totals from its lines (after confirm/waive/add on the review screen)
create or replace function app.recalc_settlement(p_id bigint) returns void
language plpgsql as $$
declare s settlements; ded bigint; add_ bigint;
begin
  select * into s from settlements where id = p_id;
  if s.status not in ('draft', 'reviewed') then raise exception 'Only draft or reviewed settlements can change'; end if;
  select coalesce(sum(amount_cents) filter (where type = 'deduction' and coalesce(confirm_state, 'confirmed') <> 'waived'), 0),
         coalesce(sum(amount_cents) filter (where type = 'addition'), 0)
    into ded, add_ from settlement_lines where settlement_id = p_id;
  update settlements
     set deductions_cents = ded, additions_cents = add_,
         net_cents = case when team_split then round((pay_cents + add_ - ded) / 2.0) else pay_cents + add_ - ded end,
         status = 'draft'   -- any change sends it back for review
   where id = p_id;
end $$;
grant execute on all functions in schema app to abn_app;
