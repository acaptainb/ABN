-- Made-up Samsara demo rows for abn_samsara_demo.
-- Default (full 25-truck demo covering every state):
--   psql -U postgres -d abn_samsara_demo -f web/scripts/samsara-demo.sql
-- Other states:
--   psql -U postgres -d abn_samsara_demo -v scenario=none -f web/scripts/samsara-demo.sql
--   psql -U postgres -d abn_samsara_demo -v scenario=checking -f web/scripts/samsara-demo.sql
--   psql -U postgres -d abn_samsara_demo -v scenario=refused -f web/scripts/samsara-demo.sql

\if :{?scenario}
\else
  \set scenario full
\endif

\set ON_ERROR_STOP on
begin;

-- Ensure we run inside org 1 with owner context
select set_config('app.user_id', (select id::text from users where org_id = 1 order by id limit 1), true);

-- Clean existing Samsara demo rows (never touches existing ABN service_records unless copied from Samsara)
delete from external_maintenance where source = 'samsara';
delete from inspection_defects where source = 'samsara';
delete from truck_inspections where source = 'samsara';
delete from truck_faults where source = 'samsara';
delete from driver_clocks where source = 'samsara';
delete from gps_positions where source = 'samsara';
delete from samsara_accounts;

-- Ensure 25 active ABN trucks exist (units 101..125)
insert into trucks (unit_no, entity_id, ownership, vin, year, make, model, plate, plate_state, tank_capacity_gal, eld_device_id, in_service_date, active, odometer, odometer_at)
values
  ('119', 1, 'company',  'DEMO1190000881199', 2024, 'Freightliner', 'Cascadia', 'D19119', 'IL', 240, null,        '2024-01-15', true, 184200, current_date),
  ('120', 1, 'company',  'DEMO1200000881200', 2024, 'Volvo',        'VNL 860',  'D20120', 'IL', 240, null,        '2024-02-01', true, 192500, current_date),
  ('121', 2, 'owner_op', 'DEMO1210000881211', 2022, 'Kenworth',     'T680',     'D21121', 'TX', 220, null,        '2022-06-10', true, 412000, current_date),
  ('122', 2, 'owner_op', 'DEMO1220000881222', 2021, 'Peterbilt',    '579',      'D22122', 'TX', 220, 'panda-122', '2021-09-01', true, 505300, current_date),
  ('123', 1, 'company',  'DEMO1230000881233', 2023, 'Freightliner', 'Cascadia', 'D23123', 'IL', 240, 'panda-123', '2023-04-01', true, 298100, current_date),
  ('124', 2, 'owner_op', 'DEMO1240000881244', 2020, 'Volvo',        'VNL 760',  'D24124', 'IN', 220, null,        '2020-11-12', true, 618400, current_date),
  ('125', 1, 'company',  'DEMO1250000881255', 2023, 'International','LT625',    'D25125', 'IL', 200, 'panda-125', '2023-07-20', true, 276900, current_date)
on conflict (org_id, unit_no) do nothing;

-- Give existing demo trucks realistic odometers & ELD tags for the scenarios
update trucks set odometer = coalesce(odometer, 345420), odometer_at = coalesce(odometer_at, current_date) where unit_no = '101';
update trucks set odometer = coalesce(odometer, 418900), odometer_at = coalesce(odometer_at, current_date) where unit_no = '102';
update trucks set odometer = coalesce(odometer, 289000), odometer_at = coalesce(odometer_at, current_date) where unit_no = '104';
update trucks set odometer = coalesce(odometer, 312000), odometer_at = coalesce(odometer_at, current_date) where unit_no = '106';
update trucks set odometer = coalesce(odometer, 244000), odometer_at = coalesce(odometer_at, current_date) where unit_no = '108';
update trucks set eld_device_id = coalesce(eld_device_id, 'panda-118') where unit_no = '118';

-- Ensure demo shops exist for "Add to ABN" shop matching
insert into shops (name, city, state)
select v.name, v.city, v.state
  from (values ('Love''s Truck Care', 'Gary', 'IN'), ('TA Truck Service', 'Dallas', 'TX')) v(name, city, state)
 where not exists (select 1 from shops s where lower(s.name) = lower(v.name));

select (:'scenario' = 'checking') as is_checking \gset
select (:'scenario' = 'refused')  as is_refused  \gset
select (:'scenario' = 'full')     as is_full     \gset

\if :is_checking
  insert into samsara_accounts (label, api_token, active, status)
  values ('Samsara', 'samsara_api_demo_fake_token_checking_0001', true, 'new');
\endif

\if :is_refused
  insert into samsara_accounts (label, api_token, active, status, last_error)
  values ('Samsara', 'samsara_api_demo_fake_token_refused_0001', true, 'refused', '401 Unauthorized: API token is invalid or revoked.');
\endif

\if :is_full
  with acct as (
    insert into samsara_accounts (label, api_token, active, status, last_ok_at)
    values ('Samsara', 'samsara_api_demo_fake_token_not_real_0001', true, 'ok', now() - interval '2 minutes')
    returning id
  )
  insert into samsara_feeds (account_id, feed, status, last_run_at, last_ok_at, last_error, items)
  select acct.id, v.feed, v.status, now() - interval '2 minutes', v.last_ok_at, v.last_error, v.items
    from acct,
    (values
      ('vehicles',    'ok',        now() - interval '2 minutes',  null, 25),
      ('drivers',     'ok',        now() - interval '2 minutes',  null, 14),
      ('assignments', 'error',     now() - interval '15 minutes', 'Samsara returned 503 Service Unavailable; will retry.', 10),
      ('gps',         'ok',        now() - interval '1 minute',   null, 240),
      ('odometer',    'new',       null,                          null, 0),
      ('faults',      'ok',        now() - interval '2 minutes',  null, 6),
      ('dvirs',       'ok',        now() - interval '4 minutes',  null, 12),
      ('defects',     'ok',        now() - interval '4 minutes',  null, 4),
      ('schedules',   'ok',        now() - interval '5 minutes',  null, 6),
      ('work_orders', 'ok',        now() - interval '5 minutes',  null, 5),
      ('hos',         'no_access', null,                          '403 Forbidden', 0)
    ) v(feed, status, last_ok_at, last_error, items);

  -- 25 Samsara vehicles covering automatic VIN match, manual match, suggestions, two vehicles wanting one truck, unmatched, ignored, and long names
  with acct as (select id from samsara_accounts order by id desc limit 1)
  insert into samsara_vehicles (account_id, samsara_id, name, vin, plate, make, model, year, truck_id, match, match_reason, last_seen_at)
  select acct.id, v.sid, v.name, v.vin, v.plate, v.make, v.model, v.year,
         (select id from trucks where unit_no = v.unit_no),
         v.match, v.reason, now() - interval '2 minutes'
    from acct,
    (values
      ('sv-101', 'Unit 101', 'DEMO0622026593455', 'D16226', 'Freightliner', 'Cascadia', '2023', '101', 'confirmed', 'VIN'),
      ('sv-102', 'Unit 102', 'DEMO0750829545519', 'D23688', 'Kenworth',     'T680',     '2022', '102', 'confirmed', 'VIN'),
      ('sv-103', 'Unit 103', 'DEMO0328884645551', 'D68838', 'Volvo',        'VNL 860',  '2023', '103', 'confirmed', 'VIN'),
      ('sv-104', 'Unit 104', 'DEMO0965461807966', 'D41123', 'Freightliner', 'Cascadia', '2024', '104', 'confirmed', 'VIN'),
      ('sv-105', 'Unit 105', 'DEMO0787201343663', 'D50566', 'Peterbilt',    '579',      '2022', '105', 'confirmed', 'VIN'),
      ('sv-106', 'Unit 106', 'DEMO0603020470390', 'D36416', 'Freightliner', 'Cascadia', '2023', '106', 'confirmed', 'VIN'),
      ('sv-107', 'Unit 107', 'DEMO0647814614062', 'D23900', 'Volvo',        'VNL 760',  '2021', '107', 'confirmed', 'VIN'),
      ('sv-108', 'Unit 108', 'DEMO0431210330628', 'D13570', 'Kenworth',     'T680',     '2023', '108', 'confirmed', 'VIN'),
      ('sv-109', 'Unit 109', 'DEMO0675871558191', 'D03342', 'Freightliner', 'Cascadia', '2022', '109', 'confirmed', 'VIN'),
      ('sv-110', 'Unit 110', 'DEMO0290942593125', 'D62733', 'Peterbilt',    '579',      '2024', '110', 'confirmed', 'VIN'),
      ('sv-111', 'Unit 111', 'DEMO0184289567188', 'D46621', 'Freightliner', 'Cascadia', '2023', '111', 'confirmed', 'VIN'),
      ('sv-112', 'Freightliner Cascadia 126 High-Roof Sleeper Tractor Unit #112 — Midwest Dedicated Linehaul Division', 'DEMO0285496097165', 'D25381', 'Freightliner', 'Cascadia', '2024', '112', 'confirmed', 'VIN'),
      ('sv-119', 'Unit 119', 'DEMO1190000881199', 'D19119', 'Freightliner', 'Cascadia', '2024', '119', 'confirmed', 'VIN'),
      ('sv-120', 'Unit 120', 'DEMO1200000881200', 'D20120', 'Volvo',        'VNL 860',  '2024', '120', 'confirmed', 'VIN'),
      ('sv-113', 'Truck 113 (manual)', 'DEMO1130000771133', 'D13113', 'Freightliner', 'Cascadia', '2022', '113', 'confirmed', 'chosen by hand'),
      -- Suggestions
      ('sv-114', '114',      'DEMO1140000771144', 'D14114', 'Volvo',        'VNL 760',  '2023', '114', 'suggested', 'unit number'),
      ('sv-115', 'Unit-115', 'DEMO1150000771155', 'D15115', 'Kenworth',     'T680',     '2023', '115', 'suggested', 'plate'),
      -- Conflict: two Samsara vehicles wanting truck 116
      ('sv-116a', 'Unit 116 Primary',           'DEMO116A000771161', 'D16116', 'Freightliner', 'Cascadia', '2023', '116', 'suggested', 'unit number'),
      ('sv-116b', 'Unit 116 Old Loaner Tractor','DEMO116B000771162', 'D16999', 'Freightliner', 'Cascadia', '2019', '116', 'suggested', 'unit number'),
      -- Conflict: suggested for already-confirmed truck 102
      ('sv-102dup', '102 Spare Gateway',        'DEMO102DUP7710200', 'D23688', 'Kenworth',     'T680',     '2020', '102', 'suggested', 'plate'),
      -- Unmatched Samsara vehicles (no ABN truck)
      ('sv-901', 'Kenworth T680 Next Gen Rental Tractor — Temporary Peak Season Spare Unit Alpha-9', 'RENT9988776655443', 'RNT901', 'Kenworth', 'T680', '2025', null, 'none', null),
      ('sv-902', 'Yard Spotter 04',             'SPOT0000000044112', null,     'Ottawa',       'T2',       '2021', null, 'none', null),
      ('sv-903', 'Spare Tractor 99',            'SPAR9900000099001', 'SP9900', 'International','LT625',    '2022', null, 'none', null),
      -- Ignored Samsara vehicles
      ('sv-801', 'Sold Volvo VNL 2018 (Decommissioned)', 'SOLD1122334455667', 'OLD801', 'Volvo', 'VNL', '2018', null, 'ignored', null),
      ('sv-802', 'Trailer Shuttle 02',          'SHUT2233445566778', null,     'Capacity',     'TJ5000',   '2020', null, 'ignored', null)
    ) v(sid, name, vin, plate, make, model, year, unit_no, match, reason);

  -- Samsara drivers (name only)
  with acct as (select id from samsara_accounts order by id desc limit 1)
  insert into samsara_drivers (account_id, samsara_id, name, active, person_id, match, match_reason, last_seen_at)
  select acct.id, d.sid, d.name, d.active,
         (select id from people where full_name = d.person_name limit 1),
         d.match, d.reason, now() - interval '3 minutes'
    from acct,
    (values
      ('sd-1', 'Alex Hart (demo)',    true, 'Alex Hart (demo)',    'confirmed', 'name'),
      ('sd-2', 'Eric Bennett (demo)', true, 'Eric Bennett (demo)', 'confirmed', 'name'),
      ('sd-3', 'Mark Keller (demo)',  true, 'Mark Keller (demo)',  'confirmed', 'name'),
      ('sd-4', 'Omar Price (demo)',   true, 'Omar Price (demo)',   'confirmed', 'chosen by hand'),
      ('sd-5', 'Alex Doyle',          true, 'Alex Doyle (demo)',   'suggested', 'name'),
      ('sd-6', 'Marcus Grant',        true, 'Marcus Grant (demo)', 'suggested', 'name'),
      -- Two Samsara drivers wanting the same ABN person
      ('sd-7a', 'Ivan Hayes',         true, 'Ivan Hayes (demo)',   'suggested', 'name'),
      ('sd-7b', 'Ivan Hayes (Night)', true, 'Ivan Hayes (demo)',   'suggested', 'name'),
      -- Unmatched with a long name
      ('sd-8', 'Alexander Bartholomew-Montague III (Midwest Team Lead & Relief Driver)', true, null, 'none', null),
      ('sd-9', 'Samir Al-Mansoor',    true, null,                  'none',      null),
      -- Ignored
      ('sd-10','Former Trainee #4',   false, null,                 'ignored',   null)
    ) d(sid, name, active, person_name, match, reason);

  -- Engine faults (stop-lamp, warning, info, cleared)
  insert into truck_faults (truck_id, source, code, description, lamps, severity, occurrences, first_seen_at, last_seen_at, cleared_at)
  values
    ((select id from trucks where unit_no = '101'), 'samsara', 'SPN 3226 FMI 5', 'Aftertreatment SCR Outlet NOx Sensor — Stop Engine', array['stop','emissions'], 'stop', 4, now() - interval '3 hours', now() - interval '8 minutes', null),
    ((select id from trucks where unit_no = '104'), 'samsara', 'SPN 111 FMI 1',  'Engine Coolant Level Low — Critical Stop Lamp', array['stop'], 'stop', 2, now() - interval '45 minutes', now() - interval '3 minutes', null),
    ((select id from trucks where unit_no = '102'), 'samsara', 'SPN 4364 FMI 18','Aftertreatment SCR Conversion Efficiency Low', array['warning','check_engine'], 'warning', 7, now() - interval '2 days', now() - interval '25 minutes', null),
    ((select id from trucks where unit_no = '105'), 'samsara', 'SPN 157 FMI 16', 'Engine Injector Metering Rail 1 Pressure High', array['warning'], 'warning', 1, now() - interval '6 hours', now() - interval '40 minutes', null),
    ((select id from trucks where unit_no = '106'), 'samsara', 'P0401',          'Exhaust Gas Recirculation Flow Insufficient', array['check_engine'], 'info', 3, now() - interval '4 days', now() - interval '5 hours', null),
    ((select id from trucks where unit_no = '103'), 'samsara', 'SPN 97 FMI 15',  'Water in Fuel Indicator (Cleared)', array['warning'], 'info', 1, now() - interval '5 days', now() - interval '3 days', now() - interval '2 days');

  -- Driver inspections (unsafe, safe, resolved)
  insert into truck_inspections (source, external_id, truck_id, trailer_name, person_id, driver_name, kind, done_at, result, odometer, updated_at)
  values
    ('samsara', 'dvir-102-1', (select id from trucks where unit_no = '102'), 'TRL-5308', (select id from people where full_name = 'Eric Bennett (demo)' limit 1), 'Eric Bennett (demo)', 'pre_trip', now() - interval '35 minutes', 'unsafe', 418900, now() - interval '35 minutes'),
    ('samsara', 'dvir-107-1', (select id from trucks where unit_no = '107'), 'TRL-5312', null, 'Marcus Grant', 'post_trip', now() - interval '4 hours', 'unsafe', 301240, now() - interval '4 hours'),
    ('samsara', 'dvir-101-1', (select id from trucks where unit_no = '101'), 'TRL-5301', (select id from people where full_name = 'Alex Hart (demo)' limit 1), 'Alex Hart (demo)', 'pre_trip', now() - interval '6 hours', 'safe', 345410, now() - interval '6 hours'),
    ('samsara', 'dvir-105-1', (select id from trucks where unit_no = '105'), null, null, 'Alex Doyle', 'mechanic', now() - interval '1 day', 'resolved', 265100, now() - interval '20 hours');

  -- Inspection defects (open & resolved)
  insert into inspection_defects (source, external_id, inspection_external_id, truck_id, trailer_name, kind, comment, reported_at, resolved_at, updated_at)
  values
    ('samsara', 'def-102-1', 'dvir-102-1', (select id from trucks where unit_no = '102'), 'TRL-5308', 'Brakes', 'Audible air leak on driver side rear brake chamber during pre-trip check', now() - interval '35 minutes', null, now() - interval '35 minutes'),
    ('samsara', 'def-107-1', 'dvir-107-1', (select id from trucks where unit_no = '107'), 'TRL-5312', 'Tires', 'Outer drive tire tread below 2/32 and sidewall scuff', now() - interval '4 hours', null, now() - interval '4 hours'),
    ('samsara', 'def-108-1', null,         (select id from trucks where unit_no = '108'), null, 'Lights', 'Right marker lamp flickering intermittently', now() - interval '1 day', null, now() - interval '1 day'),
    ('samsara', 'def-105-1', 'dvir-105-1', (select id from trucks where unit_no = '105'), null, 'Wipers', 'Replaced passenger wiper blade', now() - interval '2 days', now() - interval '20 hours', now() - interval '20 hours');

  -- External maintenance: schedules (overdue by miles/date, due soon by miles/date, ok) & work orders (open, closed, unmatched)
  insert into external_maintenance (source, what, external_id, truck_id, title, status, due_on, due_miles, opened_on, closed_on, odometer, cost_cents, shop, notes, updated_at)
  select 'samsara', v.what, v.eid, t.id, v.title, v.status, v.due_on,
         case when v.mile_off is not null then round(coalesce(t.odometer, 300000) + v.mile_off) else null end,
         v.opened_on, v.closed_on, v.odo, v.cost_cents, v.shop, v.notes, v.updated_at
    from (values
      ('schedule',   'sched-101', '101', 'PM-B Full Service & Oil Change', 'overdue',  current_date + 10, -420,  null::date,       null::date,       null::numeric, null::bigint, null, '420 mi overdue in Samsara', now() - interval '20 minutes'),
      ('schedule',   'sched-104', '104', 'DOT Annual Inspection',          'overdue',  current_date - 5,  12000, null::date,       null::date,       null::numeric, null::bigint, null, 'Annual sticker expired 5 days ago', now() - interval '2 hours'),
      ('schedule',   'sched-102', '102', 'DPF Filter Cleaning',            'upcoming', current_date + 25, 850,   null::date,       null::date,       null::numeric, null::bigint, null, 'Due in ~850 miles', now() - interval '1 hour'),
      ('schedule',   'sched-106', '106', 'PM-A Inspection & Grease',       'upcoming', current_date + 6,  8000,  null::date,       null::date,       null::numeric, null::bigint, null, 'Due in 6 days', now() - interval '3 hours'),
      ('schedule',   'sched-108', '108', 'Steer Tire Rotation & Alignment','ok',       current_date + 45, 18500, null::date,       null::date,       null::numeric, null::bigint, null, 'Not due yet', now() - interval '5 hours'),
      ('work_order', 'wo-102',    '102', 'Replace rear brake chamber & gladhand seal', 'in_progress', null::date, null::numeric, current_date, null::date, 403790, 64500, 'Love''s Truck Care', 'Reported on unsafe pre-trip DVIR', now() - interval '15 minutes'),
      ('work_order', 'wo-104',    '104', 'Coolant reservoir sensor & hose clamp repair', 'open', null::date, null::numeric, current_date - 1, null::date, 405984, 32000, 'TA Truck Service', 'Related to coolant stop-lamp fault', now() - interval '50 minutes'),
      ('work_order', 'wo-107',    '107', 'Replace outer drive tire (295/75R22.5)', 'open', null::date, null::numeric, current_date - 1, null::date, 301240, 58950, 'Southern Tire Mart', 'Roadside tire service', now() - interval '3 hours'),
      ('work_order', 'wo-105',    '105', 'Fuel rail pressure check & filter swap', 'completed', null::date, null::numeric, current_date - 4, current_date - 2, 265000, 29500, 'Love''s Truck Care', 'Completed and road tested', now() - interval '2 days'),
      ('work_order', 'wo-901',    null,  'Rental tractor PM check (unmatched vehicle)', 'open', null::date, null::numeric, current_date, null::date, 18400, 15000, 'Ryder Shop', 'Vehicle sv-901 not matched to an ABN truck yet', now() - interval '1 hour')
    ) v(what, eid, unit_no, title, status, due_on, mile_off, opened_on, closed_on, odo, cost_cents, shop, notes, updated_at)
    left join trucks t on t.unit_no = v.unit_no;

  -- Fresh Samsara GPS positions for matched trucks + Panda/Phone on non-Samsara trucks so Live map shows source and warning marks
  insert into gps_positions (truck_id, device_id, source, lat, lon, speed_mph, heading, odometer, ts)
  values
    ((select id from trucks where unit_no = '101'), 'samsara:sv-101', 'samsara', 41.6021, -87.3375, 62.5,  90, 345420, now() - interval '45 seconds'),
    ((select id from trucks where unit_no = '102'), 'samsara:sv-102', 'samsara', 39.7684, -86.1581,  0.0, 180, 418900, now() - interval '1 minute'),
    ((select id from trucks where unit_no = '103'), 'samsara:sv-103', 'samsara', 38.6270, -90.1994, 65.0, 270, 311200, now() - interval '1 minute'),
    ((select id from trucks where unit_no = '104'), 'samsara:sv-104', 'samsara', 32.7767, -96.7970,  0.0,   0, 289000, now() - interval '2 minutes'),
    ((select id from trucks where unit_no = '118'), 'panda-118',      'panda',   35.1495, -90.0490, 58.0, 120, 224100, now() - interval '3 minutes'),
    ((select id from trucks where unit_no = '117'), 'phone-117',      'phone',   36.1627, -86.7816,  0.0,  45, null,   now() - interval '4 minutes')
  on conflict (org_id, device_id, ts) do nothing;
\endif

commit;
