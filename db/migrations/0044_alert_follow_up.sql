-- What happens after an alert.
--   recoveries        money that really came back because of an alert or insight. With a bank deposit or a ledger entry behind it, it is `proven`.
--   alert_exceptions  "this is fine": a rule stops raising alerts for one truck, person or wording, always with a reason, optionally until a date
--   escalation        high alerts nobody has written on after a day: one reminder a day (app.run_alert_reminders, worker)
create table recoveries (
  id            bigint generated always as identity primary key,
  org_id        bigint not null references orgs default app.org_id(),
  alert_id      bigint references alerts,
  insight_id    bigint references insights,
  kind          text not null check (kind in ('refund','deducted','cancelled','other')),   -- paid back · taken from pay · payment stopped in time · other
  amount_cents  bigint not null check (amount_cents > 0),
  recovered_on  date not null default current_date check (recovered_on <= current_date + 1),
  bank_tx_id    bigint references bank_tx,
  ledger_id     bigint references person_ledger,
  note          text not null check (length(trim(note)) > 0),
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  check (num_nonnulls(alert_id, insight_id) = 1)
);
create unique index recoveries_bank_once on recoveries (bank_tx_id) where bank_tx_id is not null;       -- one deposit can't be counted for two alerts
create unique index recoveries_ledger_once on recoveries (ledger_id) where ledger_id is not null;
create index recoveries_alert on recoveries (alert_id);
select app.secure('recoveries', '{alerts.view}', '{alerts.approve}');
grant select, insert, update, delete on recoveries to abn_app;
grant select on recoveries to abn_ai;
create trigger recoveries_touch before insert or update on recoveries for each row execute function app.touch();
create trigger recoveries_audit after insert or update or delete on recoveries for each row execute function app.audit();
create trigger recoveries_same_org before insert or update on recoveries for each row
  execute function app.check_org_refs('alert_id:alerts', 'insight_id:insights', 'bank_tx_id:bank_tx', 'ledger_id:person_ledger');

create or replace function app.check_recovery() returns trigger
language plpgsql security definer set search_path = public as $$
declare v bigint;
begin
  if new.bank_tx_id is not null then
    select amount_cents into v from bank_tx where id = new.bank_tx_id;
    if v <= 0 then raise exception 'That bank line is money going out, not coming back'; end if;
    if new.amount_cents > v then raise exception 'The deposit is only %', to_char(v / 100.0, 'FM$999,999,990.00'); end if;
  end if;
  if new.ledger_id is not null then
    select amount_cents into v from person_ledger where id = new.ledger_id;
    if v <= 0 then raise exception 'That ledger entry isn''t something the person owes'; end if;
    if new.amount_cents > v then raise exception 'The ledger entry is only %', to_char(v / 100.0, 'FM$999,999,990.00'); end if;
  end if;
  return new;
end $$;
create trigger recoveries_check before insert or update on recoveries for each row execute function app.check_recovery();

create view savings_by_month with (security_invoker = true) as
select app.month_of(r.recovered_on) as month, coalesce(a.rule_code, i.kind) source, count(*)::int cases, sum(r.amount_cents)::bigint amount_cents,
       coalesce(sum(r.amount_cents) filter (where r.bank_tx_id is not null or r.ledger_id is not null), 0)::bigint proven_cents
  from recoveries r left join alerts a on a.id = r.alert_id left join insights i on i.id = r.insight_id group by 1, 2;
grant select on savings_by_month to abn_app, abn_ai;

create table alert_exceptions (
  id            bigint generated always as identity primary key,
  org_id        bigint not null references orgs default app.org_id(),
  rule_code     text not null,
  truck_id      bigint references trucks,
  person_id     bigint references people,
  text_contains text check (length(trim(text_contains)) >= 4),      -- found in the alert's title or evidence, e.g. a payee or card
  max_cents     bigint check (max_cents > 0),                       -- still alert above this amount
  until         date,
  reason        text not null check (length(trim(reason)) >= 5),
  active        boolean not null default true,
  created_at timestamptz, created_by bigint, updated_at timestamptz, updated_by bigint,
  foreign key (org_id, rule_code) references alert_rule_settings (org_id, rule_code),
  check (num_nonnulls(truck_id, person_id, text_contains) >= 1)     -- never a whole rule: turn the rule off for that
);
select app.secure('alert_exceptions', '{alerts.view}', '{alerts.approve}');
grant select, insert, update, delete on alert_exceptions to abn_app;
create trigger alert_exceptions_touch before insert or update on alert_exceptions for each row execute function app.touch();
create trigger alert_exceptions_audit after insert or update or delete on alert_exceptions for each row execute function app.audit();
create trigger alert_exceptions_same_org before insert or update on alert_exceptions for each row execute function app.check_org_refs('truck_id:trucks', 'person_id:people');

create or replace function app.run_alert_reminders() returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select a.org_id, count(*) c, coalesce(sum(abs(a.amount_cents)), 0) cents, min(a.created_at) oldest,
                  (array_agg(a.title order by abs(coalesce(a.amount_cents, 0)) desc))[1] worst
             from alerts a where a.status = 'open' and a.severity = 'high' and a.created_at < now() - interval '24 hours'
              and not exists (select 1 from alert_notes x where x.alert_id = a.id) group by a.org_id loop
    -- once a day, in the morning or later, under one key per day so Telegram and email send it as new
    continue when extract(hour from now() at time zone coalesce((select s.value #>> '{}' from settings s where s.org_id = r.org_id and s.key = 'timezone'), 'America/Chicago')) < 8;
    n := n + app.notify(r.org_id, '{alerts.approve}', 'alerts', format('%s serious alert%s nobody has looked at', r.c, case when r.c = 1 then '' else 's' end),
      format('Biggest: %s. %sWaiting since %s.', r.worst, case when r.cents > 0 then 'Together ' || to_char(r.cents / 100.0, 'FM$999,999,990') || '. ' else '' end, to_char(r.oldest at time zone 'America/Chicago', 'Mon DD')),
      '/alerts', 'high', 'alertwait:' || (now() at time zone 'America/Chicago')::date);
  end loop;
  return n;
end $$;
revoke execute on all functions in schema app from public;
grant execute on function app.run_alert_reminders() to abn_app;
