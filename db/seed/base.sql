-- Reference data only (roles, pay tiers, categories, rules, alert settings) for every company.
-- No sample trucks, people or money ship with ABN. Defaults live in app.seed_org() (migration 0008).
select app.seed_org(id) from orgs;
