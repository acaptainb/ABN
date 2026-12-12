-- Each load line records what it paid (percent, per load or per mile), so statements show the math per load.
alter table settlement_lines add column pay_cents bigint;
