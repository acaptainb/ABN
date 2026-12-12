-- Reference data only. No sample trucks, people or money ship with ABN.
-- Company names and other real data go in db/seed/local.sql (gitignored) or the admin panel.

insert into pay_tiers (code, label, role, percent, team_model) values
  ('owner_std', 'Owner-operator (standard)', 'owner', 88.00, 'none'),
  ('owner_team', 'Owner team (split 50/50)', 'owner', 88.00, 'owner_split_50'),
  ('solo_std',  'Company driver, solo',      'driver', 30.00, 'none'),
  ('team_std',  'Company driver, team',      'driver', 20.00, 'driver_independent')
on conflict (code) do nothing;

insert into settings (key, value) values
  ('pay_period_days', '7'),
  ('pay_period_start_dow', '"monday"'),
  ('overhead_method', '"miles"'),
  ('timezone', '"America/Chicago"')
on conflict (key) do nothing;

-- Categories (parents first)
insert into categories (name, kind, pnl_bucket, deductible_pct) values
  ('Revenue',               'revenue',  'revenue',          100),
  ('Fuel',                  'cost',     'fuel',             100),
  ('Truck Payment',         'cost',     'truck_payment',    100),
  ('Truck Insurance',       'cost',     'insurance',        100),
  ('Repairs & Maintenance', 'cost',     'repairs',          100),
  ('Trailer Rent',          'cost',     'trailer',          100),
  ('Tolls',                 'cost',     'tolls_eld_other',  100),
  ('ELD & Technology',      'cost',     'tolls_eld_other',  100),
  ('Permits & IFTA',        'cost',     'tolls_eld_other',  100),
  ('Driver Pay',            'cost',     'driver_pay',       100),
  ('Owner-Operator Pay',    'cost',     'owner_pay',        100),
  ('Office & Software',     'cost',     'overhead',         100),
  ('Accounting & Legal',    'cost',     'overhead',         100),
  ('Bank Fees',             'cost',     'overhead',         100),
  ('Business Travel',       'cost',     'overhead',         100),
  ('Meals',                 'cost',     'overhead',          50),
  ('Transfer Between Accounts', 'transfer', null,             0),
  ('Personal',              'personal', null,                 0),
  ('Ignore',                'ignore',   null,                 0)
on conflict (name) do nothing;

-- Starting rules from the 2025 tax work (§8.7). First match by priority wins.
insert into category_rules (pattern, match_field, category_id, priority)
select r.pattern, 'description', c.id, r.priority
  from (values
    ('TCS',                'Fuel',               10),
    ('MUDFLAP',            'Fuel',               10),
    ('TESLA SUPERCHARGER', 'Fuel',               10),
    ('PREPASS',            'Tolls',              20),
    ('BESTPASS',           'Tolls',              20),
    ('BLUESTAR',           'ELD & Technology',   20),
    ('DAT ',               'ELD & Technology',   20),
    ('PANDA',              'ELD & Technology',   20),
    ('DRIVER ADVANTAGE',   'Truck Insurance',    20),
    ('ZELLE',              'Driver Pay',         50),
    ('MONEYGRAM',          'Driver Pay',         50),
    ('PAYSEND',            'Driver Pay',         50),
    ('BASICBLOCK',         'Revenue',            30),
    ('AMAZON',             'Revenue',            40),
    ('AIRLINES',           'Business Travel',    60),
    ('DELTA AIR',          'Business Travel',    60),
    ('UNITED AIR',         'Business Travel',    60),
    ('AMERICAN AIR',       'Business Travel',    60),
    ('SOUTHWEST',          'Business Travel',    60),
    ('WALMART',            'Meals',              80),
    ('COSTCO',             'Meals',              80),
    ('ONLINE TRANSFER',    'Transfer Between Accounts', 15)
  ) as r(pattern, cat, priority)
  join categories c on c.name = r.cat
 where not exists (select 1 from category_rules x where x.pattern = r.pattern);

-- Alert rules and default thresholds (§13)
insert into alert_rule_settings (rule_code, name, description, severity, params) values
  ('F1','Fill larger than tank','Single diesel fill larger than the truck''s tank capacity','high','{"tank_tolerance": 1.05}'),
  ('F2','MPG below baseline','Truck MPG below its own trailing baseline','low','{"mpg_drop_pct": 15, "baseline_weeks": 8, "escalate_after_weeks": 3}'),
  ('F3','Too many fills','Too many diesel fills in a short window','med','{"max_fills_24h": 2, "min_hours_between": 2}'),
  ('F4','Non-diesel on fuel card','Cash advance or non-fuel item on a fuel card','med','{}'),
  ('F5','Fill far from truck','Fill location far from the truck''s GPS position at that time','high','{"max_distance_mi": 25, "max_time_gap_min": 30}'),
  ('F6','Card on wrong truck','Card used while unassigned, on another truck, or after marked lost','high','{}'),
  ('M1','Miles with no load','ELD miles with no load','med','{"unloaded_miles": 150, "window_hours": 48}'),
  ('R1','Relay vs settlements','Load paid by Relay but in no settlement, or settled but not in Relay','med','{"grace_days": 21}'),
  ('R2','Paid to wrong person','Load settled to a person not assigned to that truck that day','med','{}'),
  ('R3','Unverified multi-load rate','Multi-load trip used without a verified rate','med','{}'),
  ('R4','Load in two settlements','Same load appears in two settlements','high','{}'),
  ('D1','Recurring deduction missing','Recurring deduction present last period, missing this period','high','{}'),
  ('D2','Owner cost not deducted','Owner-chargeable cost paid with no matching deduction','high','{"tolerance_pct": 2}'),
  ('B1','Unknown payee','Outgoing transfer to a payee not on the roster or vendor list','med','{"min_amount_cents": 20000}'),
  ('B2','Possible double payment','Same payee and amount within a few days','med','{"window_days": 5}'),
  ('B3','Large uncategorized','Large transaction left uncategorized','low','{"min_amount_cents": 100000, "age_days": 7}')
on conflict (rule_code) do nothing;
