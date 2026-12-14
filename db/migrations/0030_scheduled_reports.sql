-- Scheduled reports, written by the background worker and kept (ingest/reports.py):
--   ops_daily   every morning: loads today, late, missing PODs, trucks without a load        (dispatch.view, no money)
--   week_money  every Monday: last week's revenue, driver pay, fuel and unpaid invoices       (reports.view, finance.view)
--   month_close from the 1st: what still has to be done before closing last month             (finance.view)
--   ifta        after each quarter: miles and gallons by state, and what's missing            (reports.view, finance.view)
-- The worker saves through app.save_report, which also notifies everyone allowed to read that report.
-- settings: reports_hour (local hour, default 7) · report_off:<kind> = true turns one off for the company.
create table scheduled_reports (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs default app.org_id(),
  kind         text not null check (kind in ('ops_daily','week_money','month_close','ifta')),
  period_start date not null,
  period_end   date not null check (period_end >= period_start),
  title        text not null,
  summary      text not null,
  content      jsonb not null,           -- {"sections":[{"title","note","head":[…],"rows":[[…]],"links":[…]}]}
  created_at   timestamptz not null default now(),
  unique (org_id, kind, period_start)
);
alter table scheduled_reports enable row level security;
alter table scheduled_reports force row level security;

create or replace function app.report_perms(p_kind text) returns text[] language sql immutable as $$
  select case p_kind when 'ops_daily' then '{dispatch.view}' when 'month_close' then '{finance.view}' when 'week_money' then '{reports.view,finance.view}'
                     when 'ifta' then '{reports.view,finance.view}' else '{}' end::text[]
$$;
create policy scheduled_reports_read on scheduled_reports for select using (org_id = (select app.org_id()) and app.can(variadic app.report_perms(kind)));
grant select on scheduled_reports to abn_app;

-- → the new report's id, or null when this period already has one.
create or replace function app.save_report(p_kind text, p_start date, p_end date, p_title text, p_summary text, p_content jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_org bigint := app.org_id(); v_id bigint;
begin
  if v_org is null or current_setting('app.worker', true) is distinct from '1' then raise exception 'Only the background worker saves reports'; end if;
  insert into scheduled_reports (org_id, kind, period_start, period_end, title, summary, content)
  values (v_org, p_kind, p_start, p_end, p_title, p_summary, p_content) on conflict (org_id, kind, period_start) do nothing returning id into v_id;
  if v_id is not null then
    perform app.notify(v_org, app.report_perms(p_kind), 'report', p_title, p_summary, '/api/insights/report?id=' || v_id, 'info', 'report:' || v_id);
  end if;
  return v_id;
end $$;

revoke execute on all functions in schema app from public;
grant execute on function app.report_perms(text), app.save_report(text, date, date, text, text, jsonb) to abn_app;
