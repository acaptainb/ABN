-- AI inbox and billing: rule L1 (lumper money not recovered) and automatic release of a POD hold.
set client_min_messages = warning;

alter function app.seed_org(bigint) rename to seed_org_0024;
create function app.seed_org(p_org bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform app.seed_org_0024(p_org);
  insert into alert_rule_settings (org_id, rule_code, name, description, severity, params) values
    (p_org, 'L1', 'Lumper money not recovered', 'Lumper paid but the receipt is missing, or it was never put on an invoice, a day after delivery', 'high', '{"hours": 24}')
  on conflict do nothing;
end $$;
select app.seed_org(id) from orgs;

-- A person approves a signed POD in the AI inbox → the load's POD is verified, which also ends "Hold: Missing POD" on the
-- next settlement. Not when the paper mentions a shortage or damage, or when no signature was seen: then a person decides on the load.
create or replace function app.pod_approved() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' and new.result_load_id is not null and new.doc_kind in ('pod','bol')
     and new.extracted #>> '{pod,signed}' = 'true' and coalesce(btrim(new.extracted #>> '{pod,problems}'), '') = '' then
    update loads set pod_verified = true where id = new.result_load_id and org_id = new.org_id and not pod_verified;
    if found then
      insert into load_events (org_id, load_id, kind, body, source, user_id)
      values (new.org_id, new.result_load_id, 'note', 'Signed POD approved in the AI inbox: POD verified, driver pay released', 'system', app.uid());
    end if;
  end if;
  return null;
end $$;
create trigger ai_inbox_pod after update of status on ai_inbox for each row execute function app.pod_approved();

revoke execute on all functions in schema app from public;
revoke execute on function app.seed_org(bigint), app.seed_org_0024(bigint) from abn_app;
