-- Pay per person, paying company and calendar year, for 1099s: what was actually paid in the year (paid_at), not the weeks it was for.
-- Each company files its own. pay + additions − deductions = net. Which of these belongs on the form (owner-operators: before or after
-- deductions; reimbursements) is for the accountant to decide, so all of them are shown. A 50/50 owner team: each partner's half.
create view contractor_year with (security_invoker = true) as
select extract(year from s.paid_at)::int as year, s.entity_id, e.name company, s.person_id, p.full_name, p.role, p.employment_type, p.address, count(*)::int settlements,
       sum(x.pay)::bigint pay_cents, sum(x.additions)::bigint additions_cents, sum(x.pay + x.additions - s.net_cents)::bigint deductions_cents, sum(s.net_cents)::bigint net_cents,
       min(s.paid_at)::date first_paid, max(s.paid_at)::date last_paid
  from settlements s
  join people p on p.id = s.person_id join entities e on e.id = s.entity_id
  cross join lateral (select case when s.team_split then round(s.pay_cents / 2.0) else s.pay_cents end pay, case when s.team_split then round(s.additions_cents / 2.0) else s.additions_cents end additions) x
 where s.status = 'paid' and s.paid_at is not null
 group by 1, 2, 3, 4, 5, 6, 7, 8;
grant select on contractor_year to abn_app, abn_ai;
