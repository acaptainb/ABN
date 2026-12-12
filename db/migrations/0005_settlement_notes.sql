-- Flags the engine raised for the reviewer (tier change, unverified multi-load trips, D1, owner-team split)
alter table settlements add column review_notes text;
-- Owner-team split: store the net the engine computed (pay ± lines, halved) so the UI doesn't recompute it differently
alter table settlements add column team_split boolean not null default false;
