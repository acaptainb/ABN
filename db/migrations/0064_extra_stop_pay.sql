-- Extra stop pay: cents for each stop past the first pickup and the delivery. 0 means no extra-stop pay.
alter table pay_tiers
  add column extra_stop_cents bigint not null default 0 check (extra_stop_cents >= 0);
