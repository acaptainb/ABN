-- What a DOT audit asks for first: each driver's and truck's file, and what is missing from it.
--   select * from dot_file            one row per active driver/truck and requirement: status missing | expired | due_soon | no_copy | ok
--   select * from dot_file_summary    one row per driver/truck with the counts
-- It reads Documents (doc_type, issued_on, expires_on) and the dates on people and trucks. New document types it looks for:
--   driver: application, mvr, road_test, annual_review, clearinghouse, drug_test · truck: lease (the rest exist already)
-- A starting list, not legal advice: the company can turn items off or change the interval in compliance_settings.
create table compliance_settings (
  org_id  bigint not null references orgs default app.org_id(),
  key     text not null,
  active  boolean not null default true,
  months  int check (months between 1 and 60),
  updated_at timestamptz, updated_by bigint, created_at timestamptz, created_by bigint,
  primary key (org_id, key)
);
select app.secure('compliance_settings', '{drivers.view,fleet.view}', '{settings.edit,settings.manage}');
grant select, insert, update, delete on compliance_settings to abn_app;
create trigger compliance_settings_touch before insert or update on compliance_settings for each row execute function app.touch();

-- months: good for that long after the document's date. first_after: not due until that many months after hiring.
create or replace function app.dot_requirements() returns table (subject text, key text, label text, doc_types text[], months int, first_after int, rule text) language sql immutable as $$
  values ('driver', 'application',   'Employment application',                        '{application}'::text[],       null::int, null::int, '49 CFR 391.51(b)(1)'),
         ('driver', 'mvr',           'Driving record (MVR), every year',              '{mvr}',                       12,   null, '49 CFR 391.51(b)(2), (b)(4)'),
         ('driver', 'road_test',     'Road test certificate, or a copy of the CDL',   '{road_test,license}',         null, null, '49 CFR 391.51(b)(3)'),
         ('driver', 'annual_review', 'Yearly review of the driving record',           '{annual_review}',             12,   12,   '49 CFR 391.51(b)(5)'),
         ('driver', 'medical_card',  'Medical card',                                  '{medical_card}',              null, null, '49 CFR 391.51(b)(6)'),
         ('driver', 'license',       'CDL',                                           '{license}',                   null, null, '49 CFR 383.23'),
         ('driver', 'clearinghouse', 'Drug & Alcohol Clearinghouse query, every year','{clearinghouse}',             12,   null, '49 CFR 382.701'),
         ('driver', 'drug_test',     'Drug test before the first trip',               '{drug_test}',                 null, null, '49 CFR 382.301'),
         ('truck',  'registration',  'Registration',                                  '{registration}',              null, null, 'State registration'),
         ('truck',  'insurance',     'Insurance',                                     '{insurance}',                 null, null, '49 CFR 387.7'),
         ('truck',  'inspection',    'Inspection within 12 months',                   '{inspection}',                12,   null, '49 CFR 396.17'),
         ('truck',  'lease',         'Lease with the owner-operator',                 '{lease}',                     null, null, '49 CFR 376.12')
$$;

create view dot_file with (security_invoker = true) as
with subjects as (
  select 'driver' subject, p.id, p.full_name label, p.entity_id, p.hire_date since, jsonb_build_object('license', p.license_expires, 'medical_card', p.medical_card_expires) dates
    from people p where p.active and p.status <> 'inactive' and (p.role = 'driver' or p.license_number is not null or p.license_expires is not null)
  union all
  select case when t.ownership = 'owner_op' then 'truck_owner_op' else 'truck' end, t.id, t.unit_no, t.entity_id, t.in_service_date,
         jsonb_build_object('registration', t.registration_expires, 'insurance', t.insurance_expires, 'inspection', t.inspection_expires)
    from trucks t where t.active
), need as (
  select s.*, r.key, r.label requirement, r.doc_types, coalesce(c.months, r.months) months, r.first_after, r.rule
    from subjects s join app.dot_requirements() r on r.subject = split_part(s.subject, '_', 1) and (r.key <> 'lease' or s.subject = 'truck_owner_op')
    left join compliance_settings c on c.key = r.key
   where coalesce(c.active, true)
), found as (
  select n.*, d.id document_id, (n.dates ->> n.key)::date on_record,
         coalesce(d.expires_on, (coalesce(d.issued_on, d.created_at::date) + make_interval(months => n.months))::date) paper_until
    from need n
    left join lateral (select d.id, d.expires_on, d.issued_on, d.created_at from documents d
                        where not d.archived and d.doc_type = any(n.doc_types) and case when n.subject = 'driver' then d.person_id else d.truck_id end = n.id
                        order by d.expires_on desc nulls last, coalesce(d.issued_on, d.created_at::date) desc, d.id desc limit 1) d on true
), dated as (
  select f.*, greatest(f.on_record, f.paper_until) valid_until,          -- the date typed on the record or the paper, whichever is newer
         (f.since + make_interval(months => f.first_after))::date first_due
    from found f
)
select split_part(subject, '_', 1) subject, id subject_id, label, entity_id, key, requirement, rule, document_id, valid_until,
       case when document_id is null and valid_until is null then case when first_due > current_date then 'ok' else 'missing' end
            when valid_until < current_date then 'expired'
            when valid_until < current_date + 30 then 'due_soon'
            when document_id is null then 'no_copy'                      -- the date is fine, but there is no paper to show
            else 'ok' end status
  from dated;

create view dot_file_summary with (security_invoker = true) as
select subject, subject_id, label, entity_id, count(*)::int items, count(*) filter (where status = 'ok')::int ok, count(*) filter (where status = 'missing')::int missing,
       count(*) filter (where status = 'expired')::int expired, count(*) filter (where status = 'due_soon')::int due_soon, count(*) filter (where status = 'no_copy')::int no_copy,
       min(valid_until) filter (where valid_until >= current_date) next_date
  from dot_file group by 1, 2, 3, 4;
revoke execute on all functions in schema app from public;
grant execute on function app.dot_requirements() to abn_app, abn_ai;
grant select on dot_file, dot_file_summary to abn_app, abn_ai;
grant select on compliance_settings to abn_ai;
